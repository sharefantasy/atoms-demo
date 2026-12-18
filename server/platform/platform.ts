import { z } from 'zod'
import type {
  Draft,
  DraftCard,
  Language,
  Mode,
  ModelStatus,
  Project,
  ProjectEvent,
  ProjectSummary,
  RunKind,
  RunState,
  SpecCard,
  SpecData,
  PlanData,
  VerificationReport,
  UserCard,
} from '../../shared/types/platform'
import { parseReactArtifact } from '../agent/artifact-files'
import { assembleReactHtml } from '../agent/react-assemble'
import { assembleExportProject, buildZip } from './export-zip'
import type { ModelGateway } from '../agent/model/gateway'
import type { Pipeline } from '../agent/pipeline'
import type { Config } from '../config'
import { injectRuntime } from '../preview/runtime'
import { ApiError } from './errors'
import { createLimiter } from './limiter'
import { shortId, type Store } from './store'
import { assembleExportHtml, sanitizeFilename } from './export-html'

// 平台层：校验与上限、运行与队列的调度、启动恢复、事件订阅（ADR-0005、ADR-0011、ADR-0013）。
// 取舍：与 Atoms 的多服务编排不同，调度全部在一个进程里；运行的内容交给智能体层，这里只管顺序与闸门。

const MAX_APP_DATA_BYTES = 64 * 1024

export interface PlatformDeps {
  store: Store
  config: Config
  /** 惰性传入也行（运行时装配时流水线晚于平台创建）：传 () => Pipeline。 */
  pipeline: Pipeline | (() => Pipeline)
  gateway: ModelGateway
  now?: () => number
}

export interface Platform {
  ready: Promise<void>
  modelStatus(): Promise<ModelStatus>
  listProjects(): Promise<ProjectSummary[]>
  createProject(input: { text: string; mode: Mode; ip: string }): Promise<Project>
  getProject(id: string): Promise<Project | null>
  postMessage(id: string, text: string, ip: string, mode?: Mode): Promise<{ queued: boolean; position?: number }>
  removeFromQueue(id: string, itemId: string): Promise<void>
  stop(id: string): Promise<void>
  answer(id: string, cardId: string, optionId: string | null): Promise<void>
  decide(id: string, cardId: string, decision: 'approve' | 'decline'): Promise<void>
  continueDraft(id: string, draftId: string, note?: string): Promise<void>
  discardDraft(id: string, draftId: string): Promise<void>
  /** 删除项目：预置示例不可删；有运行或赛马在跑时拒绝（ADR-0026）。 */
  deleteProject(id: string): Promise<void>
  /** 归档 / 取消归档：只改标记，数据不动。 */
  setProjectArchived(id: string, archived: boolean): Promise<Project>
  selectLane(id: string, laneId: string): Promise<void>
  confirmRace(id: string): Promise<void>
  dismissRace(id: string): Promise<void>
  submitVerification(id: string, report: VerificationReport): Promise<void>
  getAppData(id: string, key: string): Promise<string | null>
  listAppData(id: string, prefix: string): Promise<Record<string, string>>
  setAppData(id: string, key: string, value: string): Promise<void>
  deleteAppData(id: string, target: { key: string } | { prefix: string }): Promise<void>
  readArtifactHtml(id: string, ref: string, mode: 'preview' | 'verify'): Promise<{ html: string } | null>
  /** 版本恢复：把历史版本复制为新的当前版本，历史只增不改；运行 / 排队 / 等待答复时拒绝。 */
  restoreVersion(id: string, versionId: string): Promise<Project>
  /** 导出某一版：原始生成物 + 数据快照组装为自包含单文件；只读，不改版本与指针。 */
  exportVersion(id: string, versionId: string): Promise<{ filename: string; html: string } | { filename: string; bytes: Uint8Array }>
  subscribe(id: string, listener: (event: ProjectEvent) => void): () => void
  /** 流水线在一次运行结束时的回调：队列里还有消息就取第一条接着跑（BR-5）。 */
  settle(id: string): Promise<void>
}

const reportSchema = z.object({
  runId: z.string().min(1),
  rendered: z.boolean(),
  errors: z.array(z.string()),
  results: z.array(
    z.object({
      criterion: z.string(),
      kind: z.enum(['interaction', 'persistence']),
      passed: z.boolean(),
      error: z.string(),
    }),
  ),
  aborted: z.boolean().optional(),
})

function isBusy(p: Project): boolean {
  return p.run !== null || (p.race !== null && p.race.status === 'racing')
}

/** localStorage 垫片的启动快照（ADR-0030）：preview 取无前缀键；verify 取 verify: 键并去前缀。超 256 KB 退化为空。 */
export function appDataSnapshot(all: Record<string, string>, mode: 'preview' | 'verify'): Record<string, string> {
  const out: Record<string, string> = {}
  if (mode === 'preview') {
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('verify:')) out[k] = v
    }
  } else {
    for (const [k, v] of Object.entries(all)) {
      if (k.startsWith('verify:')) out[k.slice('verify:'.length)] = v
    }
  }
  if (JSON.stringify(out).length > 256 * 1024) return {}
  return out
}

function slice(text: string, max: number): string {
  return Array.from(text).slice(0, max).join('')
}

/** 项目名 = 第一句话的前 20 个字（BR-18）。 */
function projectNameOf(text: string): string {
  const first = text.split(/[。！？!?\n…；;]/)[0]?.trim() ?? ''
  const base = first.length > 0 ? first : text.trim()
  const name = slice(base, 20)
  return name.length > 0 ? name : '未命名'
}

function activityFor(lang: Language, step: number): string {
  return lang === 'zh'
    ? `正在理解你的想法（第 ${step}/8 步）`
    : `Understanding your request (step ${step}/8)`
}

function latestSpec(p: Project): SpecData | null {
  for (let i = p.cards.length - 1; i >= 0; i--) {
    const c = p.cards[i]
    if (!c) continue
    if (c.kind === 'spec' && c.status === 'done') {
      return { title: c.title, goal: c.goal, points: c.points, criteria: c.criteria, outOfScope: c.outOfScope }
    }
  }
  return null
}

function latestPlan(p: Project, laneId?: string): PlanData | null {
  for (let i = p.cards.length - 1; i >= 0; i--) {
    const c = p.cards[i]
    if (!c) continue
    if (c.kind === 'plan' && c.status !== 'declined' && (laneId === undefined ? !c.laneId : c.laneId === laneId)) {
      return { summary: c.summary, steps: c.steps, decisions: c.decisions, verification: c.verification }
    }
  }
  return null
}

function messageTextOf(p: Project, cardId: string): string {
  const card = p.cards.find((c) => c.id === cardId)
  return card?.kind === 'user' ? card.text : ''
}

/** 规格卡片的类型里携带的数据与卡片本身同形，直接收窄即可。 */
function specCardOf(p: Project, cardId: string | null): SpecCard | null {
  if (!cardId) return null
  const card = p.cards.find((c) => c.id === cardId)
  return card?.kind === 'spec' ? card : null
}

function draftCardFor(draft: Draft, laneId?: string): DraftCard {
  return {
    id: shortId(),
    kind: 'draft',
    createdAt: draft.createdAt,
    runId: null,
    ...(laneId !== undefined ? { laneId } : {}),
    source: draft.source,
    status: 'continuable',
    draftId: draft.id,
    reason: draft.reason,
    stoppedAtStep: draft.stoppedAtStep,
    failedItems: draft.failedItems,
    title: draft.title,
  }
}

/** 超出保留上限时最旧的 open 草稿自动丢弃，返回要删的生成物 ref（BR-13）。 */
function trimDrafts(p: Project, keep: number): string[] {
  const open = p.drafts
    .filter((d) => d.status === 'open')
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
  const stale: string[] = []
  while (open.length > keep) {
    const d = open.shift()
    if (!d) break
    d.status = 'discarded'
    const card = p.cards.find((c) => c.kind === 'draft' && c.draftId === d.id)
    if (card?.kind === 'draft') card.status = 'discarded'
    if (d.artifactRef) stale.push(d.artifactRef)
  }
  return stale
}

export function createPlatform(deps: PlatformDeps): Platform {
  const { store, config, gateway } = deps
  const pipelineOf = (): Pipeline => (typeof deps.pipeline === 'function' ? deps.pipeline() : deps.pipeline)
  const now = deps.now ?? Date.now
  const iso = () => new Date(now()).toISOString()
  const limiter = createLimiter(config.limits, now)

  /** RunState 的创建统一走这里：其余字段由流水线在运行中更新。 */
  function createRun(
    p: Project,
    opts: { kind: RunKind; messageCardId: string; fromDraftId?: string; step?: number; mode?: Mode },
  ): RunState {
    const step = opts.step ?? 1
    const startedAt = iso()
    return {
      id: shortId(),
      kind: opts.kind,
      mode: opts.mode ?? p.mode,
      source: 'model',
      status: 'running',
      step,
      activity: activityFor(p.language, step),
      waitingFor: null,
      startedAt,
      deadline: new Date(Date.parse(startedAt) + config.limits.runSeconds * 1000).toISOString(),
      messageCardId: opts.messageCardId,
      fromDraftId: opts.fromDraftId ?? null,
      retry: null,
      modelWait: null,
      queuePosition: null,
      artifactRef: null,
      verificationPlan: null,
    }
  }

  function addUserCard(p: Project, text: string, state: UserCard['state'], mode?: Mode): UserCard {
    const card: UserCard = {
      id: shortId(),
      kind: 'user',
      createdAt: iso(),
      runId: null,
      text,
      mode: mode ?? p.mode,
      state,
    }
    p.cards.push(card)
    return card
  }

  /** 启动一次运行：不等它结束（流水线自己不抛异常，这里兜住以防万一）。 */
  function startRun(id: string): void {
    void pipelineOf()
      .start(id)
      .catch((err: unknown) => console.error(`[platform] 项目 ${id} 的运行异常结束：`, err))
  }

  function requireProject(id: string): Promise<Project> {
    return store.get(id).then((p) => {
      if (!p) throw new ApiError(404, 'not-found')
      return p
    })
  }

  /** 长度、频率、存储三道上限；都过了才记录一次生成。 */
  async function admit(text: string, ip: string): Promise<void> {
    if (Array.from(text).length > config.limits.messageChars) {
      throw new ApiError(400, 'message-too-long', { max: config.limits.messageChars })
    }
    limiter.check(ip)
    if ((await store.bytesUsed()) >= config.limits.storageBytes) {
      throw new ApiError(507, 'storage-full')
    }
    limiter.record(ip)
  }

  /** 重启恢复：进行中的运行按"服务重启中断"存草稿；等用户的原样保留。 */
  async function recoverProject(id: string): Promise<void> {
    const p = await store.get(id)
    if (!p) return
    const { result: staleRefs } = await store.update(id, (proj) => {
      if (proj.race && proj.race.status === 'racing') {
        for (const lane of proj.race.lanes) {
          if (lane.status !== 'running' && lane.status !== 'waiting') continue
          const specCard = specCardOf(proj, proj.race.specCardId)
          const messageText = messageTextOf(proj, proj.race.messageCardId)
          const nowIso = iso()
          const draft: Draft = {
            id: shortId(),
            reason: 'restarted',
            stoppedAtStep: lane.step,
            failedItems: [],
            createdAt: nowIso,
            source: lane.source,
            kind: 'first',
            title: specCard?.title ?? slice(messageText, 20),
            artifactRef: lane.artifactRef,
            continuable: true,
            status: 'open',
            spec: specCard
              ? {
                  title: specCard.title,
                  goal: specCard.goal,
                  points: specCard.points,
                  criteria: specCard.criteria,
                  outOfScope: specCard.outOfScope,
                }
              : null,
            plan: latestPlan(proj, lane.id),
            verificationPlan: lane.verificationPlan,
            baseVersionNumber: null,
            messageText,
          }
          proj.drafts.push(draft)
          proj.cards.push(draftCardFor(draft, lane.id))
        }
        proj.race = null
      }

      const run = proj.run
      if (run && (run.status === 'running' || run.waitingFor === 'verification')) {
        const spec = latestSpec(proj)
        const nowIso = iso()
        const draft: Draft = {
          id: shortId(),
          reason: 'restarted',
          stoppedAtStep: run.step,
          failedItems: [],
          createdAt: nowIso,
          source: run.source,
          kind: run.kind,
          title: spec?.title ?? slice(messageTextOf(proj, run.messageCardId), 20),
          artifactRef: run.artifactRef,
          continuable: true,
          status: 'open',
          spec,
          plan: latestPlan(proj),
          verificationPlan: run.verificationPlan,
          baseVersionNumber: null,
          messageText: messageTextOf(proj, run.messageCardId),
        }
        proj.drafts.push(draft)
        proj.cards.push(draftCardFor(draft))
        proj.run = null
      }
      return trimDrafts(proj, config.limits.draftsKept)
    })
    for (const ref of staleRefs) await store.deleteArtifact(ref)
  }

  async function bootstrap(): Promise<void> {
    await store.init()
    const before = await store.list()
    for (const summary of before) await recoverProject(summary.id)
    // 等用户的运行原样保留；重新唤起流水线让它接着等（流水线会认出等待状态）
    for (const summary of await store.list()) {
      const p = await store.get(summary.id)
      if (
        p?.run &&
        p.run.status === 'waiting' &&
        (p.run.waitingFor === 'question' || p.run.waitingFor === 'approval')
      ) {
        startRun(p.id)
      }
    }
    if (config.presetsEnabled && before.length === 0) await pipelineOf().seedPresets()
    // 启动自检不阻塞其他事；结果进缓存，modelStatus 读它
    void gateway.probe().catch(() => undefined)
  }

  const platform: Platform = {
    ready: bootstrap(),

    async modelStatus() {
      return gateway.status()
    },

    listProjects() {
      return store.list()
    },

    getProject(id) {
      return store.get(id)
    },

    async deleteProject(id) {
      const project = await requireProject(id)
      if (project.preset) throw new ApiError(409, 'preset-locked')
      if (project.run || project.race) throw new ApiError(409, 'busy')
      await store.delete(id)
    },

    async setProjectArchived(id, archived) {
      await requireProject(id)
      const { project } = await store.update(id, (p) => {
        p.archived = archived
        return null
      })
      return project
    },

    async createProject(input) {
      await admit(input.text, input.ip)
      const language: Language = /\p{Script=Han}/u.test(input.text) ? 'zh' : 'en'
      const project = await store.create({
        name: projectNameOf(input.text),
        mode: input.mode,
        language,
        preset: false,
      })
      await store.update(project.id, (p) => {
        const card = addUserCard(p, input.text, 'accepted')
        p.run = createRun(p, { kind: 'first', messageCardId: card.id })
        card.runId = p.run.id
      })
      startRun(project.id)
      return (await store.get(project.id)) ?? project
    },

    async postMessage(id, text, ip, mode) {
      await requireProject(id)
      await admit(text, ip)
      const current = await requireProject(id)
      if (isBusy(current)) {
        if (current.queue.length >= config.limits.queueLength) throw new ApiError(409, 'queue-full')
        const { project } = await store.update(id, (p) => {
          const card = addUserCard(p, text, 'queued', mode)
          // 队列项与用户卡片共用同一个 id：出队、删除都靠它找到对应用户卡片
          p.queue.push({ id: card.id, text, createdAt: iso(), ...(mode ? { mode } : {}) })
        })
        return { queued: true, position: project.queue.length }
      }
      await store.update(id, (p) => {
        // 本轮的组合落在运行与用户卡片上；项目上的 mode 只是"最近一轮"的展示口径（ADR-0028）
        if (mode) p.mode = mode
        const card = addUserCard(p, text, 'accepted', mode)
        p.run = createRun(p, { kind: 'edit', messageCardId: card.id, mode })
        card.runId = p.run.id
      })
      startRun(id)
      return { queued: false }
    },

    async removeFromQueue(id, itemId) {
      const p = await requireProject(id)
      if (!p.queue.some((q) => q.id === itemId)) throw new ApiError(404, 'not-found')
      await store.update(id, (proj) => {
        proj.queue = proj.queue.filter((q) => q.id !== itemId)
        const card = proj.cards.find((c) => c.id === itemId)
        if (card?.kind === 'user') card.state = 'removed'
      })
    },

    async stop(id) {
      const p = await requireProject(id)
      if (!p.run && p.race?.status !== 'racing') throw new ApiError(409, 'conflict')
      await pipelineOf().stop(id)
    },

    async answer(id, cardId, optionId) {
      const p = await requireProject(id)
      if (!p.run || p.run.waitingFor !== 'question') throw new ApiError(409, 'conflict')
      await pipelineOf().answer(id, cardId, optionId)
    },

    async decide(id, cardId, decision) {
      const p = await requireProject(id)
      if (!p.run || p.run.waitingFor !== 'approval') throw new ApiError(409, 'conflict')
      await pipelineOf().decide(id, cardId, decision)
    },

    async continueDraft(id, draftId, note) {
      const p = await requireProject(id)
      const draft = p.drafts.find((d) => d.id === draftId)
      if (!draft) throw new ApiError(404, 'not-found')
      if (draft.status !== 'open' || !draft.continuable) throw new ApiError(409, 'conflict')
      if (isBusy(p)) throw new ApiError(409, 'conflict')
      await store.update(id, (proj) => {
        const target = proj.drafts.find((d) => d.id === draftId)
        if (target) target.status = 'continued'
        const draftCard = proj.cards.find((c) => c.kind === 'draft' && c.draftId === draftId)
        if (draftCard?.kind === 'draft') draftCard.status = 'continued'
        const text = note?.trim() ? note : proj.language === 'zh' ? '从草稿继续' : 'Continue from draft'
        const card = addUserCard(proj, text, 'accepted')
        proj.run = createRun(proj, {
          kind: 'continue',
          messageCardId: card.id,
          fromDraftId: draftId,
          // 停在规格或计划就从那一步接着做；停在构建或之后（检查、验证、验收）都从构建步开始，把未通过项交给模型修
          //（实测 2026-12-17：按停下的那一步接着跑，验证步拿到的生成物是空的，"页面没有渲染出来"）
          step: Math.min(draft.stoppedAtStep, 4),
        })
        card.runId = proj.run.id
      })
      startRun(id)
    },

    async discardDraft(id, draftId) {
      const p = await requireProject(id)
      const draft = p.drafts.find((d) => d.id === draftId)
      if (!draft) throw new ApiError(404, 'not-found')
      if (draft.status !== 'open') throw new ApiError(409, 'conflict')
      await store.update(id, (proj) => {
        const target = proj.drafts.find((d) => d.id === draftId)
        if (target) target.status = 'discarded'
        const draftCard = proj.cards.find((c) => c.kind === 'draft' && c.draftId === draftId)
        if (draftCard?.kind === 'draft') draftCard.status = 'discarded'
      })
      if (draft.artifactRef) await store.deleteArtifact(draft.artifactRef)
    },

    async restoreVersion(id, versionId) {
      const p = await store.get(id)
      if (!p) throw new ApiError(404, 'not-found')
      if (isBusy(p) || p.queue.length > 0) throw new ApiError(409, 'restore-busy')
      const src = p.versions.find((v) => v.id === versionId)
      if (!src) throw new ApiError(404, 'not-found')
      if (p.currentVersionId === src.id) throw new ApiError(409, 'conflict')
      const newId = shortId()
      const raw = await store.readArtifact(src.artifactRef)
      await store.copyArtifact(src.artifactRef, `v:${newId}`)
      const number = p.versions.reduce((m, v) => Math.max(m, v.number), 0) + 1
      const iso = new Date().toISOString()
      const zh = p.language === 'zh'
      const { project: updated } = await store.update(id, (proj) => {
        proj.versions.push({
          id: newId,
          number,
          title: src.title,
          createdAt: iso,
          source: src.source,
          artifactRef: `v:${newId}`,
          sizeBytes: raw ? Buffer.byteLength(raw, 'utf8') : src.sizeBytes,
          restoredFrom: src.number,
          form: src.form,
        })
        proj.currentVersionId = newId
        proj.cards.push({
          id: shortId(),
          createdAt: iso,
          runId: null,
          kind: 'notice',
          source: src.source,
          status: 'done',
          text: zh
            ? `已把 Version ${src.number} 的内容恢复为 Version ${number}。历史版本都保留。`
            : `Version ${src.number} restored as Version ${number}. History is kept.`,
          tone: 'info',
        })
        proj.cards.push({
          id: shortId(),
          createdAt: iso,
          runId: null,
          kind: 'version',
          source: src.source,
          status: 'done',
          versionId: newId,
          versionNumber: number,
          title: src.title,
        })
      })
      return updated
    },

    async exportVersion(id, versionId) {
      const p = await store.get(id)
      if (!p) throw new ApiError(404, 'not-found')
      const v = p.versions.find((x) => x.id === versionId)
      if (!v) throw new ApiError(404, 'not-found')
      const raw = await store.readArtifact(v.artifactRef)
      if (raw == null) throw new ApiError(404, 'not-found')
      const data = await store.listAppData(id, '')
      const zh = p.language === 'zh'
      await store.update(id, (proj) => {
        proj.cards.push({
          id: shortId(),
          createdAt: new Date().toISOString(),
          runId: null,
          kind: 'notice',
          source: v.source,
          status: 'done',
          text: zh
            ? `已导出 Version ${v.number}（含当前数据快照）。`
            : `Version ${v.number} exported (with a snapshot of the current data).`,
          tone: 'info',
        })
      })
      // react 工程导出为 vite 标准 zip（ADR-0031）；单文件产物保持自包含 HTML
      const react = parseReactArtifact(raw)
      if (react) {
        return {
          filename: `${sanitizeFilename(p.name)}-version-${v.number}.zip`,
          bytes: buildZip(assembleExportProject(react, p.name, data)),
        }
      }
      return {
        filename: `${sanitizeFilename(p.name)}-version-${v.number}.html`,
        html: assembleExportHtml(raw, data),
      }
    },

    async selectLane(id, laneId) {
      const p = await requireProject(id)
      if (p.race?.status !== 'choosing') throw new ApiError(409, 'conflict')
      await pipelineOf().selectLane(id, laneId)
    },

    async confirmRace(id) {
      const p = await requireProject(id)
      if (p.race?.status !== 'choosing' || !p.race.selectedLaneId) throw new ApiError(409, 'conflict')
      await pipelineOf().confirmRace(id)
    },

    async dismissRace(id) {
      const p = await requireProject(id)
      if (p.race?.status !== 'nonePassed') throw new ApiError(409, 'conflict')
      await pipelineOf().dismissRace(id)
    },

    async submitVerification(id, report) {
      const parsed = reportSchema.safeParse(report)
      if (!parsed.success) throw new ApiError(400, 'bad-request')
      const p = await requireProject(id)
      // 等待验证的是主运行，或者赛马里的一路；都不是就说明这份结果已经没人等了
      const runWaiting = p.run?.waitingFor === 'verification' && p.run.id === parsed.data.runId
      const laneWaiting = p.race?.lanes.some((l) => l.id === parsed.data.runId && l.status === 'waiting') ?? false
      if (!runWaiting && !laneWaiting) {
        throw new ApiError(409, 'conflict')
      }
      await pipelineOf().submitVerification(id, parsed.data)
    },

    async getAppData(id, key) {
      await requireProject(id)
      return store.getAppData(id, key)
    },

    async listAppData(id, prefix) {
      await requireProject(id)
      return store.listAppData(id, prefix)
    },

    async setAppData(id, key, value) {
      await requireProject(id)
      if (Buffer.byteLength(value, 'utf8') > MAX_APP_DATA_BYTES) throw new ApiError(400, 'bad-request')
      if ((await store.bytesUsed()) >= config.limits.storageBytes) throw new ApiError(507, 'storage-full')
      await store.setAppData(id, key, value)
    },

    async deleteAppData(id, target) {
      await requireProject(id)
      await store.deleteAppData(id, target)
    },

    async readArtifactHtml(id, ref, mode) {
      await requireProject(id)
      const raw = await store.readArtifact(ref)
      if (raw === null) return null
      // react 多文件产物先装配成自包含 HTML（ADR-0031）；旧产物原样走注入
      const react = parseReactArtifact(raw)
      const html = react ? assembleReactHtml(react).html : raw
      return { html: injectRuntime(html, { projectId: id, ref, mode, snapshot: appDataSnapshot(await store.listAppData(id, ''), mode) }) }
    },

    subscribe(id, listener) {
      return store.subscribe(id, listener)
    },

    async settle(id) {
      const p = await store.get(id)
      if (!p || p.queue.length === 0 || isBusy(p)) return
      await store.update(id, (proj) => {
        const item = proj.queue[0]
        if (!item) return
        const card = proj.cards.find((c) => c.id === item.id)
        // 卡片对不上就不出队，避免丢消息
        if (card?.kind !== 'user') return
        proj.queue.shift()
        card.state = 'accepted'
        // 排队时的组合在出队时生效
        if (item.mode) proj.mode = item.mode
        proj.run = createRun(proj, { kind: 'edit', messageCardId: card.id, mode: item.mode })
        card.runId = proj.run.id
      })
      startRun(id)
    },
  }

  return platform
}
