// 智能体层流水线：八步的顺序、闸门、超时、落库由这里的代码固定，大脑（模型或演示数据）只出每一步的内容（ADR-0008）。
// 对应决策：ADR-0013（限量与降级：ModelError → 演示切换）、ADR-0014（跟进消息一次判定）、ADR-0015（从草稿继续）、ADR-0021（构建层检查不通过自动修复一次）、ADR-0023（第 2 步的团队研讨）、ADR-0029（不通过时先判断再恢复，运行内自动继续最多两轮）。
// 与 Atoms 的取舍：闸门硬停——检查、验证、验收任一不通过只进草稿，不进版本库，失败不覆盖上一版（不变量 2、8）。

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  AgentCard,
  Card,
  CheckItem,
  Draft,
  DraftReason,
  Language,
  Mode,
  Perspective,
  PlanData,
  Project,
  RaceState,
  ReportData,
  RunKind,
  Source,
  SpecData,
  VerificationPlan,
  VerificationReport,
  VerificationResult,
} from '../../shared/types/platform'
import type { LaneState } from '../../shared/types/platform'
import { PERSPECTIVE_ROLES, TEAM_NAMES, type PerspectiveRole, type TeamRole } from '../../shared/team'
import type { Store } from '../platform/store'
import type { Config } from '../config'
import { allPassed, runBuildCheck } from './build-check'
import { artifactForm, parseReactArtifact, promptViewOfArtifact, reactArtifactBytes, reactFilesText } from './artifact-files'
import { dataTestNames } from './selectors'
import type { Brain, BriefOut, BuildStepText, CallBudget, RepairOut, RouteOut, SpecOut } from './brain'
import {
  BudgetError,
  ContentError,
  DeadlineError,
  DemoLimitationError,
  PipelineConflictError,
} from './brain'
import { createModelBrain } from './brain-model'
import { createDemoBrain, loadDemoScenarios } from './brain-demo'
import { CallAbortedError, ModelError } from './model/errors'
import type { CallHooks, ModelGateway } from './model/gateway'
import { labels } from './labels'
import { applyArtifactPatches, type PatchEntry } from './patch'
import { seedPresets as seedPresetsInto } from './presets'
import { revisedVerificationPlan } from './verification-revision'
import type { VerifyRunner } from '../verify/runner'

export interface PipelineDeps {
  store: Store
  config: Config
  gateway: ModelGateway
  onSettled: (projectId: string) => Promise<void> | void
  /** 服务端无头验证沙箱（ADR-0032）：可用则第 6 步进程内执行；缺省走浏览器降级通道。 */
  verifyRunner?: VerifyRunner
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
}

export interface Pipeline {
  start(projectId: string): Promise<void>
  stop(projectId: string): Promise<void>
  answer(projectId: string, cardId: string, optionId: string | null): Promise<void>
  decide(projectId: string, cardId: string, decision: 'approve' | 'decline'): Promise<void>
  submitVerification(projectId: string, report: VerificationReport): Promise<void>
  selectLane(projectId: string, laneId: string): Promise<void>
  confirmRace(projectId: string): Promise<void>
  dismissRace(projectId: string): Promise<void>
  seedPresets(): Promise<void>
  demoExamples(lang: Language): string[]
}

/** 哪些原因留下的草稿可以继续；赛马未选中的候选只能看与丢弃（BR-10）。 */
const CONTINUABLE_REASONS: ReadonlySet<DraftReason> = new Set([
  'stopped',
  'timeout',
  'queueTimeout',
  'runLimit',
  'buildCheck',
  'verification',
  'raceStopped',
])

/** 研讨时同时请几位：与通道的并发上限相同，一次运行最多占两个名额，不给别的项目添堵（BR-19）。 */
const TEAM_WORKERS = 2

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

/** 一次运行（或赛马的一路）在执行期间携带的内容与进度。 */
interface RunContext {
  projectId: string
  runId: string
  /** 赛马一路的 id；主过程运行没有这一项。 */
  laneId?: string
  raceLane?: 0 | 1
  kind: RunKind
  mode: Mode
  lang: Language
  messageCardId: string
  messageText: string
  fromDraftId: string | null
  deadlineMs: number
  signal: AbortSignal
  budget: CallBudget
  brain: Brain
  source: Source
  /** 服务端本来就没有可用的模型：一开始就走演示数据，不需要"已切换"的说明卡片。 */
  demoFromStart: boolean
  step: number
  /** 草稿带来的、演示切换时保留复用的内容（ADR-0015）。 */
  reuse: {
    spec: SpecData | null
    plan: PlanData | null
    verification: VerificationPlan | null
    failedItems: string[]
    baseHtml: string | null
  }
  /** 大脑产出的内容；演示切换时清空重产。 */
  spec: SpecData | null
  verification: VerificationPlan | null
  question: { question: string; options: { id: string; label: string }[] } | null
  plan: PlanData | null
  change: { summary: string; changes: string[]; criteria: string[]; patch: PatchEntry[] } | null
  html: string | null
  truncated: boolean
  patchErrors: string[]
  appliedPatchCount: number | null
  /** 这一次运行里自动修复与自动恢复共用的计数：构建层检查不通过后的一次修复，加至多 AUTO_RECOVER_ROUNDS 轮恢复（ADR-0021、0029）。 */
  autoRepairs: number
  /** 这一次运行里行为层验证不通过后已恢复的轮数：只用来给卡片标题数轮数，与 autoRepairs 分开（ADR-0029 补记）。 */
  recoveries?: number
  /** 这一次运行里恢复轮已请过的角色数：每轮至多一位，累计不超过 LIMIT_TEAM_SUMMONS（ADR-0029 补记二）。 */
  summons?: number
  /** 最近一次没通过的项（构建层检查或行为层验证）：恢复调用因额度用尽而失败时，草稿照实列出它们（ADR-0029）。 */
  lastFailedItems?: string[]
  /** 这一次运行里第几次进入行为层验证（ADR-0029）：自动恢复之后重新验证，编号加一。 */
  verifyAttempt?: number
  buildSteps: BuildStepText[] | null
  brainReport: ReportData | null
  /** 第 6 步浏览器交回的逐条结果，验收与汇报用它。 */
  results: VerificationResult[]
}

/** 检查或验证不通过：带未通过项，流水线按对应原因写草稿。 */
class BuildCheckFailed extends Error {
  constructor(public failedItems: string[]) {
    super('构建层检查未通过')
  }
}
class VerificationFailed extends Error {
  constructor(public failedItems: string[]) {
    super('行为层验证未通过')
  }
}

export function createPipeline(deps: PipelineDeps): Pipeline {
  const store = deps.store
  const config: Config = deps.config
  const now = deps.now ?? Date.now
  const sleep =
    deps.sleep ??
    ((ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => resolve(), ms)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t)
            reject(new CallAbortedError())
          },
          { once: true },
        )
      }))
  const random = deps.random ?? Math.random
  const iso = () => new Date(now()).toISOString()
  const t = (lang: Language) => labels(lang)
  /** 生成卡片上的一行体积说明：react 工程按文件数 + 合计字节（ADR-0031），旧产物按单文件字节。 */
  const codeSizeItem = (lang: Language, html: string): string => {
    const react = parseReactArtifact(html)
    return react
      ? t(lang).genCodeReactItem(Object.keys(react.files).length, reactArtifactBytes(react.files))
      : t(lang).genCodeItem(Buffer.byteLength(html, 'utf8'))
  }

  const modelBrain = createModelBrain(deps.gateway, config)
  let demoBrainPromise: Promise<Brain | null> | null = null
  const getDemoBrain = (): Promise<Brain | null> => {
    if (!demoBrainPromise) demoBrainPromise = createDemoBrain()
    return demoBrainPromise
  }

  const runActive = new Set<string>()
  /** 执行中又收到 start 的项目：等当前执行体退出后再跑一次（同一项目仍然只有一个执行体）。 */
  const rerunRequested = new Set<string>()
  const laneActive = new Set<string>()
  const stopRequested = new Set<string>()
  const execs = new Map<string, { controller: AbortController; count: number; waiters: (() => void)[] }>()
  const pendingVerify = new Map<string, (report: VerificationReport) => void>()
  // 浏览器有时比流水线先到：结果交回来时"等待"还没挂上。先存起来，挂等待时取用。
  const earlyReports = new Map<string, VerificationReport>()
  /** 每一路的验收明细，用来标"更好的一路"；进程重启后丢失，按零值比较（不标）。 */
  const laneResults = new Map<string, { plan: PlanData | null; criteriaPassed: number; errorCount: number; bytes: number }>()
  /** 首页示例句的同步缓存：场景记录模块加载完成后填充。 */
  let examplesCache: { zh: string[]; en: string[] } | null = null
  void loadDemoScenarios().then((mod) => {
    if (mod) examplesCache = { zh: mod.scenarios.map((s) => s.example.zh), en: mod.scenarios.map((s) => s.example.en) }
  })

  // ---------- 执行登记与停止 ----------

  function beginExec(projectId: string): AbortController {
    let tracker = execs.get(projectId)
    if (!tracker) {
      tracker = { controller: new AbortController(), count: 0, waiters: [] }
      execs.set(projectId, tracker)
    }
    tracker.count += 1
    return tracker.controller
  }

  function endExec(projectId: string): void {
    const tracker = execs.get(projectId)
    if (!tracker) return
    tracker.count -= 1
    if (tracker.count <= 0) {
      execs.delete(projectId)
      for (const wake of tracker.waiters) wake()
    }
  }

  /** 停止：中止当前项目所有执行，并等它们收尾（停止是立即的，已完成的内容进草稿）。 */
  async function whenIdle(projectId: string): Promise<void> {
    const tracker = execs.get(projectId)
    if (!tracker || tracker.count <= 0) return
    await new Promise<void>((resolve) => {
      tracker.waiters.push(resolve)
    })
  }

  // ---------- 小工具 ----------

  async function addCard(projectId: string, card: Card): Promise<void> {
    await store.update(projectId, (p) => {
      p.cards.push(card)
      return null
    })
  }

  async function updateCard(projectId: string, cardId: string, fn: (card: Card) => void): Promise<void> {
    await store.update(projectId, (p) => {
      const card = p.cards.find((c) => c.id === cardId)
      if (card) fn(card)
      return null
    })
  }

  async function emitDemoDelay(ctx: RunContext): Promise<void> {
    if (ctx.source !== 'demo') return
    const [min, max] = config.demoCardDelayMs
    if (max <= 0) return
    const ms = min + Math.floor(random() * Math.max(0, max - min + 1))
    if (ms > 0) await sleep(ms, ctx.signal)
  }

  function ensureTime(ctx: RunContext): void {
    if (now() > ctx.deadlineMs) throw new DeadlineError('超出本次生成的时间上限')
    if (ctx.signal.aborted) throw new CallAbortedError()
  }

  function budgetLimitFor(kind: RunKind, mode: Mode): number {
    const limits = config.limits
    if (kind === 'edit' || kind === 'question') return limits.callsEdit
    if (kind === 'continue') return limits.callsContinue
    // 计划赛马与先计划同预算：规格（含研讨）加两份计划；确认后的实施是新的运行，另按 callsFirst 计（ADR-0028）
    return mode === 'plan' || mode === 'plan-race' ? limits.callsPlan : limits.callsFirst
  }

  /** 模型调用的钩子：把排队、重试与等待写进运行/一路的状态，界面上可见（不变量 4）。 */
  function hooksFor(ctx: RunContext): CallHooks {
    const write = (fn: (p: Project) => void) => {
      void store.update(ctx.projectId, (p) => {
        fn(p)
        return null
      }).catch(() => undefined)
    }
    return {
      onQueue: (position) =>
        write((p) => {
          const lane = ctx.laneId ? p.race?.lanes.find((l) => l.id === ctx.laneId) : undefined
          if (lane) lane.queuePosition = position
          else if (p.run?.id === ctx.runId) p.run.queuePosition = position
        }),
      onRetry: (attempt, nextAt) =>
        write((p) => {
          const retry = { attempt, max: config.limits.retries, nextAt }
          const lane = ctx.laneId ? p.race?.lanes.find((l) => l.id === ctx.laneId) : undefined
          if (lane) lane.retry = retry
          else if (p.run?.id === ctx.runId) p.run.retry = retry
        }),
      onWait: (startedAt) =>
        write((p) => {
          const value = startedAt ? { startedAt, limitSeconds: config.limits.callTimeoutSeconds } : null
          const lane = ctx.laneId ? p.race?.lanes.find((l) => l.id === ctx.laneId) : undefined
          if (lane) lane.modelWait = value
          else if (p.run?.id === ctx.runId) p.run.modelWait = value
        }),
    }
  }

  // ---------- 团队研讨：第 2 步里、规格之前（ADR-0023） ----------

  /** 研讨的调用钩子：运行状态上照旧写（顶栏的显示不变），再把排队、重试与实时思路写在这一张卡片上——
   *  两位同时请的时候运行状态只有一份，说不清是谁在等、谁在想（团队研讨架构设计 §2.3）。 */
  function cardHooks(ctx: RunContext, cardId: string): CallHooks {
    const base = hooksFor(ctx)
    const write = (fn: (a: AgentCard) => void) =>
      void updateCard(ctx.projectId, cardId, (c) => setAgent(c, fn)).catch(() => undefined)
    // 实时思路：只是读出模型本来就在输出的思考流，不增加调用；开关关着就不采集，钩子不会被调用
    const onThought: CallHooks['onThought'] = (state) =>
      write((a) => {
        a.thought = state
      })
    return {
      ...base,
      ...(config.deliberationLiveThought ? { onThought } : {}),
      onQueue: (position) => {
        base.onQueue(position)
        write((a) => {
          a.queuePosition = position
        })
      },
      onRetry: (attempt, nextAt) => {
        base.onRetry(attempt, nextAt)
        write((a) => {
          a.retry = { attempt, max: config.limits.retries, nextAt }
        })
      },
      onWait: (startedAt) => {
        base.onWait(startedAt)
        if (!startedAt)
          write((a) => {
            a.retry = null
          })
      },
    }
  }
  function agentCard(ctx: RunContext, role: TeamRole, part: AgentCard['part'], status: AgentCard['status'] = 'running'): AgentCard {
    return {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.runId,
      kind: 'agent',
      source: ctx.source,
      status,
      role,
      part,
      text: '',
      queuePosition: null,
    }
  }

  function setAgent(card: Card, fn: (c: AgentCard) => void): void {
    if (card.kind === 'agent') fn(card)
  }

  /** 调用结束时的收尾：卡片上不再有排队、重试与思路（钩子都在调用返回之前报完，之后不会再改这张卡片）。 */
  function endCall(a: AgentCard): void {
    a.queuePosition = null
    a.retry = null
    a.thought = null
  }

  /** 一位角色开始被请教：卡片转为进行中，还在排队的往前挪一位。 */
  async function startAgentCard(ctx: RunContext, cardId: string): Promise<void> {
    await store.update(ctx.projectId, (p) => {
      let waiting = 0
      for (const c of p.cards) {
        if (c.kind !== 'agent' || c.runId !== ctx.runId || c.part !== 'perspective') continue
        if (c.id === cardId) setAgent(c, (a) => { a.status = 'running'; a.queuePosition = null })
        else setAgent(c, (a) => { if (a.status === 'queued') a.queuePosition = ++waiting })
      }
      return null
    })
  }

  /** 一次研讨调用失败时收尾那一张卡片：停止与超时是"已停止"，其余是"失败"并写明原因与下一步。 */
  async function settleAgentCard(ctx: RunContext, cardId: string, e: unknown): Promise<void> {
    const stopped = ctx.signal.aborted || e instanceof CallAbortedError || e instanceof DeadlineError
    const text = stopped
      ? ''
      : e instanceof ContentError
        ? t(ctx.lang).agentFailedContent
        : e instanceof BudgetError
          ? t(ctx.lang).agentFailedBudget
          : e instanceof ModelError
            ? t(ctx.lang).agentFailedChannel
            : t(ctx.lang).agentFailedGeneric
    await updateCard(ctx.projectId, cardId, (c) =>
      setAgent(c, (a) => {
        if (a.status !== 'running' && a.status !== 'queued') return
        a.status = stopped ? 'stopped' : 'failed'
        a.text = text
        endCall(a)
      }),
    )
  }

  /** 可以不计较的失败：回复不合法、额度用尽、限流与瞬时错误（通道自己已经重试过、也试过备用通道）。
   *  Key、额度用尽与配置类的错误不让研讨吞掉——它们说明模型不可用，照旧立刻切到演示模式。 */
  function optionalFailure(e: unknown): boolean {
    if (e instanceof ContentError || e instanceof BudgetError) return true
    if (!(e instanceof ModelError)) return false
    return e.category === 'transient' || e.category === 'rate-limit' || e.category === 'queue-timeout'
  }

  /** 研讨：简报 → 名单上的每一位（两位同时请）→ 把已有的内容交给规格那一次调用。任何一段失败都不影响规格。 */
  async function deliberate(ctx: RunContext): Promise<{ brief: string; perspectives: Perspective[] } | null> {
    // 一开始就是演示模式：这一次模型调用注定失败，随后的规格调用会触发切换、从第 2 步用演示数据重来（不变量 6）。
    // 所以这里不出卡片，免得留下一张注定失败的卡片。
    if (ctx.demoFromStart && ctx.brain.source !== 'demo') return null
    await setRunProgress(ctx, 2, t(ctx.lang).stepActivity(2, t(ctx.lang).deliberating))
    // 额度（2026-12-19，所有者拍板，ADR-0023 补记）：研讨的调用走自己的计数，不占主流程的额度——简报一次、名单上的每位各一次。
    // 主流程的额度只数规格、计划、代码，以及它们之后的自动修复与运行内自动恢复（ADR-0021、0029）。此前共用一个计数器：
    // 首次上限 10，简报、角色与前三步走完，再经两轮恢复就用完；补丁写坏之后，构建层的自动修复拿不到额度（实测：待办清单）。
    // 上限取结构上的上界：名单去重之后是名册的子集，一位最多说一次，这个计数不会被用尽。
    const teamBudget: CallBudget = { used: 0, limit: 1 + PERSPECTIVE_ROLES.length }
    const briefCard = agentCard(ctx, 'main', 'brief')
    await addCard(ctx.projectId, briefCard)
    let brief: BriefOut
    try {
      ensureTime(ctx)
      await emitDemoDelay(ctx)
      brief = await ctx.brain.brief({ text: ctx.messageText, language: ctx.lang, signal: ctx.signal, hooks: cardHooks(ctx, briefCard.id), budget: teamBudget })
    } catch (e) {
      await settleAgentCard(ctx, briefCard.id, e)
      if (!optionalFailure(e)) throw e
      return { brief: '', perspectives: [] }
    }
    await updateCard(ctx.projectId, briefCard.id, (c) =>
      setAgent(c, (a) => {
        a.text = brief.brief
        a.invited = brief.roles
        a.status = 'done'
        endCall(a)
      }),
    )

    // 名单上的卡片一次出齐：前两位进行中，其余排队中（位置是这一次研讨里的次序；轮到它、进了平台队列之后，位置改由通道报）
    const line = brief.roles.map((role, i) => {
      const card = agentCard(ctx, role, 'perspective', i < TEAM_WORKERS ? 'running' : 'queued')
      if (card.status === 'queued') card.queuePosition = i - TEAM_WORKERS + 1
      return { role, card, said: null as Perspective | null }
    })
    await store.update(ctx.projectId, (p) => {
      p.cards.push(...line.map((s) => s.card))
      return null
    })

    // 两位同时请：各自从名单里领下一位。停止、超时与 Key 类的错误不吞：记下第一份，等另一位的调用收尾后交给主流程
    let taken = 0
    let fatal: { error: unknown } | null = null
    const ask = async (): Promise<void> => {
      while (fatal === null && taken < line.length) {
        const slot = line[taken++]!
        try {
          ensureTime(ctx)
          await emitDemoDelay(ctx)
          await startAgentCard(ctx, slot.card.id)
          const said = await ctx.brain.perspective({
            text: ctx.messageText,
            brief: brief.brief,
            role: slot.role,
            language: ctx.lang,
            signal: ctx.signal,
            hooks: cardHooks(ctx, slot.card.id),
            budget: teamBudget,
          })
          await updateCard(ctx.projectId, slot.card.id, (c) =>
            setAgent(c, (a) => {
              a.text = said.point
              a.note = said.note
              a.status = 'done'
              endCall(a)
            }),
          )
          slot.said = { role: slot.role, ...said }
        } catch (e) {
          await settleAgentCard(ctx, slot.card.id, e)
          if (!optionalFailure(e)) fatal ??= { error: e }
        }
      }
    }
    await Promise.all(Array.from({ length: TEAM_WORKERS }, ask))
    // 赋值发生在上面的闭包里，类型收窄跟不到：取一份显式类型的引用再用
    const fatalError = fatal as { error: unknown } | null
    if (fatalError) {
      // 还没轮到的卡片跟着收尾：停止与超时是"已停止"，其余是"失败"
      for (const slot of line) await settleAgentCard(ctx, slot.card.id, fatalError.error)
      throw fatalError.error
    }
    // 卡片按名单顺序排，意见也按名单顺序交给规格：谁先说完不影响
    return { brief: brief.brief, perspectives: line.flatMap((s) => (s.said ? [s.said] : [])) }
  }

  function noticeCard(ctx: RunContext, text: string, tone: 'info' | 'warning' | 'error'): Card {
    return {
      id: randomUUID(),
      createdAt: iso(),
      runId: null,
      ...(ctx.laneId ? { laneId: ctx.laneId } : {}),
      kind: 'notice',
      source: ctx.source,
      status: 'done',
      text,
      tone,
    }
  }

  function activityCard(ctx: RunContext, title: string, detail: string, items: string[]): Card {
    return {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.laneId ? null : ctx.runId,
      ...(ctx.laneId ? { laneId: ctx.laneId } : {}),
      kind: 'activity',
      source: ctx.source,
      status: 'done',
      title,
      detail,
      items,
    }
  }

  function specOf(p: Project): SpecData | null {
    const card = [...p.cards].reverse().find((c) => c.kind === 'spec')
    if (!card || card.kind !== 'spec') return null
    return { title: card.title, goal: card.goal, points: card.points, criteria: card.criteria, outOfScope: card.outOfScope }
  }

  async function setRunProgress(ctx: RunContext, step: number, activity?: string): Promise<void> {
    await store.update(ctx.projectId, (p) => {
      if (p.run?.id === ctx.runId) {
        p.run.step = step
        if (activity) p.run.activity = activity
      }
      const lane = ctx.laneId ? p.race?.lanes.find((l) => l.id === ctx.laneId) : undefined
      if (lane) {
        lane.step = step
        if (activity) lane.activity = activity
      }
      return null
    })
    ctx.step = step
  }

  async function loadBaseHtml(projectId: string, fromDraftId: string | null): Promise<string | null> {
    const project = await store.get(projectId)
    if (!project) return null
    // 从草稿继续、草稿里有生成物：它就是停下的那一份（修改已经打过补丁），修复在它上面做；没有才退回当前版本
    if (fromDraftId) {
      const draft = await store.readArtifact(`d:${fromDraftId}`)
      if (draft !== null) return draft
    }
    if (project.currentVersionId) {
      const html = await store.readArtifact(`v:${project.currentVersionId}`)
      if (html !== null) return html
    }
    return null
  }

  async function latestQuestion(projectId: string, runId: string) {
    const project = await store.get(projectId)
    return [...(project?.cards ?? [])].reverse().find((c) => c.kind === 'question' && c.runId === runId) ?? null
  }

  // ---------- 结束路径 ----------

  const settle = (projectId: string) => deps.onSettled(projectId)

  async function finalizeRun(ctx: RunContext): Promise<void> {
    await store.update(ctx.projectId, (p) => {
      if (!ctx.laneId && p.run?.id === ctx.runId) p.run = null
      return null
    })
    await settle(ctx.projectId)
  }

  interface DraftParams {
    reason: DraftReason
    failedItems: string[]
    stoppedAtStep: number
    spec: SpecData | null
    plan: PlanData | null
    verificationPlan: VerificationPlan | null
    source: Source
    kind: RunKind
    title: string
    messageText: string
    artifactFrom?: string | null
    laneId?: string
  }

  async function writeDraft(projectId: string, params: DraftParams): Promise<string> {
    const draftId = randomUUID()
    const continuable = CONTINUABLE_REASONS.has(params.reason)
    await store.update(projectId, (p) => {
      const currentNumber = [...p.versions].sort((a, b) => b.number - a.number)[0]?.number ?? null
      const draft: Draft = {
        id: draftId,
        reason: params.reason,
        stoppedAtStep: params.stoppedAtStep,
        failedItems: params.failedItems,
        createdAt: iso(),
        source: params.source,
        kind: params.kind,
        title: params.title,
        artifactRef: params.artifactFrom ? `d:${draftId}` : null,
        continuable,
        status: 'open',
        spec: params.spec,
        plan: params.plan,
        verificationPlan: params.verificationPlan,
        baseVersionNumber: params.kind === 'first' ? null : currentNumber,
        messageText: params.messageText,
      }
      p.drafts.push(draft)
      if (!params.laneId) p.run = null
      const card: Card = {
        id: randomUUID(),
        createdAt: iso(),
        runId: null,
        ...(params.laneId ? { laneId: params.laneId } : {}),
        kind: 'draft',
        source: params.source,
        status: continuable ? 'continuable' : 'viewOnly',
        draftId,
        reason: params.reason,
        stoppedAtStep: params.stoppedAtStep,
        failedItems: params.failedItems,
        title: params.title,
      }
      p.cards.push(card)
      trimDrafts(p)
      return null
    })
    if (params.artifactFrom) await store.copyArtifact(params.artifactFrom, `d:${draftId}`)
    return draftId
  }

  /** 草稿超出保留上限时，最旧的一份自动丢弃，过程里留一行记录（BR-13）。 */
  function trimDrafts(p: Project): void {
    const lang = p.language
    let active = p.drafts.filter((d) => d.status !== 'discarded')
    while (active.length > config.limits.draftsKept) {
      const oldest = [...active].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0]
      if (!oldest) break
      oldest.status = 'discarded'
      const card = p.cards.find((c) => c.kind === 'draft' && c.draftId === oldest.id)
      if (card && card.kind === 'draft') {
        card.status = 'discarded'
        card.failedItems = [t(lang).draftTrimmed]
      }
      active = p.drafts.filter((d) => d.status !== 'discarded')
    }
  }

  // ---------- 上下文 ----------

  /** 没有配置 Key 或 Key 已失效：模型通道一开始就是演示模式。 */
  function noModelFromStart(): boolean {
    return deps.gateway.status().status === 'demo'
  }

  /** 恢复一个运行（回答、批准、从草稿继续）时按它记录的来源选大脑：演示来源的运行直接用演示大脑，不再先撞一次模型调用再从头重产。 */
  async function brainFor(source: Source): Promise<Brain> {
    if (source !== 'demo') return modelBrain
    return (await getDemoBrain()) ?? modelBrain
  }

  /** 从模型切到演示数据时出一张说明卡片；一开始就是演示模式的运行不出（首页横幅已经说明）。 */
  async function demoSwitchNotice(ctx: RunContext): Promise<void> {
    if (ctx.demoFromStart) return
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, noticeCard(ctx, t(ctx.lang).demoSwitch, 'warning'))
  }

  function buildContext(project: Project, signal: AbortSignal): RunContext {
    const run = project.run!
    const userCard = project.cards.find((c) => c.id === run.messageCardId && c.kind === 'user')
    const draft = run.fromDraftId ? (project.drafts.find((d) => d.id === run.fromDraftId) ?? null) : null
    // 从草稿继续的运行带着的是"从草稿继续"四个字；大脑要的是草稿记下的原始那句需求（演示大脑靠它定位场景）
    const messageText = draft?.messageText || (userCard && userCard.kind === 'user' ? userCard.text : '')
    const specCard = [...project.cards].reverse().find((c) => c.runId === run.id && (c.kind === 'spec' || c.kind === 'changeSpec'))
    const planCard = [...project.cards].reverse().find((c) => c.runId === run.id && c.kind === 'plan')
    const questionCard = [...project.cards].reverse().find((c) => c.runId === run.id && c.kind === 'question')

    let spec: SpecData | null = null
    let change: RunContext['change'] = null
    if (specCard && specCard.kind === 'spec') {
      spec = { title: specCard.title, goal: specCard.goal, points: specCard.points, criteria: specCard.criteria, outOfScope: specCard.outOfScope }
    } else if (specCard && specCard.kind === 'changeSpec') {
      change = { summary: specCard.summary, changes: specCard.changes, criteria: specCard.criteria, patch: specCard.patch ?? [] }
    }
    let plan: PlanData | null = null
    if (planCard && planCard.kind === 'plan') {
      plan = { summary: planCard.summary, steps: planCard.steps, decisions: planCard.decisions, verification: planCard.verification }
    }
    let question: RunContext['question'] = null
    if (questionCard && questionCard.kind === 'question') {
      question = { question: questionCard.question, options: questionCard.options }
    }

    return {
      projectId: project.id,
      runId: run.id,
      kind: run.kind,
      mode: run.mode,
      lang: project.language,
      messageCardId: run.messageCardId,
      messageText,
      fromDraftId: run.fromDraftId,
      deadlineMs: new Date(run.deadline).getTime(),
      signal,
      budget: { used: 0, limit: budgetLimitFor(run.kind, run.mode) },
      brain: modelBrain,
      source: run.source,
      demoFromStart: noModelFromStart(),
      step: run.step,
      reuse: {
        spec: draft?.spec ?? null,
        plan: draft?.plan ?? null,
        verification: draft?.verificationPlan ?? null,
        failedItems: draft?.failedItems ?? [],
        baseHtml: null,
      },
      // 从草稿继续时卡片里还没有本轮的规格/计划，用草稿里保存的内容（ADR-0015）
      spec: spec ?? draft?.spec ?? null,
      verification: run.verificationPlan ?? draft?.verificationPlan ?? null,
      question,
      plan: plan ?? draft?.plan ?? null,
      change,
      html: null,
      truncated: false,
      patchErrors: [],
      appliedPatchCount: null,
      autoRepairs: 0,
      buildSteps: null,
      brainReport: null,
      results: [],
    }
  }

  // ---------- 步骤 ----------

  /** 主过程：从 ctx.step 走到下一个悬挂点或结束；模型不可用时切演示大脑，从第 2 步重产（不变量 6）。 */
  async function runStepsWithFallback(ctx: RunContext): Promise<void> {
    for (let pass = 0; pass < 2; pass++) {
      try {
        await stepsChunk(ctx)
        return
      } catch (e) {
        if (pass === 1) throw e
        if (ctx.signal.aborted) throw e
        if (e instanceof ModelError && e.category !== 'queue-timeout') {
          const demoBrain = await getDemoBrain()
          if (!demoBrain) throw new DemoLimitationError(t(ctx.lang).demoEndNoContent)
          ctx.source = 'demo'
          await demoSwitchNotice(ctx)
          ctx.brain = demoBrain
          await resetToDemo(ctx)
          continue
        }
        throw e
      }
    }
  }

  async function resetToDemo(ctx: RunContext): Promise<void> {
    ctx.source = 'demo'
    ctx.spec = ctx.reuse.spec
    ctx.verification = ctx.reuse.verification
    ctx.question = null
    ctx.plan = null
    ctx.change = null
    ctx.html = null
    ctx.truncated = false
    ctx.patchErrors = []
    ctx.appliedPatchCount = null
    ctx.autoRepairs = 0
    ctx.buildSteps = null
    ctx.brainReport = null
    ctx.results = []
    ctx.budget = { used: 0, limit: ctx.budget.limit }
    ctx.step = 1
    await store.update(ctx.projectId, (p) => {
      if (!ctx.laneId && p.run?.id === ctx.runId) {
        p.run.source = 'demo'
        p.run.step = 1
        p.run.activity = t(ctx.lang).stepActivity(2)
        p.run.verificationPlan = null
        p.run.artifactRef = null
        p.run.status = 'running'
        p.run.waitingFor = null
      }
      const lane = ctx.laneId ? p.race?.lanes.find((l) => l.id === ctx.laneId) : undefined
      if (lane) {
        lane.source = 'demo'
        lane.step = 3
        lane.verificationPlan = ctx.reuse.verification
        lane.artifactRef = null
        lane.status = 'running'
      }
      return null
    })
  }

  async function stepsChunk(ctx: RunContext): Promise<'suspended' | 'finished'> {
    for (;;) {
      ensureTime(ctx)
      if (ctx.step < 3) {
        if (await doSpecStep(ctx)) return 'finished'
        continue
      }
      if (ctx.step < 4) {
        const outcome = await doPlanStep(ctx)
        if (outcome === 'finished') return 'finished'
        if (outcome === 'suspended') return 'suspended'
        continue
      }
      if (ctx.step < 5) {
        await doBuildStep(ctx)
        continue
      }
      if (ctx.step < 6) {
        await doCheckStep(ctx)
        continue
      }
      if (ctx.step < 7) {
        await doVerifyStep(ctx)
        continue
      }
      if (ctx.step < 8) {
        await doAcceptanceStep(ctx)
        continue
      }
      await doDeliverStep(ctx)
      return 'finished'
    }
  }

  /** 第 2 步：规格；跟进消息在这里一次判定是修改还是提问（ADR-0014）。返回 true 表示运行就此终结。 */
  async function doSpecStep(ctx: RunContext): Promise<boolean> {
    const hooks = hooksFor(ctx)
    if (ctx.kind === 'edit' || ctx.kind === 'question') {
      const base = ctx.reuse.baseHtml ?? (await loadBaseHtml(ctx.projectId, ctx.fromDraftId))
      ctx.reuse.baseHtml = base
      const specForEdit = ctx.reuse.spec ?? specOf((await store.get(ctx.projectId))!)
      const out = await ctx.brain.edit({
        text: ctx.messageText,
        currentHtml: base === null ? null : promptViewOfArtifact(base),
        spec: specForEdit,
        language: ctx.lang,
        signal: ctx.signal,
        hooks,
        budget: ctx.budget,
      })
      if (out.kind === 'question') {
        await emitDemoDelay(ctx)
        await addCard(ctx.projectId, {
          id: randomUUID(),
          createdAt: iso(),
          runId: ctx.runId,
          kind: 'answer',
          source: ctx.source,
          status: 'done',
          text: out.text,
        })
        await addCard(ctx.projectId, noticeCard(ctx, t(ctx.lang).answerNote, 'info'))
        await finalizeRun(ctx)
        return true
      }
      ctx.change = { summary: out.summary, changes: out.changes, criteria: out.criteria, patch: out.patch }
      ctx.verification = out.verification
      ctx.brainReport = out.report ?? null
      // 验证项随运行落库：先计划会在批准上挂起，恢复的运行靠它重建上下文（与首次生成的写法一致）
      await store.update(ctx.projectId, (p) => {
        if (p.run?.id === ctx.runId) p.run.verificationPlan = out.verification
        return null
      })
      await emitDemoDelay(ctx)
      await addCard(ctx.projectId, {
        id: randomUUID(),
        createdAt: iso(),
        runId: ctx.runId,
        kind: 'changeSpec',
        source: ctx.source,
        status: 'done',
        summary: out.summary,
        changes: out.changes,
        criteria: out.criteria,
        patch: out.patch,
      })
      if (ctx.mode === 'race') {
        // 跟进轮赛马（ADR-0028 B6）：变更规格共用这一次判定，两路各出各的补丁实现
        await startEditRace(ctx)
        return true
      }
      if (ctx.mode === 'plan' || ctx.mode === 'plan-race') {
        // 跟进轮先计划（ADR-0028）：变更计划随判定一起出（补丁已在手但尚未应用），批准前不打补丁；
        // 计划从判定的变更清单派生，不增加一次模型调用
        await emitDemoDelay(ctx)
        await addCard(ctx.projectId, {
          id: randomUUID(),
          createdAt: iso(),
          runId: ctx.runId,
          kind: 'plan',
          source: ctx.source,
          status: 'waiting',
          summary: out.summary,
          steps: out.changes.map((title) => ({ title, detail: '' })),
          decisions: [],
          verification: out.verification.checks.map((check) => ({ criterion: check.criterion, how: '' })),
          answerText: null,
        })
        await setRunProgress(ctx, 3, t(ctx.lang).stepActivity(3))
        return false
      }
      await setRunProgress(ctx, 4, t(ctx.lang).stepActivity(4))
      return false
    }

    // 首次 / Plan / 从草稿继续
    if (ctx.spec && ctx.verification) {
      // 草稿里已有规格：直接复用，不再调用（ADR-0015）
      await setRunProgress(ctx, 3)
      return false
    }
    // 团队研讨（ADR-0023）：开关关着时不执行，下面这一次调用与原来逐字相同。简报失败时什么都不带给规格。
    const seen = config.teamDeliberation ? await deliberate(ctx) : null
    const team = seen?.brief ? { brief: seen.brief, perspectives: seen.perspectives } : undefined
    const assemblyCard = seen ? agentCard(ctx, 'main', 'assembly') : null
    if (assemblyCard) await addCard(ctx.projectId, assemblyCard)
    // 研讨之后是主助手写规格：运行状态跟着从"团队正在商量"换到"正在写规格"，两条路都写，界面设计 §9。
    await setRunProgress(ctx, 2, t(ctx.lang).stepActivity(2, t(ctx.lang).writingSpec))
    // 有汇总卡时，这一次调用的排队、重试与实时思路也写在汇总卡上（规格那一次调用本身就是汇总）
    const specHooks = assemblyCard ? cardHooks(ctx, assemblyCard.id) : hooks
    let out: SpecOut
    try {
      out = await ctx.brain.spec({
        text: ctx.messageText,
        mode: ctx.mode,
        language: ctx.lang,
        signal: ctx.signal,
        hooks: specHooks,
        budget: ctx.budget,
        ...(team ?? {}),
      })
    } catch (e) {
      if (assemblyCard) await settleAgentCard(ctx, assemblyCard.id, e)
      throw e
    }
    if (assemblyCard) {
      await updateCard(ctx.projectId, assemblyCard.id, (c) =>
        setAgent(c, (a) => {
          a.text = out.assembly?.summary ?? ''
          a.dispositions = out.assembly?.dispositions ?? []
          a.status = 'done'
          endCall(a)
        }),
      )
    }
    ctx.spec = out.spec
    ctx.verification = out.verification
    ctx.question = out.question ?? null
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.runId,
      kind: 'spec',
      source: ctx.source,
      status: 'done',
      title: out.spec.title,
      goal: out.spec.goal,
      points: out.spec.points,
      criteria: out.spec.criteria,
      outOfScope: out.spec.outOfScope,
    })
    if (ctx.brain.source === 'demo' && out.fallbackNotice) {
      await addCard(ctx.projectId, noticeCard(ctx, t(ctx.lang).demoNoExample(out.fallbackNotice), 'info'))
    }
    if ((ctx.mode === 'plan' || ctx.mode === 'plan-race') && out.question) {
      // 先计划的两种组合：问题与规格一起出；运行挂在"等待用户"上（等待用户没有时长上限，BR-14）
      await emitDemoDelay(ctx)
      await addCard(ctx.projectId, {
        id: randomUUID(),
        createdAt: iso(),
        runId: ctx.runId,
        kind: 'question',
        source: ctx.source,
        status: 'waiting',
        question: out.question.question,
        options: out.question.options,
        answerId: null,
      })
    }
    await store.update(ctx.projectId, (p) => {
      if (p.run?.id === ctx.runId) {
        p.run.step = 3
        p.run.activity = t(ctx.lang).stepActivity(3)
        p.run.verificationPlan = out.verification
      }
      return null
    })
    ctx.step = 3
    return false
  }

  /** 第 3 步：计划。Plan 模式挂在问题与批准上；计划赛马在问答落定后把这一步交给两路；Build 出一张活动卡片，不展示计划。 */
  async function doPlanStep(ctx: RunContext): Promise<'continue' | 'suspended' | 'finished'> {
    if (ctx.kind === 'edit' || ctx.kind === 'question') {
      // 跟进轮先计划（ADR-0028）：变更计划已在第 2 步随变更规格一起出，这里只做批准闸门；
      // 拒绝由 decide 处理（运行直接终止），走到这里的计划卡只会是 waiting 或 approved
      const card = [...((await store.get(ctx.projectId))?.cards ?? [])].reverse().find(
        (c) => c.runId === ctx.runId && c.kind === 'plan',
      )
      if (card && card.kind === 'plan' && card.status === 'waiting') {
        await suspendFor(ctx, 'approval')
        return 'suspended'
      }
      if (ctx.mode === 'plan-race') {
        // 跟进轮同勾（ADR-0028）：变更计划批准后，两路赛马实施这次修改
        await startEditRace(ctx)
        return 'suspended'
      }
      await setRunProgress(ctx, 4, t(ctx.lang).stepActivity(4))
      return 'continue'
    }
    if (ctx.mode === 'plan' || ctx.mode === 'plan-race') {
      if (!ctx.plan) {
        const answered = ctx.question === null || (await questionSettled(ctx.projectId, ctx.runId))
        if (!answered) {
          await suspendFor(ctx, 'question')
          return 'suspended'
        }
        const answerText = await currentAnswerText(ctx.projectId, ctx.runId)
        if (ctx.mode === 'plan-race') {
          // 计划赛马：规格与问答共用，两路并行各出一份计划（ADR-0028）
          await startPlanRace(ctx, answerText)
          return 'suspended'
        }
        const out = await ctx.brain.plan({
          text: ctx.messageText,
          spec: ctx.spec!,
          answer: answerText,
          language: ctx.lang,
          signal: ctx.signal,
          hooks: hooksFor(ctx),
          budget: ctx.budget,
        })
        ctx.plan = out.plan
        await emitDemoDelay(ctx)
        await addCard(ctx.projectId, {
          id: randomUUID(),
          createdAt: iso(),
          runId: ctx.runId,
          kind: 'plan',
          source: ctx.source,
          status: 'waiting',
          summary: out.plan.summary,
          steps: out.plan.steps,
          decisions: out.plan.decisions,
          verification: out.plan.verification,
          answerText,
        })
        await suspendFor(ctx, 'approval')
        return 'suspended'
      }
      await setRunProgress(ctx, 4, t(ctx.lang).stepActivity(4))
      return 'continue'
    }
    if (!ctx.plan) {
      const out = await ctx.brain.plan({
        text: ctx.messageText,
        spec: ctx.spec!,
        answer: null,
        language: ctx.lang,
        signal: ctx.signal,
        hooks: hooksFor(ctx),
        budget: ctx.budget,
      })
      ctx.plan = out.plan
      await emitDemoDelay(ctx)
      await addCard(
        ctx.projectId,
        activityCard(ctx, t(ctx.lang).planTitle, out.plan.summary, out.plan.steps.map((s) => `${s.title}：${s.detail}`)),
      )
    }
    await setRunProgress(ctx, 4, t(ctx.lang).stepActivity(4))
    return 'continue'
  }

  async function suspendFor(ctx: RunContext, waitingFor: 'question' | 'approval'): Promise<void> {
    ctx.step = 3
    await store.update(ctx.projectId, (p) => {
      if (p.run?.id === ctx.runId) {
        p.run.step = 3
        p.run.status = 'waiting'
        p.run.waitingFor = waitingFor
        p.run.activity = t(ctx.lang).stepActivity(3)
      }
      return null
    })
  }

  async function questionSettled(projectId: string, runId: string): Promise<boolean> {
    const card = await latestQuestion(projectId, runId)
    return card !== null && card.kind === 'question' && card.status !== 'waiting'
  }

  async function currentAnswerText(projectId: string, runId: string): Promise<string | null> {
    const card = await latestQuestion(projectId, runId)
    if (!card || card.kind !== 'question' || !card.answerId) return null
    return card.options.find((o) => o.id === card.answerId)?.label ?? null
  }

  /** 第 4 步：构建。首次要整份文件；修改与继续用补丁精确替换（不变量 5）。 */
  async function doBuildStep(ctx: RunContext): Promise<void> {
    const isFollowUp = ctx.kind === 'edit' || ctx.kind === 'question'
    const isPatchRun = isFollowUp || (ctx.kind === 'continue' && ctx.reuse.baseHtml !== null)
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, activityCard(ctx, t(ctx.lang).initWorkspace, t(ctx.lang).initWorkspaceDetail, []))

    let html: string
    let truncated = false
    let buildSteps: BuildStepText[] | null = null
    let report: ReportData | null = null
    // 从草稿继续的修复调用带的判断（ADR-0029）：写进"修改代码"那张卡片
    let diagnosis: string | null = null

    if (isPatchRun) {
      const base = ctx.reuse.baseHtml ?? (await loadBaseHtml(ctx.projectId, ctx.fromDraftId))
      ctx.reuse.baseHtml = base
      let applied: { html: string; errors: string[] }
      let patchCount: number
      if (isFollowUp) {
        // 补丁已随第 2 步的判定一起拿到，不再调用模型
        const result = applyArtifactPatches(base ?? '', ctx.change?.patch ?? [])
        applied = { html: result.html, errors: result.errors }
        patchCount = ctx.change?.patch.length ?? 0
      } else {
        const out = await ctx.brain.repair({
          text: ctx.messageText,
          spec: ctx.spec,
          plan: ctx.plan,
          verification: ctx.verification,
          currentHtml: base === null ? null : promptViewOfArtifact(base),
          failedItems: ctx.reuse.failedItems,
          language: ctx.lang,
          signal: ctx.signal,
          hooks: hooksFor(ctx),
          budget: ctx.budget,
        })
        if ('patch' in out) {
          const result = applyArtifactPatches(base ?? '', out.patch)
          applied = { html: result.html, errors: result.errors }
          patchCount = out.patch.length
          diagnosis = out.diagnosis ?? null
          // 补丁命中了才看修订：补丁都没打上，这一轮的产出不可信
          if (result.errors.length === 0) await applyVerificationRevision(ctx, out)
        } else {
          applied = { html: out.html, errors: [] }
          patchCount = 0
          truncated = out.truncated
          buildSteps = out.buildSteps ?? null
          report = out.report ?? null
        }
      }
      html = applied.html
      ctx.patchErrors = applied.errors
      ctx.appliedPatchCount = patchCount
      if (buildSteps) {
        // 平台已经在上面出过"初始化工作区"，大脑给的步骤里有同名的一条就跳过
        for (const step of buildSteps) {
          if (step.title === t(ctx.lang).initWorkspace) continue
          await emitDemoDelay(ctx)
          await addCard(ctx.projectId, activityCard(ctx, step.title, step.detail, step.items))
        }
      } else {
        await emitDemoDelay(ctx)
        await addCard(
          ctx.projectId,
          activityCard(
            ctx,
            t(ctx.lang).editCode,
            ctx.change?.summary ?? '',
            [
              ...(diagnosis ? [t(ctx.lang).diagnosisItem(diagnosis)] : []),
              patchCount > 0 ? t(ctx.lang).patchItem(patchCount) : codeSizeItem(ctx.lang, html),
            ],
          ),
        )
      }
    } else {
      const out = await ctx.brain.code({
        text: ctx.messageText,
        spec: ctx.spec!,
        verification: ctx.verification!,
        plan: ctx.plan,
        language: ctx.lang,
        signal: ctx.signal,
        hooks: hooksFor(ctx),
        budget: ctx.budget,
      })
      html = out.html
      truncated = out.truncated
      buildSteps = out.buildSteps ?? null
      report = out.report ?? null
      ctx.appliedPatchCount = null
      if (buildSteps) {
        // 平台已经在上面出过"初始化工作区"，大脑给的步骤里有同名的一条就跳过
        for (const step of buildSteps) {
          if (step.title === t(ctx.lang).initWorkspace) continue
          await emitDemoDelay(ctx)
          await addCard(ctx.projectId, activityCard(ctx, step.title, step.detail, step.items))
        }
      } else {
        await emitDemoDelay(ctx)
        await addCard(
          ctx.projectId,
          activityCard(ctx, t(ctx.lang).genCode, t(ctx.lang).stepActivity(4, t(ctx.lang).genCode), [
            codeSizeItem(ctx.lang, html),
          ]),
        )
      }
    }

    ctx.html = html
    ctx.truncated = truncated
    ctx.buildSteps = buildSteps
    if (report) ctx.brainReport = report
    await store.writeArtifact(`r:${ctx.runId}`, html)
    await setRunProgress(ctx, 5, t(ctx.lang).stepActivity(5))
  }

  /** 跑构建层检查并把结果记成卡片。 */
  /** 对一份产物跑构建层检查的八项（不出卡片）。recordBuildCheck 出卡片；autoRepair 在输出落地之前用它把关。 */
  function checkArtifact(
    ctx: RunContext,
    html: string,
    state: { truncated: boolean; isPatch: boolean; patchErrors: string[] },
    verification: VerificationPlan | null = ctx.verification,
  ): CheckItem[] {
    // react 多文件产物：清单解析成功才到检查；正则类项目作用在拼接文本上，体积按文件合计（ADR-0031）
    const react = parseReactArtifact(html)
    return runBuildCheck(
      {
        html: react ? reactFilesText(react.files) : html,
        files: react ? react.files : undefined,
        truncated: state.truncated,
        isPatch: state.isPatch,
        patchErrors: state.patchErrors,
        artifactBytes: react ? reactArtifactBytes(react.files) : Buffer.byteLength(html, 'utf8'),
        requiredDataTests: dataTestNames(verification),
      },
      ctx.lang,
    )
  }

  async function recordBuildCheck(ctx: RunContext): Promise<CheckItem[]> {
    const items = checkArtifact(ctx, ctx.html ?? '', {
      truncated: ctx.truncated,
      isPatch: ctx.appliedPatchCount !== null,
      patchErrors: ctx.patchErrors,
    })
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.laneId ? null : ctx.runId,
      ...(ctx.laneId ? { laneId: ctx.laneId } : {}),
      kind: 'buildCheck',
      source: ctx.source,
      status: allPassed(items) ? 'done' : 'failed',
      items,
    })
    return items
  }

  /**
   * 恢复轮的路由（ADR-0029 补记二，2026-12-19）：主助手判断这一轮由哪位角色接手。研讨语法沿用 ADR-0023，
   * 限次与不致命也沿用：每轮至多请一位、每次运行累计不超过 LIMIT_TEAM_SUMMONS；除停止与超时外，
   * 路由或请将失败都按"没请成"处理，修复照常进行，不让使用者等一次注定失败的加分调用。
   */
  async function routeRound(ctx: RunContext, failedItems: string[], nth: number): Promise<RouteOut & { ok: boolean }> {
    try {
      ensureTime(ctx)
      await emitDemoDelay(ctx)
      const out = await ctx.brain.route({ failedItems, nth, language: ctx.lang, signal: ctx.signal, hooks: hooksFor(ctx), budget: ctx.budget })
      return { ...out, ok: true }
    } catch (e) {
      if (ctx.signal.aborted || e instanceof CallAbortedError || e instanceof DeadlineError) throw e
      return { role: 'none', why: '', ok: false }
    }
  }

  /** 恢复轮点将：被请到的角色看未通过的项，给一条意见（一次发言一张卡片，与第 2 步同语法）；意见交给修复那次调用。 */
  async function summonRole(
    ctx: RunContext,
    role: PerspectiveRole,
    failedItems: string[],
    nth: number,
    why: string,
  ): Promise<{ role: PerspectiveRole; point: string; note: string } | undefined> {
    ctx.summons = (ctx.summons ?? 0) + 1
    const card = agentCard(ctx, role, 'perspective')
    await addCard(ctx.projectId, card)
    const brief = `第 ${nth} 轮恢复：行为层验证没有通过。未通过的项：${JSON.stringify(failedItems)}。主助手的判断：${why || '（未说明）'}。请从你的角度给一条意见，帮工程师把这一轮修对。`
    try {
      ensureTime(ctx)
      await emitDemoDelay(ctx)
      const said = await ctx.brain.perspective({
        text: ctx.messageText,
        brief,
        role,
        language: ctx.lang,
        signal: ctx.signal,
        hooks: cardHooks(ctx, card.id),
        budget: ctx.budget,
      })
      await updateCard(ctx.projectId, card.id, (c) =>
        setAgent(c, (a) => {
          a.text = said.point
          a.note = said.note
          a.status = 'done'
          endCall(a)
        }),
      )
      return { role, ...said }
    } catch (e) {
      await settleAgentCard(ctx, card.id, e)
      if (ctx.signal.aborted || e instanceof CallAbortedError || e instanceof DeadlineError) throw e
      return undefined
    }
  }

  /** 恢复轮的轮次路由：路由 + 按需点将，结论写进恢复卡片；返回交给修复调用的意见（没有请到就是 undefined）。 */
  async function routeRecoveryRound(ctx: RunContext, failedItems: string[], nth: number, recoveryCardId: string): Promise<{ role: PerspectiveRole; point: string; note: string } | undefined> {
    if ((ctx.summons ?? 0) >= deps.config.limits.teamSummons) return undefined
    const routed = await routeRound(ctx, failedItems, nth)
    const text = t(ctx.lang)
    if (routed.ok) {
      const line =
        routed.role === 'none'
          ? text.routeNoneItem(routed.why)
          : text.routeItem(ctx.lang === 'en' ? `${TEAM_NAMES[routed.role]} (${routed.role})` : `${TEAM_NAMES[routed.role]}（${routed.role}）`, routed.why)
      await updateCard(ctx.projectId, recoveryCardId, (c) => {
        if (c.kind === 'activity') c.items.push(line)
      })
    }
    if (routed.role === 'none' || (ctx.summons ?? 0) >= deps.config.limits.teamSummons) return undefined
    return summonRole(ctx, routed.role, failedItems, nth, routed.why)
  }

  /**
   * 构建层检查不通过时自动修复一次（ADR-0021）：拦下的问题原因明确、修法机械（写了 localStorage、缺定位名……），
   * 不值得让使用者手点"从草稿继续"。只接受补丁，修改与继续尤其如此（不变量 5）；补丁命中不了，
   * 按原来的方式进草稿。整个过程出卡片，看得见。
   *
   * 一次修复之后仍不通过、或行为层验证不通过时，再自动恢复，最多 AUTO_RECOVER_ROUNDS 轮（ADR-0029）：
   * 恢复调用先判断是代码没做到还是验证项写错了，判断写进这张卡片；判为验证项写错时给出的修订要先过核对。
   * 输出落地之前先过一遍构建层检查：相对当前产物多出未通过项的不落地，原因附回同一轮重写一次（ADR-0029 补记）。
   */
  async function autoRepair(ctx: RunContext, failedItems: string[], stage: 'check' | 'verification' = 'check'): Promise<'repaired' | 'failed'> {
    // 构建层检查那一条保留 ADR-0021 的一次修复，再加自动继续的轮数；行为层验证只用自动继续的轮数。
    // 赛马的每一路暂不自动继续（两路并行，先各留原来那一次修复）
    const rounds = ctx.laneId ? 0 : deps.config.limits.autoRecoverRounds
    if (ctx.autoRepairs >= (stage === 'check' ? 1 + rounds : rounds) || ctx.source === 'demo' || ctx.html === null) return 'failed'
    ctx.autoRepairs += 1
    const recovering = stage === 'verification'
    // 标题按机制分开数：构建层的自动修复叫"自动修复"，行为层验证不通过后的恢复叫"自动恢复"；上限仍共用上面的计数
    const recoveries = ctx.recoveries ?? 0
    ctx.recoveries = recoveries + (recovering ? 1 : 0)
    const nth = recovering ? recoveries + 1 : ctx.autoRepairs - recoveries
    const text = t(ctx.lang)
    const card = activityCard(
      ctx,
      recovering ? (nth === 1 ? text.autoRecover : text.autoRecoverRound(nth)) : (nth === 1 ? text.autoRepair : text.autoRepairRound(nth)),
      recovering ? text.autoRecoverDetail : text.autoRepairDetail,
      failedItems,
    )
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, card)
    // 恢复轮先路由：主助手判断这一轮由谁接手；请到的角色发一张发言卡，意见作为修复的主输入（ADR-0029 补记二）。
    // 构建层的自动修复不路由：那一步的问题机械、修法明确。上限（LIMIT_TEAM_SUMMONS）用完就直修，路由调用也省下。
    let teamVoice: { role: PerspectiveRole; point: string; note: string } | undefined
    if (recovering) teamVoice = await routeRecoveryRound(ctx, failedItems, nth, card.id)
    // 落地之前的把关：候用的构建层检查与当前产物比，只拦"多出来的未通过项"——构建层的修复本来就是在修没通过的项
    const failingNow = new Set(
      checkArtifact(ctx, ctx.html, { truncated: ctx.truncated, isPatch: ctx.appliedPatchCount !== null, patchErrors: ctx.patchErrors })
        .filter((i) => !i.passed)
        .map((i) => i.id),
    )
    // 同一轮里输出落不了地（不是补丁也落不成文件、补丁命中不了、落地会让检查多出没通过的项），把原因附回去再提醒一次，
    // 仍算这一轮（ADR-0029 补记）；再不行就按"没修成"处理，草稿里写原来的未通过项。额度、超时、停止各走各自的原因。
    let reminder = ''
    for (;;) {
      let candidate: { html: string; out: RepairOut; what: string } | null = null
      let unusable = ''
      let brokeCheck = false
      try {
        const out = await ctx.brain.repair({
          text: ctx.messageText,
          spec: ctx.spec,
          plan: ctx.plan,
          verification: ctx.verification,
          currentHtml: promptViewOfArtifact(ctx.html),
          failedItems,
          language: ctx.lang,
          signal: ctx.signal,
          hooks: hooksFor(ctx),
          budget: ctx.budget,
          reminder: reminder === '' ? undefined : reminder,
          teamVoice,
        })
        if ('patch' in out) {
          const result = applyArtifactPatches(ctx.html, out.patch)
          if (result.errors.length > 0) {
            unusable = `补丁在现有文件里命中不了：${result.errors.join('；')}`
          } else {
            candidate = { html: result.html, out, what: '补丁' }
          }
        } else if (ctx.appliedPatchCount !== null) {
          // 整份重写只在首次生成里接受（不变量 5）
          unusable = '这次已经打过补丁，不能再整份重写'
        } else if (out.truncated) {
          unusable = '整份交付的内容不完整'
        } else {
          candidate = { html: out.html, out, what: '整份重写' }
        }
      } catch (e) {
        if (!(e instanceof ContentError)) throw e
        unusable = e.message
      }
      if (candidate !== null) {
        const { what } = candidate
        // 验证项带修订时按修订后的核对：定位名随修订挪走的补丁不算引入新问题
        const revised =
          'patch' in candidate.out && candidate.out.verification !== undefined ? revisedVerificationPlan(ctx.verification, candidate.out.verification) : null
        const introduced = checkArtifact(
          ctx,
          candidate.html,
          { truncated: false, isPatch: 'patch' in candidate.out || ctx.appliedPatchCount !== null, patchErrors: [] },
          revised ?? ctx.verification,
        ).filter((i) => !i.passed && !failingNow.has(i.id))
        if (introduced.length > 0) {
          // 不落地：这一份按"输出不可用"处理，原因附回同一轮
          candidate = null
          brokeCheck = true
          unusable = `${what}落地之后构建层检查会多出没通过的项：${introduced.map((i) => `${i.label}：${i.detail}`).join('；')}`
        }
      }
      if (candidate === null) {
        const line = text.repairUnusable(unusable.slice(0, 200))
        await updateCard(ctx.projectId, card.id, (c) => {
          if (c.kind === 'activity') c.items.push(line)
        })
        if (reminder !== '') return 'failed'
        // 提示词里多带一些原文：编译报错带着出错那几行的代码
        const reason = unusable.slice(0, 600)
        reminder = brokeCheck
          ? `上一轮的输出不可用：${reason}。重新给出补丁：补丁打上去之后，原来通过的每一项检查都必须仍然通过——每个文件都要能编译（括号、引号与 JSX 标签闭合），已有的定位名不要删。`
          : `上一轮的输出不可用：${reason}。请严格按要求的格式重新输出，find 必须能在现有文件里原样找到，不要重写整份文件。`
        continue
      }
      const { html, out } = candidate
      if ('patch' in out) {
        ctx.appliedPatchCount = (ctx.appliedPatchCount ?? 0) + out.patch.length
        ctx.patchErrors = []
      }
      ctx.html = html
      ctx.truncated = false
      await store.writeArtifact(`r:${ctx.runId}`, html)
      // 判断写回这张卡片；验证项的修订核对之后才采用（ADR-0029）
      if ('patch' in out) {
        const lines = [...(out.diagnosis ? [text.diagnosisItem(out.diagnosis)] : []), text.patchItem(out.patch.length)]
        await updateCard(ctx.projectId, card.id, (c) => {
          if (c.kind === 'activity') c.items.push(...lines)
        })
        await applyVerificationRevision(ctx, out)
      }
      return 'repaired'
    }
  }

  /** 验证项的修订（ADR-0029）：核对通过才采用并出卡片说明；不采用也出卡片说明，不悄悄丢掉。 */
  async function applyVerificationRevision(ctx: RunContext, out: RepairOut): Promise<void> {
    if (!('patch' in out) || out.verification === undefined) return
    const revised = revisedVerificationPlan(ctx.verification, out.verification)
    if (revised === null) {
      await addCard(ctx.projectId, noticeCard(ctx, t(ctx.lang).verificationRevisionRejected, 'warning'))
      return
    }
    ctx.verification = revised
    await addCard(ctx.projectId, noticeCard(ctx, t(ctx.lang).verificationRevised, 'info'))
  }

  /** 第 5 步：构建层检查（八项）；不通过就自动修复一次再查一遍，仍不通过才进草稿。 */
  async function doCheckStep(ctx: RunContext): Promise<void> {
    for (;;) {
      const items = await recordBuildCheck(ctx)
      if (allPassed(items)) break
      const failed = items.filter((i) => !i.passed).map((i) => `${i.label}：${i.detail}`)
      ctx.lastFailedItems = failed
      if ((await autoRepair(ctx, failed)) !== 'repaired') throw new BuildCheckFailed(failed)
    }
    await setRunProgress(ctx, 6, t(ctx.lang).stepActivity(6))
  }

  /**
   * 第 6 步：行为层验证。挂起等浏览器交回结果；等到运行的时间上限为止（BR-14）。
   * 不通过时先判断再恢复、再验证，最多 AUTO_RECOVER_ROUNDS 轮（ADR-0029）；演示数据不自动恢复，照旧直接进草稿。
   */
  async function doVerifyStep(ctx: RunContext): Promise<void> {
    await enterVerification(ctx)
    for (;;) {
      ensureTime(ctx)
      const report = await waitForVerification(ctx, ctx.runId)
      try {
        await applyVerificationReport(ctx, report)
        return
      } catch (e) {
        // 浏览器端中止（沙箱不可用、动作超时）：页面里跑不下去，再让模型改代码也验不了，直接进草稿
        if (!(e instanceof VerificationFailed) || report.aborted || ctx.source === 'demo' || ctx.html === null) throw e
        // 等待验证的状态先收掉：接下来是在等模型，不是在等浏览器
        await store.update(ctx.projectId, (p) => {
          if (p.run?.id === ctx.runId) {
            p.run.status = 'running'
            p.run.waitingFor = null
          }
          return null
        })
        // 轮数用完、补丁命中不了、额度不够：autoRepair 回 failed，照旧带着没通过的项进草稿
        if ((await autoRepair(ctx, e.failedItems, 'verification')) !== 'repaired') throw e
        await doCheckStep(ctx)
        await enterVerification(ctx)
      }
    }
  }

  /**
   * 进入（或重新进入）等待验证：记下这一轮的验证项与产物，运行上的 verifyAttempt 加一——
   * 浏览器按它区分做过的目标，同一轮运行里才会再执行一次。服务重启后恢复的运行带着已有的验证卡片
   * 重新进入，不重复出卡片。
   */
  async function enterVerification(ctx: RunContext): Promise<void> {
    const project = await store.get(ctx.projectId)
    const cards = project?.cards.filter((c) => c.kind === 'verification' && c.runId === ctx.runId && !ctx.laneId).length ?? 0
    const attempt = ctx.verifyAttempt === undefined ? Math.max(cards, 1) : cards + 1
    ctx.verifyAttempt = attempt
    await store.update(ctx.projectId, (p) => {
      if (p.run?.id === ctx.runId) {
        p.run.artifactRef = `r:${ctx.runId}`
        p.run.verificationPlan = ctx.verification
        p.run.status = 'waiting'
        p.run.waitingFor = 'verification'
        p.run.step = 6
        p.run.verifyAttempt = attempt
      }
      return null
    })
    if (attempt <= cards) return
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.runId,
      kind: 'verification',
      source: ctx.source,
      status: 'running',
      items: [],
      criteria: [],
    })
  }

  /**
   * 行为层验证的取回：服务端无头沙箱优先（ADR-0032）——runner 可用就先标记宿主（浏览器端看到即退避），
   * 在进程内执行同一份验证计划；runner 失败则清掉标记，退回浏览器降级通道，剩余时间照常计时。
   */
  function waitForVerification(ctx: RunContext, key: string): Promise<VerificationReport> {
    if (deps.verifyRunner?.available()) return runServerVerification(ctx, key)
    return waitForBrowserVerification(ctx, key)
  }

  async function setVerifyHost(ctx: RunContext, host: 'server' | 'client'): Promise<void> {
    await store.update(ctx.projectId, (p) => {
      if (ctx.laneId) {
        const lane = p.race?.lanes.find((l) => l.id === ctx.laneId)
        if (lane) lane.verifyHost = host
      } else if (p.run?.id === ctx.runId) {
        p.run.verifyHost = host
      }
      return null
    })
  }

  async function runServerVerification(ctx: RunContext, key: string): Promise<VerificationReport> {
    const runner = deps.verifyRunner
    if (!runner) return waitForBrowserVerification(ctx, key)
    await setVerifyHost(ctx, 'server')
    try {
      return await runner.execute(
        { projectId: ctx.projectId, runId: key, artifactRef: `r:${ctx.runId}`, plan: ctx.verification ?? { checks: [] } },
        ctx.signal,
      )
    } catch (err) {
      if (ctx.signal.aborted) throw err
      await setVerifyHost(ctx, 'client')
      console.warn('[verify-runner] 服务端执行失败，退回浏览器通道：', err instanceof Error ? err.message : err)
      return waitForBrowserVerification(ctx, key)
    }
  }

  function waitForBrowserVerification(ctx: RunContext, key: string): Promise<VerificationReport> {
    const early = earlyReports.get(key)
    if (early) {
      earlyReports.delete(key)
      return Promise.resolve(early)
    }
    return new Promise<VerificationReport>((resolve, reject) => {
      let settled = false
      const remaining = Math.max(0, ctx.deadlineMs - now())
      const timer = sleep(remaining, ctx.signal).then(
        () => {
          if (settled) return
          settled = true
          pendingVerify.delete(key)
          reject(new DeadlineError('行为层验证没有等到结果'))
        },
        (e) => {
          if (settled) return
          settled = true
          pendingVerify.delete(key)
          reject(e)
        },
      )
      pendingVerify.set(key, (report) => {
        if (settled) return
        settled = true
        pendingVerify.delete(key)
        resolve(report)
      })
      void timer.catch(() => undefined)
    })
  }

  /** 把交回的结果落到验证卡片；四项或任一完成标准不过就抛 VerificationFailed → 草稿。 */
  async function applyVerificationReport(ctx: RunContext, report: VerificationReport): Promise<void> {
    const plan = ctx.verification ?? { checks: [] }
    const items = verificationItems(ctx.lang, report.rendered, report.errors, plan, report.results)
    const criteria = plan.checks.map((check) => {
      const result = report.results.find((r) => r.criterion === check.criterion)
      return { text: check.criterion, passed: result?.passed === true, error: result?.error ?? '没有对应的验证结果' }
    })
    const ok = items.every((i) => i.passed) && criteria.every((c) => c.passed)
    ctx.results = report.results
    const project = await store.get(ctx.projectId)
    // 同一轮运行里可能验证过几次（自动恢复之后重新验证）：结果落在最新的一张卡片上
    const card = [...(project?.cards ?? [])]
      .reverse()
      .find((c) => c.kind === 'verification' && (ctx.laneId ? c.laneId === ctx.laneId : c.runId === ctx.runId))
    if (card) {
      await updateCard(ctx.projectId, card.id, (c) => {
        if (c.kind === 'verification') {
          c.status = ok ? 'done' : 'failed'
          c.items = items
          c.criteria = criteria
          c.host = report.host ?? 'client'
        }
      })
    }
    if (!ok) {
      const failed = [
        ...items.filter((i) => !i.passed).map((i) => `${i.label}：${i.detail}`),
        ...criteria.filter((c) => !c.passed).map((c) => `${c.text}：${c.error}`),
      ]
      ctx.lastFailedItems = failed
      throw new VerificationFailed(failed)
    }
    await setRunProgress(ctx, 7, t(ctx.lang).stepActivity(7))
  }

  /** 四项行为层验证的结果；后两项来自验证项按 kind 聚合，没有该类验证项视为通过（detail 说明）。 */
  function verificationItems(
    lang: Language,
    rendered: boolean,
    errors: string[],
    plan: VerificationPlan,
    results: VerificationResult[],
  ): CheckItem[] {
    const labelsText = labels(lang)
    const group = (kind: 'interaction' | 'persistence'): { passed: boolean; detail: string } => {
      const checks = plan.checks.filter((c) => c.kind === kind)
      if (checks.length === 0) return { passed: true, detail: labelsText.detailNone }
      const failed = checks.filter((c) => {
        const r = results.find((x) => x.criterion === c.criterion && x.kind === kind)
        return r === undefined || !r.passed
      })
      if (failed.length === 0) return { passed: true, detail: labelsText.detailOk }
      return {
        passed: false,
        detail: failed
          .map((c) => {
            const r = results.find((x) => x.criterion === c.criterion)
            return `${c.criterion}：${r?.error || '没有对应的验证结果'}`
          })
          .join('；'),
      }
    }
    const interaction = group('interaction')
    const persistence = group('persistence')
    return [
      { id: 'rendered', label: labelsText.rendered, passed: rendered, detail: rendered ? labelsText.detailOk : '页面没有渲染出来' },
      { id: 'noErrors', label: labelsText.noErrors, passed: errors.length === 0, detail: errors.length === 0 ? labelsText.detailOk : errors.join('；') },
      { id: 'interaction', label: labelsText.interaction, passed: interaction.passed, detail: interaction.detail },
      { id: 'persistence', label: labelsText.persistence, passed: persistence.passed, detail: persistence.detail },
    ]
  }

  /** 第 7 步：验收。逐条完成标准都要在结果里且通过（不变量 8）。 */
  async function doAcceptanceStep(ctx: RunContext): Promise<void> {
    const plan = ctx.verification ?? { checks: [] }
    const passed = plan.checks.filter((c) => ctx.results.some((r) => r.criterion === c.criterion && r.passed))
    await emitDemoDelay(ctx)
    await addCard(
      ctx.projectId,
      activityCard(
        ctx,
        t(ctx.lang).acceptanceTitle,
        t(ctx.lang).acceptanceDetail(plan.checks.length, passed.length),
        plan.checks.map((c) => t(ctx.lang).acceptanceItem(c.criterion)),
      ),
    )
    const failed = plan.checks.filter((c) => !ctx.results.some((r) => r.criterion === c.criterion && r.passed))
    if (failed.length > 0) {
      throw new VerificationFailed(failed.map((c) => `${c.criterion}：没有通过的验证结果`))
    }
    await setRunProgress(ctx, 8, t(ctx.lang).stepActivity(8))
  }

  /** 第 8 步：交付。唯一写版本的入口（不变量 2）。 */
  async function doDeliverStep(ctx: RunContext): Promise<void> {
    const project = await store.get(ctx.projectId)
    const versionNumber = (project?.versions.reduce((m, v) => Math.max(m, v.number), 0) ?? 0) + 1
    const versionId = randomUUID()
    const sizeBytes = Buffer.byteLength(ctx.html ?? '', 'utf8')
    const title = ctx.spec?.title ?? ctx.messageText.slice(0, 20)
    await emitDemoDelay(ctx)
    await store.update(ctx.projectId, (p) => {
      p.versions.push({
        id: versionId,
        number: versionNumber,
        title,
        createdAt: iso(),
        source: ctx.source,
        artifactRef: `v:${versionId}`,
        sizeBytes,
        form: artifactForm(ctx.html ?? ''),
      })
      p.currentVersionId = versionId
      p.cards.push({
        id: randomUUID(),
        createdAt: iso(),
        runId: ctx.runId,
        kind: 'version',
        source: ctx.source,
        status: 'done',
        versionId,
        versionNumber,
        title,
      })
      p.cards.push(buildReportCard(ctx))
      return null
    })
    await store.copyArtifact(`r:${ctx.runId}`, `v:${versionId}`)
    await finalizeRun(ctx)
  }

  function buildReportCard(ctx: RunContext): Card {
    const text = t(ctx.lang)
    const passedCriteria = ctx.results.filter((r) => r.passed).map((r) => r.criterion)
    let report: ReportData
    if (ctx.brainReport) {
      report = {
        changed: ctx.brainReport.changed,
        verified: passedCriteria.length > 0 ? passedCriteria : ctx.brainReport.verified,
        unverified: ctx.brainReport.unverified,
      }
    } else {
      report = {
        changed: ctx.change ? ctx.change.changes : (ctx.plan?.steps.map((s) => s.title) ?? []),
        verified: passedCriteria,
        unverified: [...(ctx.spec?.outOfScope ?? []), text.reportFixedNarrow, text.reportSuggestNext],
      }
    }
    return {
      id: randomUUID(),
      createdAt: iso(),
      runId: ctx.runId,
      kind: 'report',
      source: ctx.source,
      status: 'done',
      changed: report.changed,
      verified: report.verified,
      unverified: report.unverified,
    }
  }

  // ---------- 失败 → 草稿 ----------

  async function handleRunFailure(ctx: RunContext, e: unknown): Promise<void> {
    if (e instanceof DemoLimitationError) {
      await addCard(ctx.projectId, noticeCard(ctx, e.message || t(ctx.lang).demoEndNoContent, 'info'))
      await finalizeRun(ctx)
      return
    }
    const aborted = ctx.signal.aborted || e instanceof CallAbortedError
    let reason: DraftReason
    let failedItems: string[]
    if (aborted) {
      reason = 'stopped'
      failedItems = []
    } else if (e instanceof BudgetError) {
      reason = 'runLimit'
      // 额度是在修这些项的时候用完的：照实列出，不让"超出上限"一句把它们盖住（ADR-0029）。
      // 这一轮还没来得及查就没了额度（比如判定那一次调用），就只写上限那一句。
      const pending = ctx.lastFailedItems ?? ctx.reuse.failedItems
      failedItems = [...pending, t(ctx.lang).runLimitItem(ctx.budget.limit)]
    } else if (e instanceof DeadlineError) {
      reason = 'timeout'
      failedItems = [e.message]
    } else if (e instanceof ModelError && e.category === 'queue-timeout') {
      reason = 'queueTimeout'
      failedItems = [e.message]
    } else if (e instanceof BuildCheckFailed) {
      reason = 'buildCheck'
      failedItems = e.failedItems
    } else if (e instanceof VerificationFailed) {
      reason = 'verification'
      failedItems = e.failedItems
    } else if (e instanceof ContentError) {
      reason = 'buildCheck'
      failedItems = [e.message]
    } else {
      console.error(`[pipeline] 运行 ${ctx.runId} 出现未预期的错误：`, e)
      reason = 'stopped'
      failedItems = [e instanceof Error ? e.message : String(e)]
    }
    await writeDraft(ctx.projectId, {
      reason,
      failedItems,
      stoppedAtStep: ctx.step,
      spec: ctx.spec,
      plan: ctx.plan,
      verificationPlan: ctx.verification,
      source: ctx.source,
      kind: ctx.kind,
      title: ctx.spec?.title ?? ctx.change?.summary ?? ctx.messageText.slice(0, 20),
      messageText: ctx.messageText,
      artifactFrom: ctx.html !== null ? `r:${ctx.runId}` : null,
    })
    await finalizeRun(ctx)
  }

  // ---------- 运行入口 ----------

  async function executeRun(projectId: string): Promise<void> {
    if (runActive.has(projectId)) {
      rerunRequested.add(projectId)
      return
    }
    runActive.add(projectId)
    const controller = beginExec(projectId)
    try {
      const project = await store.get(projectId)
      if (!project?.run) return
      const ctx = buildContext(project, controller.signal)
      // 从草稿继续的运行沿用草稿的来源
      const draftSource = project.drafts.find((d) => d.id === project.run?.fromDraftId)?.source
      ctx.brain = await brainFor(draftSource ?? project.run!.source)
      if (ctx.fromDraftId) {
        // "从草稿继续"：旧草稿标记为已继续（ADR-0015）
        await store.update(projectId, (p) => {
          const draft = p.drafts.find((d) => d.id === ctx.fromDraftId)
          if (draft && draft.status === 'open') draft.status = 'continued'
          const card = p.cards.find((c) => c.kind === 'draft' && c.draftId === ctx.fromDraftId)
          if (card && card.kind === 'draft' && card.status === 'open') card.status = 'continued'
          return null
        })
      }
      if (ctx.kind !== 'first') {
        ctx.reuse.baseHtml = await loadBaseHtml(projectId, ctx.fromDraftId)
      }
      try {
        if (ctx.mode === 'race' && ctx.kind === 'first' && !project.race) {
          await startRace(ctx)
          return
        }
        await runStepsWithFallback(ctx)
      } catch (e) {
        await handleRunFailure(ctx, e)
      }
    } finally {
      runActive.delete(projectId)
      endExec(projectId)
      // 上一轮收尾时平台层取出了排队的下一条并调了 start：那时这一轮还在登记里，补跑一次
      if (rerunRequested.delete(projectId)) void executeRun(projectId)
    }
  }

  // ---------- 赛马 ----------

  async function startRace(ctx: RunContext): Promise<void> {
    // 规格只出一份（BR-8）；批准之前没有写代码的调用在这里同样成立
    await specWithFallback(ctx)
    if (ctx.signal.aborted) throw new CallAbortedError()
    if (!ctx.spec || !ctx.verification) throw new ContentError('赛马缺少规格')
    const laneIds = [randomUUID(), randomUUID()]
    const project = await store.get(ctx.projectId)
    const specCard = [...(project?.cards ?? [])].reverse().find((c) => c.runId === ctx.runId && c.kind === 'spec')
    await store.update(ctx.projectId, (p) => {
      p.race = {
        status: 'racing',
        startedAt: iso(),
        messageCardId: ctx.messageCardId,
        specCardId: specCard?.id ?? '',
        lanes: laneIds.map((id, index) => ({
          id,
          index: index as 0 | 1,
          source: ctx.source,
          status: 'running',
          step: 3,
          activity: t(ctx.lang).stepActivity(3),
          retry: null,
          modelWait: null,
          queuePosition: null,
          failedCount: 0,
          best: false,
          title: t(ctx.lang).laneTitle(index as 0 | 1),
          artifactRef: null,
          verificationPlan: ctx.verification,
          report: null,
          draftId: null,
        })),
        selectedLaneId: null,
      }
      if (p.run?.id === ctx.runId) p.run = null
      return null
    })
    const raceCtx = ctx
    const lane0 = laneIds[0]
    const lane1 = laneIds[1]
    if (!lane0 || !lane1) throw new ContentError('赛马的两路没有建立')
    void driveLane(ctx.projectId, lane0, raceCtx, 0)
    void driveLane(ctx.projectId, lane1, raceCtx, 1)
  }

  async function specWithFallback(ctx: RunContext): Promise<void> {
    for (let pass = 0; pass < 2; pass++) {
      try {
        await doSpecStep(ctx)
        return
      } catch (e) {
        if (pass === 1) throw e
        if (ctx.signal.aborted) throw e
        if (e instanceof ModelError && e.category !== 'queue-timeout') {
          const demoBrain = await getDemoBrain()
          if (!demoBrain) throw new DemoLimitationError(t(ctx.lang).demoEndNoContent)
          ctx.source = 'demo'
          await demoSwitchNotice(ctx)
          ctx.brain = demoBrain
          await resetToDemo(ctx)
          continue
        }
        throw e
      }
    }
  }

  /** 计划赛马：规格与问答已在主运行完成；两路并行各出一份带 lane 标记的计划卡（ADR-0028）。 */
  async function startPlanRace(ctx: RunContext, answerText: string | null): Promise<void> {
    if (!ctx.spec || !ctx.verification) throw new ContentError('计划赛马缺少规格')
    const laneIds = [randomUUID(), randomUUID()]
    const project = await store.get(ctx.projectId)
    const specCard = [...(project?.cards ?? [])].reverse().find((c) => c.runId === ctx.runId && c.kind === 'spec')
    await store.update(ctx.projectId, (p) => {
      p.race = {
        status: 'racing',
        stage: 'plans',
        startedAt: iso(),
        messageCardId: ctx.messageCardId,
        specCardId: specCard?.id ?? '',
        sharedPlanCardId: null,
        lanes: laneIds.map((id, index) => ({
          id,
          index: index as 0 | 1,
          source: ctx.source,
          status: 'running',
          step: 3,
          activity: t(ctx.lang).stepActivity(3),
          retry: null,
          modelWait: null,
          queuePosition: null,
          failedCount: 0,
          best: false,
          title: t(ctx.lang).laneTitle(index as 0 | 1),
          artifactRef: null,
          verificationPlan: ctx.verification,
          report: null,
          draftId: null,
        })),
        selectedLaneId: null,
      }
      if (p.run?.id === ctx.runId) p.run = null
      return null
    })
    void drivePlanLane(ctx.projectId, laneIds[0]!, ctx, 0, answerText)
    void drivePlanLane(ctx.projectId, laneIds[1]!, ctx, 1, answerText)
  }

  /** 计划赛马的一路：只跑计划，产出即通过；失败按一路失败处理（草稿停在计划步）。 */
  async function drivePlanLane(
    projectId: string,
    laneId: string,
    raceCtx: RunContext,
    laneIndex: 0 | 1,
    answerText: string | null,
  ): Promise<void> {
    if (laneActive.has(laneId)) return
    laneActive.add(laneId)
    const controller = beginExec(projectId)
    try {
      const project = await store.get(projectId)
      const lane = project?.race?.lanes.find((l) => l.id === laneId)
      if (!project?.race || !lane) return
      const ctx: RunContext = {
        ...raceCtx,
        runId: laneId,
        laneId,
        raceLane: laneIndex,
        signal: controller.signal,
        budget: { used: 0, limit: config.limits.callsFirst },
        step: lane.step,
        brain: await brainFor(lane.source),
        source: lane.source,
        plan: null,
        change: null,
        html: null,
        truncated: false,
        patchErrors: [],
        appliedPatchCount: null,
        autoRepairs: 0,
        buildSteps: null,
        brainReport: null,
        question: null,
        results: [],
        reuse: { spec: raceCtx.spec, plan: null, verification: raceCtx.verification, failedItems: [], baseHtml: null },
      }
      try {
        // 与构建路同法：模型不可用时这一路切演示大脑再来一次（不变量 6）
        for (let pass = 0; ; pass++) {
          try {
            const out = await ctx.brain.plan({
              text: ctx.messageText,
              spec: ctx.spec!,
              answer: answerText,
              raceLane: laneIndex,
              language: ctx.lang,
              signal: ctx.signal,
              hooks: hooksFor(ctx),
              budget: ctx.budget,
            })
            ctx.plan = out.plan
            await emitDemoDelay(ctx)
            await addCard(ctx.projectId, {
              id: randomUUID(),
              createdAt: iso(),
              runId: laneId,
              laneId,
              kind: 'plan',
              source: ctx.source,
              status: 'waiting',
              summary: out.plan.summary,
              steps: out.plan.steps,
              decisions: out.plan.decisions,
              verification: out.plan.verification,
              answerText,
            })
            laneResults.set(laneId, { plan: out.plan, criteriaPassed: 0, errorCount: 0, bytes: 0 })
            await setLane(ctx, { status: 'passed', step: 3 })
            break
          } catch (e) {
            if (pass === 1) throw e
            if (ctx.signal.aborted) throw e
            if (e instanceof ModelError && e.category !== 'queue-timeout') {
              const demoBrain = await getDemoBrain()
              if (!demoBrain) throw new DemoLimitationError(t(ctx.lang).demoEndNoContent)
              ctx.source = 'demo'
              await demoSwitchNotice(ctx)
              ctx.brain = demoBrain
              await resetToDemo(ctx)
              continue
            }
            throw e
          }
        }
      } catch (e) {
        await handleLaneFailure(ctx, e)
      } finally {
        laneActive.delete(laneId)
      }
      await maybeFinalizeRace(projectId)
    } finally {
      endExec(projectId)
    }
  }

  /** 计划赛马的确认：选中一路的计划升为主计划，未选一路的卡片退场；随后平台合成"怎么实施？"的问题卡（ADR-0028）。 */
  async function confirmPlanRace(projectId: string, project: Project, race: RaceState): Promise<void> {
    const lane = race.lanes.find((l) => l.id === race.selectedLaneId)
    if (!lane || lane.status !== 'passed') throw new PipelineConflictError('选中的一路没有通过')
    const specCard = [...project.cards].reverse().find((c) => c.id === race.specCardId)
    const lang = project.language
    // 实施运行沿用规格卡所在的运行 id：buildContext 靠它把规格与升主的计划带回上下文
    const implRunId = specCard?.runId ?? randomUUID()
    const startedAt = iso()
    await store.update(projectId, (p) => {
      const main = p.cards.filter((c) => !c.laneId)
      const chosen = p.cards.filter((c) => c.laneId === lane.id)
      for (const c of chosen) {
        c.laneId = undefined
        // 选中即批准：升主的计划卡直接标 approved，避免它带着 waiting 流进主对话后出现
        // 无效的批准/拒绝按钮（真正的决定入口是下面那张"怎么实施"问题卡）
        if (c.kind === 'plan') {
          c.runId = implRunId
          c.status = 'approved'
        }
      }
      // 未选一路的卡片整体退到对话流末尾：计划不是生成物，不进草稿区（ADR-0028）
      const otherHidden = p.cards.filter((c) => c.laneId !== undefined && c.laneId !== lane.id)
      p.cards = [...main, ...chosen, ...otherHidden]
      p.race = null
      p.run = {
        id: implRunId,
        kind: 'first',
        mode: 'plan-race',
        source: lane.source,
        status: 'waiting',
        step: 4,
        activity: t(lang).stepActivity(4),
        waitingFor: 'question',
        startedAt,
        deadline: new Date(Date.parse(startedAt) + config.limits.runSeconds * 1000).toISOString(),
        messageCardId: race.messageCardId,
        fromDraftId: null,
        retry: null,
        modelWait: null,
        queuePosition: null,
        artifactRef: null,
        verificationPlan: race.lanes[0]?.verificationPlan ?? null,
      }
      p.cards.push({
        id: randomUUID(),
        createdAt: iso(),
        runId: implRunId,
        kind: 'question',
        source: lane.source,
        status: 'waiting',
        purpose: 'impl-choice',
        question: t(lang).implChoiceQuestion,
        options: [
          { id: 'single', label: t(lang).implChoiceSingle },
          { id: 'double', label: t(lang).implChoiceDouble },
        ],
        answerId: null,
      })
      return null
    })
    laneResults.delete(lane.id)
    const other = race.lanes.find((l) => l.id !== lane.id)
    if (other) laneResults.delete(other.id)
  }


  async function driveLane(projectId: string, laneId: string, raceCtx: RunContext, laneIndex: 0 | 1, waitOnly = false): Promise<void> {
    if (laneActive.has(laneId)) return
    laneActive.add(laneId)
    const controller = beginExec(projectId)
    try {
      const project = await store.get(projectId)
      const lane = project?.race?.lanes.find((l) => l.id === laneId)
      if (!project?.race || !lane) return
      const ctx: RunContext = {
        ...raceCtx,
        runId: laneId,
        laneId,
        raceLane: laneIndex,
        signal: controller.signal,
        budget: { used: 0, limit: config.limits.callsFirst },
        step: lane.step,
        brain: await brainFor(lane.source),
        source: lane.source,
        plan: null,
        change: null,
        html: null,
        truncated: false,
        patchErrors: [],
        appliedPatchCount: null,
        autoRepairs: 0,
        buildSteps: null,
        brainReport: null,
        question: null,
        results: [],
        reuse: { spec: raceCtx.spec, plan: raceCtx.reuse.plan, verification: raceCtx.verification, failedItems: [], baseHtml: null },
      }
      try {
        if (waitOnly) {
          // 服务重启后的恢复：这一路已经在等浏览器，重新挂等
          ensureTime(ctx)
          const report = await waitForVerification(ctx, laneId)
          await applyLaneVerification(ctx, report)
          await setLanePassed(ctx, report)
        } else {
          await runLaneStepsWithFallback(ctx)
        }
      } catch (e) {
        await handleLaneFailure(ctx, e)
      } finally {
        laneActive.delete(laneId)
      }
      await maybeFinalizeRace(projectId)
    } finally {
      endExec(projectId)
    }
  }

  async function runLaneStepsWithFallback(ctx: RunContext, work: (ctx: RunContext) => Promise<void> = runLaneSteps): Promise<void> {
    for (let pass = 0; pass < 2; pass++) {
      try {
        await work(ctx)
        return
      } catch (e) {
        if (pass === 1) throw e
        if (ctx.signal.aborted) throw e
        if (e instanceof ModelError && e.category !== 'queue-timeout') {
          const demoBrain = await getDemoBrain()
          if (!demoBrain) throw new DemoLimitationError(t(ctx.lang).demoEndNoContent)
          ctx.source = 'demo'
          await demoSwitchNotice(ctx)
          ctx.brain = demoBrain
          await resetToDemo(ctx)
          continue
        }
        throw e
      }
    }
  }

  /** 一路走第 3 到 7 步：计划、构建、检查、验证（等浏览器）、验收。计划赛马确认后的两路共用选中的计划，不再各自规划。 */
  async function runLaneSteps(ctx: RunContext): Promise<void> {
    await setLane(ctx, { activity: t(ctx.lang).stepActivity(3) })
    if (ctx.reuse.plan) {
      ctx.plan = ctx.reuse.plan
      await emitDemoDelay(ctx)
      await addCard(
        ctx.projectId,
        activityCard(ctx, t(ctx.lang).planTitle, `${t(ctx.lang).sharedPlanNote}：${ctx.plan.summary}`, ctx.plan.steps.map((s) => `${s.title}：${s.detail}`)),
      )
    } else {
      const plan = await ctx.brain.plan({
        text: ctx.messageText,
        spec: ctx.spec!,
        answer: null,
        raceLane: ctx.raceLane,
        language: ctx.lang,
        signal: ctx.signal,
        hooks: hooksFor(ctx),
        budget: ctx.budget,
      })
      ctx.plan = plan.plan
      await emitDemoDelay(ctx)
      await addCard(
        ctx.projectId,
        activityCard(ctx, t(ctx.lang).planTitle, plan.plan.summary, plan.plan.steps.map((s) => `${s.title}：${s.detail}`)),
      )
    }
    await setRunProgress(ctx, 4, t(ctx.lang).stepActivity(4))
    ensureTime(ctx)
    const out = await ctx.brain.code({
      text: ctx.messageText,
      spec: ctx.spec!,
      verification: ctx.verification!,
      plan: ctx.plan,
      raceLane: ctx.raceLane,
      language: ctx.lang,
      signal: ctx.signal,
      hooks: hooksFor(ctx),
      budget: ctx.budget,
    })
    ctx.html = out.html
    ctx.truncated = out.truncated
    ctx.buildSteps = out.buildSteps ?? null
    ctx.brainReport = out.report ?? null
    const steps =
      ctx.buildSteps ?? [
        {
          title: t(ctx.lang).genCode,
          detail: t(ctx.lang).stepActivity(4, t(ctx.lang).genCode),
          items: [codeSizeItem(ctx.lang, out.html)],
        },
      ]
    for (const step of steps) {
      await emitDemoDelay(ctx)
      await addCard(ctx.projectId, activityCard(ctx, step.title, step.detail, step.items))
    }
    await runLaneTail(ctx)
  }

  /** 两路共用的第 5–7 步：构建层检查（含自动修复一次）、行为层验证（等浏览器）、验收；通过后记一路的结果（ADR-0028 B6 起，构建路与编辑路共用）。 */
  async function runLaneTail(ctx: RunContext): Promise<void> {
    if (ctx.html === null) throw new ContentError('这一路没有产出内容')
    await store.writeArtifact(`r:${ctx.runId}`, ctx.html)
    await setRunProgress(ctx, 5, t(ctx.lang).stepActivity(5))
    ensureTime(ctx)
    for (;;) {
      const items = await recordBuildCheck(ctx)
      if (allPassed(items)) break
      const failed = items.filter((i) => !i.passed).map((i) => `${i.label}：${i.detail}`)
      ctx.lastFailedItems = failed
      if ((await autoRepair(ctx, failed)) !== 'repaired') throw new BuildCheckFailed(failed)
    }
    await store.update(ctx.projectId, (p) => {
      const lane = p.race?.lanes.find((l) => l.id === ctx.laneId)
      if (lane) {
        lane.artifactRef = `r:${ctx.runId}`
        lane.verificationPlan = ctx.verification
        lane.status = 'waiting'
      }
      return null
    })
    await setRunProgress(ctx, 6, t(ctx.lang).stepActivity(6))
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, {
      id: randomUUID(),
      createdAt: iso(),
      runId: null,
      laneId: ctx.laneId,
      kind: 'verification',
      source: ctx.source,
      status: 'running',
      items: [],
      criteria: [],
    })
    ensureTime(ctx)
    const report = await waitForVerification(ctx, ctx.runId)
    await applyLaneVerification(ctx, report)
    await setRunProgress(ctx, 7, t(ctx.lang).stepActivity(7))
    await doAcceptanceStep(ctx)
    await setLanePassed(ctx, report)
  }

  /** 编辑赛马（ADR-0028 B6）：同一句修改、两路各判一次各出各的补丁，以当前版本为底；变更规格已由主运行出好。 */
  async function startEditRace(ctx: RunContext): Promise<void> {
    const laneIds = [randomUUID(), randomUUID()]
    const project = await store.get(ctx.projectId)
    const specCard = [...(project?.cards ?? [])].reverse().find((c) => c.runId === ctx.runId && c.kind === 'changeSpec')
    await store.update(ctx.projectId, (p) => {
      p.race = {
        status: 'racing',
        edit: true,
        startedAt: iso(),
        messageCardId: ctx.messageCardId,
        specCardId: specCard?.id ?? '',
        lanes: laneIds.map((id, index) => ({
          id,
          index: index as 0 | 1,
          source: ctx.source,
          status: 'running',
          step: 4,
          activity: t(ctx.lang).stepActivity(4),
          retry: null,
          modelWait: null,
          queuePosition: null,
          failedCount: 0,
          best: false,
          title: t(ctx.lang).laneTitle(index as 0 | 1),
          artifactRef: null,
          verificationPlan: ctx.verification,
          report: null,
          draftId: null,
        })),
        selectedLaneId: null,
      }
      if (p.run?.id === ctx.runId) p.run = null
      return null
    })
    void driveEditLane(ctx.projectId, laneIds[0]!, ctx, 0)
    void driveEditLane(ctx.projectId, laneIds[1]!, ctx, 1)
  }

  /** 编辑赛马的一路：以当前版本为底、按这一路自己的判定打补丁，再走两路共用的检查、验证与验收。 */
  async function driveEditLane(
    projectId: string,
    laneId: string,
    raceCtx: RunContext,
    laneIndex: 0 | 1,
    waitOnly = false,
  ): Promise<void> {
    if (laneActive.has(laneId)) return
    laneActive.add(laneId)
    const controller = beginExec(projectId)
    try {
      const project = await store.get(projectId)
      const lane = project?.race?.lanes.find((l) => l.id === laneId)
      if (!project?.race || !lane) return
      const ctx: RunContext = {
        ...raceCtx,
        runId: laneId,
        laneId,
        raceLane: laneIndex,
        signal: controller.signal,
        budget: { used: 0, limit: budgetLimitFor('edit', 'race') },
        step: lane.step,
        brain: await brainFor(lane.source),
        source: lane.source,
        plan: null,
        change: null,
        html: null,
        truncated: false,
        patchErrors: [],
        appliedPatchCount: null,
        autoRepairs: 0,
        buildSteps: null,
        brainReport: null,
        question: null,
        results: [],
        reuse: { spec: raceCtx.reuse.spec, plan: null, verification: raceCtx.verification, failedItems: [], baseHtml: null },
      }
      try {
        if (waitOnly) {
          // 服务重启后的恢复：这一路已经在等浏览器，重新挂等
          ensureTime(ctx)
          const report = await waitForVerification(ctx, laneId)
          await applyLaneVerification(ctx, report)
          await setLanePassed(ctx, report)
        } else {
          await runLaneStepsWithFallback(ctx, runEditLaneSteps)
        }
      } catch (e) {
        await handleLaneFailure(ctx, e)
      } finally {
        laneActive.delete(laneId)
      }
      await maybeFinalizeRace(projectId)
    } finally {
      endExec(projectId)
    }
  }

  /** 编辑赛马一路的第 4 步：判定与补丁各路自己出（raceLane 区分变体），应用后交给共用的尾部。 */
  async function runEditLaneSteps(ctx: RunContext): Promise<void> {
    const base = ctx.reuse.baseHtml ?? (await loadBaseHtml(ctx.projectId, null))
    ctx.reuse.baseHtml = base
    await emitDemoDelay(ctx)
    await addCard(ctx.projectId, activityCard(ctx, t(ctx.lang).initWorkspace, t(ctx.lang).initWorkspaceDetail, []))
    const out = await ctx.brain.edit({
      text: ctx.messageText,
      currentHtml: base === null ? null : promptViewOfArtifact(base),
      spec: ctx.reuse.spec ?? specOf((await store.get(ctx.projectId))!),
      language: ctx.lang,
      signal: ctx.signal,
      hooks: hooksFor(ctx),
      budget: ctx.budget,
      raceLane: ctx.raceLane,
    })
    if (out.kind === 'question') throw new ContentError('编辑赛马的一路把修改判成了提问')
    const result = applyArtifactPatches(base ?? '', out.patch)
    ctx.change = { summary: out.summary, changes: out.changes, criteria: out.criteria, patch: out.patch }
    ctx.verification = out.verification
    ctx.html = result.html
    ctx.patchErrors = result.errors
    ctx.appliedPatchCount = out.patch.length
    ctx.brainReport = out.report ?? null
    await emitDemoDelay(ctx)
    await addCard(
      ctx.projectId,
      activityCard(ctx, t(ctx.lang).editCode, out.summary, [t(ctx.lang).patchItem(out.patch.length)]),
    )
    await runLaneTail(ctx)
  }

  async function applyLaneVerification(ctx: RunContext, report: VerificationReport): Promise<void> {
    const plan = ctx.verification ?? { checks: [] }
    const items = verificationItems(ctx.lang, report.rendered, report.errors, plan, report.results)
    const criteria = plan.checks.map((check) => {
      const result = report.results.find((r) => r.criterion === check.criterion)
      return { text: check.criterion, passed: result?.passed === true, error: result?.error ?? '没有对应的验证结果' }
    })
    const ok = items.every((i) => i.passed) && criteria.every((c) => c.passed)
    ctx.results = report.results
    await emitDemoDelay(ctx)
    // 结果写回这一路那张"进行中"的验证卡片；没有（比如服务重启后的恢复）才新出一张
    const project = await store.get(ctx.projectId)
    const card = [...(project?.cards ?? [])].reverse().find((c) => c.kind === 'verification' && c.laneId === ctx.laneId)
    if (card) {
      await updateCard(ctx.projectId, card.id, (c) => {
        if (c.kind === 'verification') {
          c.status = ok ? 'done' : 'failed'
          c.items = items
          c.criteria = criteria
          c.host = report.host ?? 'client'
        }
      })
    } else {
      await addCard(ctx.projectId, {
        id: randomUUID(),
        createdAt: iso(),
        runId: null,
        laneId: ctx.laneId,
        kind: 'verification',
        source: ctx.source,
        status: ok ? 'done' : 'failed',
        items,
        criteria,
        host: report.host ?? 'client',
      })
    }
    if (!ok) {
      throw new VerificationFailed([
        ...items.filter((i) => !i.passed).map((i) => `${i.label}：${i.detail}`),
        ...criteria.filter((c) => !c.passed).map((c) => `${c.text}：${c.error}`),
      ])
    }
  }

  async function setLanePassed(ctx: RunContext, report: VerificationReport): Promise<void> {
    const bytes = Buffer.byteLength(ctx.html ?? '', 'utf8')
    laneResults.set(ctx.runId, {
      plan: ctx.plan,
      criteriaPassed: ctx.results.filter((r) => r.passed).length,
      errorCount: report.errors.length,
      bytes: bytes || laneResults.get(ctx.runId)?.bytes || 0,
    })
    const reportData: ReportData = ctx.brainReport ?? {
      changed: ctx.plan?.steps.map((s) => s.title) ?? ctx.change?.changes ?? [],
      verified: ctx.results.filter((r) => r.passed).map((r) => r.criterion),
      unverified: [...(ctx.spec?.outOfScope ?? []), t(ctx.lang).reportFixedNarrow, t(ctx.lang).reportSuggestNext],
    }
    await store.update(ctx.projectId, (p) => {
      const lane = p.race?.lanes.find((l) => l.id === ctx.laneId)
      if (lane) {
        lane.status = 'passed'
        lane.artifactRef = lane.artifactRef ?? `r:${ctx.runId}`
        lane.report = reportData
        lane.failedCount = 0
      }
      return null
    })
  }

  async function setLane(
    ctx: RunContext,
    patch: Partial<Pick<LaneState, 'status' | 'step' | 'activity' | 'failedCount' | 'best' | 'artifactRef' | 'report' | 'draftId'>>,
  ): Promise<void> {
    await store.update(ctx.projectId, (p) => {
      const lane = p.race?.lanes.find((l) => l.id === ctx.laneId)
      if (lane) Object.assign(lane, patch)
      return null
    })
  }

  async function handleLaneFailure(ctx: RunContext, e: unknown): Promise<void> {
    if (e instanceof DemoLimitationError) {
      await addCard(ctx.projectId, noticeCard(ctx, e.message || t(ctx.lang).demoEndNoContent, 'info'))
      await setLane(ctx, { status: 'failed' })
      return
    }
    const aborted = ctx.signal.aborted || e instanceof CallAbortedError
    let reason: DraftReason
    let failedItems: string[]
    let failedCount = 1
    if (aborted) {
      reason = 'raceStopped'
      failedItems = []
      failedCount = 0
    } else if (e instanceof BudgetError) {
      reason = 'runLimit'
      // 额度是在修这些项的时候用完的：照实列出，不让"超出上限"一句把它们盖住（ADR-0029）。
      // 这一轮还没来得及查就没了额度（比如判定那一次调用），就只写上限那一句。
      const pending = ctx.lastFailedItems ?? ctx.reuse.failedItems
      failedItems = [...pending, t(ctx.lang).runLimitItem(ctx.budget.limit)]
    } else if (e instanceof DeadlineError) {
      reason = 'timeout'
      failedItems = [e.message]
    } else if (e instanceof BuildCheckFailed || e instanceof VerificationFailed) {
      reason = e instanceof BuildCheckFailed ? 'buildCheck' : 'verification'
      failedItems = e.failedItems
      failedCount = e.failedItems.length
    } else if (e instanceof ModelError && e.category === 'queue-timeout') {
      reason = 'queueTimeout'
      failedItems = [e.message]
    } else {
      console.error(`[pipeline] 赛马一路 ${ctx.runId} 出现未预期的错误：`, e)
      reason = 'stopped'
      failedItems = [e instanceof Error ? e.message : String(e)]
    }
    await writeDraft(ctx.projectId, {
      reason,
      failedItems,
      stoppedAtStep: ctx.step,
      spec: ctx.spec,
      plan: ctx.plan,
      verificationPlan: ctx.verification,
      source: ctx.source,
      kind: 'first',
      title: ctx.spec?.title ?? ctx.messageText.slice(0, 20),
      messageText: ctx.messageText,
      artifactFrom: ctx.html !== null ? `r:${ctx.runId}` : null,
      laneId: ctx.laneId,
    })
    await store.update(ctx.projectId, (p) => {
      const lane = p.race?.lanes.find((l) => l.id === ctx.laneId)
      if (lane) {
        lane.status = aborted ? 'stopped' : 'failed'
        lane.failedCount = failedCount
        const card = [...p.cards].reverse().find((c) => c.kind === 'draft' && c.laneId === ctx.laneId)
        if (card && card.kind === 'draft') lane.draftId = card.draftId
      }
      return null
    })
  }

  /** 两路都结束后：都停 → 清赛马；有通过 → choosing 并标"更好的一路"；都没有 → nonePassed。 */
  async function maybeFinalizeRace(projectId: string): Promise<void> {
    const project = await store.get(projectId)
    const race = project?.race
    if (!race || race.status !== 'racing') return
    if (race.lanes.some((l) => l.status === 'running' || l.status === 'waiting')) return
    const messageText =
      project.cards.find((c) => c.id === race.messageCardId && c.kind === 'user')?.kind === 'user'
        ? (project.cards.find((c) => c.id === race.messageCardId) as { text: string } | undefined)?.text ?? ''
        : ''
    const spec = specOf(project)
    if (stopRequested.has(projectId)) {
      // 停止的是整个赛马：两路各留一份可以继续的草稿，已经跑完的那一路也一样
      for (const lane of race.lanes) {
        if (lane.draftId) continue
        const draftId = await writeDraft(projectId, {
          reason: 'raceStopped',
          failedItems: [],
          stoppedAtStep: lane.step,
          spec,
          plan: laneResults.get(lane.id)?.plan ?? null,
          verificationPlan: lane.verificationPlan,
          source: lane.source,
          kind: race.edit ? 'edit' : 'first',
          title: lane.title,
          messageText,
          artifactFrom: lane.artifactRef,
          laneId: lane.id,
        })
        await store.update(projectId, (p) => {
          const target = p.race?.lanes.find((l) => l.id === lane.id)
          if (target) {
            target.status = 'stopped'
            target.draftId = draftId
          }
          return null
        })
      }
      await store.update(projectId, (p) => {
        p.race = null
        return null
      })
      stopRequested.delete(projectId)
      await settle(projectId)
      return
    }
    const passed = race.lanes.filter((l) => l.status === 'passed')
    await store.update(projectId, (p) => {
      if (!p.race) return
      if (passed.length === 0) {
        p.race.status = 'nonePassed'
        return
      }
      p.race.status = 'choosing'
      if (race.stage === 'plans') return // 计划没有可验证的结果，不标 best，由人直接选（ADR-0028）
      const onlyPassedId = passed[0]?.id
      if (passed.length === 1 && onlyPassedId !== undefined) {
        const lane = p.race.lanes.find((l) => l.id === onlyPassedId)
        if (lane) lane.best = true
        return
      }
      // 两路都通过：先比通过的完成标准数，再比脚本错误数，再比生成物大小；相同就不标（BR-9）
      const idA = passed[0]?.id
      const idB = passed[1]?.id
      const a = idA !== undefined ? laneResults.get(idA) : undefined
      const b = idB !== undefined ? laneResults.get(idB) : undefined
      const score = (r?: { criteriaPassed: number; errorCount: number; bytes: number }) => ({
        c: r?.criteriaPassed ?? 0,
        e: r?.errorCount ?? 0,
        b: r?.bytes ?? 0,
      })
      const sa = score(a)
      const sb = score(b)
      let bestIndex: -1 | 0 | 1 = -1
      if (sa.c !== sb.c) bestIndex = sa.c > sb.c ? 0 : 1
      else if (sa.e !== sb.e) bestIndex = sa.e < sb.e ? 0 : 1
      else if (sa.b !== sb.b) bestIndex = sa.b < sb.b ? 0 : 1
      if (bestIndex >= 0) {
        const lane = p.race.lanes[bestIndex]
        if (lane) lane.best = true
      }
    })
    await settle(projectId)
  }

  // ---------- 赛马重启恢复用的上下文 ----------

  function raceContextOf(project: Project): RunContext | null {
    const race = project.race
    if (!race) return null
    const specCard = project.cards.find((c) => c.id === race.specCardId)
    const edit = race.edit === true
    if (!specCard || (edit ? specCard.kind !== 'changeSpec' : specCard.kind !== 'spec')) return null
    const sharedPlanCard = race.sharedPlanCardId
      ? project.cards.find((c) => c.id === race.sharedPlanCardId)
      : undefined
    const sharedPlan: PlanData | null =
      sharedPlanCard && sharedPlanCard.kind === 'plan'
        ? { summary: sharedPlanCard.summary, steps: sharedPlanCard.steps, decisions: sharedPlanCard.decisions, verification: sharedPlanCard.verification }
        : null
    const userCard = project.cards.find((c) => c.id === race.messageCardId && c.kind === 'user')
    return {
      projectId: project.id,
      runId: race.messageCardId,
      kind: edit ? 'edit' : 'first',
      mode: 'race',
      lang: project.language,
      messageCardId: race.messageCardId,
      messageText: userCard && userCard.kind === 'user' ? userCard.text : '',
      fromDraftId: null,
      // 同上：MAX_SAFE_INTEGER 会溢出 setTimeout，重启恢复的路等验证时瞬间超时
      deadlineMs: now() + config.limits.runSeconds * 1000,
      signal: new AbortController().signal,
      budget: { used: 0, limit: edit ? budgetLimitFor('edit', 'race') : config.limits.callsFirst },
      brain: modelBrain,
      source: race.lanes[0]?.source ?? 'demo',
      demoFromStart: noModelFromStart(),
      step: edit ? 4 : 3,
      reuse: { spec: edit ? specOf(project) : null, plan: sharedPlan, verification: null, failedItems: [], baseHtml: null },
      spec:
        specCard.kind === 'spec'
          ? { title: specCard.title, goal: specCard.goal, points: specCard.points, criteria: specCard.criteria, outOfScope: specCard.outOfScope }
          : specOf(project),
      verification: race.lanes[0]?.verificationPlan ?? null,
      question: null,
      plan: null,
      change:
        specCard.kind === 'changeSpec'
          ? { summary: specCard.summary, changes: specCard.changes, criteria: specCard.criteria, patch: specCard.patch ?? [] }
          : null,
      html: null,
      truncated: false,
      patchErrors: [],
      appliedPatchCount: null,
      autoRepairs: 0,
      buildSteps: null,
      brainReport: null,
      results: [],
    }
  }

  // ---------- 公开的流水线操作 ----------

  const pipeline: Pipeline = {
    async start(projectId) {
      const project = await store.get(projectId)
      if (!project) return
      if (project.run) {
        // 等用户的运行原样保留；回答与批准会驱动流水线（等待用户没有时长上限，BR-14）
        if (project.run.status === 'waiting' && (project.run.waitingFor === 'question' || project.run.waitingFor === 'approval')) return
        await executeRun(projectId)
        return
      }
      if (project.race && project.race.status === 'racing') {
        // 服务重启后的恢复：等验证的一路重新挂等；进行中的一路从自己的起点重新走
        const raceCtx = raceContextOf(project)
        if (!raceCtx) return
        for (const lane of project.race.lanes) {
          if (laneActive.has(lane.id)) continue
          if (lane.status === 'waiting' && lane.artifactRef && !project.race.edit) {
            void driveLane(projectId, lane.id, raceCtx, lane.index, true)
          } else if (lane.status === 'waiting' && lane.artifactRef) {
            void driveEditLane(projectId, lane.id, raceCtx, lane.index, true)
          } else if (lane.status === 'running') {
            if (project.race.edit) void driveEditLane(projectId, lane.id, raceCtx, lane.index)
            else void driveLane(projectId, lane.id, raceCtx, lane.index)
          }
        }
      }
    },

    async stop(projectId) {
      const tracker = execs.get(projectId)
      if (!tracker) return
      stopRequested.add(projectId)
      tracker.controller.abort()
      await whenIdle(projectId)
    },

    async answer(projectId, cardId, optionId) {
      const project = await store.get(projectId)
      const run = project?.run
      if (!project || !run || run.status !== 'waiting' || run.waitingFor !== 'question') {
        throw new PipelineConflictError('当前没有在等待问题回答的运行')
      }
      const card = [...project.cards].reverse().find((c) => c.id === cardId && c.kind === 'question')
      if (!card || card.kind !== 'question' || card.status !== 'waiting') {
        throw new PipelineConflictError('问题卡片不存在或已经回答过')
      }
      if (optionId !== null && !card.options.some((o) => o.id === optionId)) {
        throw new PipelineConflictError('回答的选项不存在')
      }
      if (card.kind === 'question' && card.purpose === 'impl-choice') {
        // 计划赛马确认后的实施方式：单路接着第 4 步跑；两路以选中计划建赛马（ADR-0028）
        const single = optionId !== 'double' // 跳过（null）按单路处理：不加增强
        await store.update(projectId, (p) => {
          const target = p.cards.find((c) => c.id === cardId)
          if (target && target.kind === 'question') {
            target.status = optionId === null ? 'skipped' : 'answered'
            target.answerId = optionId
          }
          if (p.run?.id === run.id) p.run.mode = single ? 'build' : 'race'
          return null
        })
        if (single) {
          await store.update(projectId, (p) => {
            if (p.run?.id === run.id) {
              p.run.status = 'running'
              p.run.waitingFor = null
            }
            return null
          })
          void executeRun(projectId)
          return
        }
        const specCard = [...project.cards].reverse().find((c) => c.kind === 'spec')
        const planCard = [...project.cards].reverse().find((c) => c.kind === 'plan' && c.status !== 'declined')
        const spec: SpecData | null =
          specCard && specCard.kind === 'spec'
            ? { title: specCard.title, goal: specCard.goal, points: specCard.points, criteria: specCard.criteria, outOfScope: specCard.outOfScope }
            : null
        const sharedPlan: PlanData | null =
          planCard && planCard.kind === 'plan'
            ? { summary: planCard.summary, steps: planCard.steps, decisions: planCard.decisions, verification: planCard.verification }
            : null
        const verification: VerificationPlan = run.verificationPlan ?? { checks: [] }
        const userCard = project.cards.find((c) => c.id === run.messageCardId && c.kind === 'user')
        const raceCtx: RunContext = {
          projectId,
          runId: run.id,
          kind: 'first',
          mode: 'race',
          lang: project.language,
          messageCardId: run.messageCardId,
          messageText: userCard && userCard.kind === 'user' ? userCard.text : '',
          fromDraftId: null,
          // 注意不能写 MAX_SAFE_INTEGER：sleep 会把它塞进 setTimeout，超过 2^31-1 被当成 1ms，验证等待瞬间超时
          deadlineMs: now() + config.limits.runSeconds * 1000,
          signal: new AbortController().signal,
          budget: { used: 0, limit: config.limits.callsFirst },
          brain: modelBrain,
          source: run.source,
          demoFromStart: noModelFromStart(),
          step: 4,
          reuse: { spec, plan: sharedPlan, verification, failedItems: [], baseHtml: null },
          spec,
          verification,
          question: null,
          plan: sharedPlan,
          change: null,
          html: null,
          truncated: false,
          patchErrors: [],
          appliedPatchCount: null,
          autoRepairs: 0,
          buildSteps: null,
          brainReport: null,
          results: [],
        }
        const laneIds = [randomUUID(), randomUUID()]
        await store.update(projectId, (p) => {
          p.race = {
            status: 'racing',
            stage: 'build',
            startedAt: iso(),
            messageCardId: run.messageCardId,
            specCardId: specCard?.id ?? '',
            sharedPlanCardId: planCard?.id ?? null,
            lanes: laneIds.map((id, index) => ({
              id,
              index: index as 0 | 1,
              source: run.source,
              status: 'running',
              step: 4,
              activity: t(project.language).stepActivity(4),
              retry: null,
              modelWait: null,
              queuePosition: null,
              failedCount: 0,
              best: false,
              title: t(project.language).laneTitle(index as 0 | 1),
              artifactRef: null,
              verificationPlan: verification,
              report: null,
              draftId: null,
            })),
            selectedLaneId: null,
          }
          if (p.run?.id === run.id) p.run = null
          return null
        })
        void driveLane(projectId, laneIds[0]!, raceCtx, 0)
        void driveLane(projectId, laneIds[1]!, raceCtx, 1)
        return
      }
      await store.update(projectId, (p) => {
        const target = p.cards.find((c) => c.id === cardId)
        if (target && target.kind === 'question') {
          target.status = optionId === null ? 'skipped' : 'answered'
          target.answerId = optionId
        }
        if (p.run?.id === run.id) {
          p.run.status = 'running'
          p.run.waitingFor = null
        }
        return null
      })
      void executeRun(projectId)
    },

    async decide(projectId, cardId, decision) {
      const project = await store.get(projectId)
      const run = project?.run
      if (!project || !run || run.status !== 'waiting' || run.waitingFor !== 'approval') {
        throw new PipelineConflictError('当前没有在等待计划批准的运行')
      }
      const card = [...project.cards].reverse().find((c) => c.id === cardId && c.kind === 'plan')
      if (!card || card.kind !== 'plan' || card.status !== 'waiting') {
        throw new PipelineConflictError('计划卡片不存在或已经决定过')
      }
      await store.update(projectId, (p) => {
        const target = p.cards.find((c) => c.id === cardId)
        if (target && target.kind === 'plan') target.status = decision === 'approve' ? 'approved' : 'declined'
        return null
      })
      if (decision === 'decline') {
        // 拒绝：不构建、不进草稿（BR-6）
        await store.update(projectId, (p) => {
          if (p.run?.id === run.id) p.run = null
          return null
        })
        await settle(projectId)
        return
      }
      await store.update(projectId, (p) => {
        if (p.run?.id === run.id) {
          p.run.status = 'running'
          p.run.waitingFor = null
        }
        return null
      })
      void executeRun(projectId)
    },

    async submitVerification(projectId, rawReport) {
      const parsed = reportSchema.safeParse(rawReport)
      if (!parsed.success) {
        throw new PipelineConflictError('验证结果的格式不合法')
      }
      const report = parsed.data as VerificationReport
      const resolver = pendingVerify.get(report.runId)
      if (resolver) {
        resolver(report)
        return
      }
      // 等待还没挂上，但运行或这一路确实在等验证：先存起来，流水线挂上等待时会取用
      const project = await store.get(projectId)
      const runWaiting = project?.run?.id === report.runId && project.run.waitingFor === 'verification'
      const laneWaiting = project?.race?.lanes.some((l) => l.id === report.runId && l.status === 'waiting') ?? false
      if (runWaiting || laneWaiting) {
        earlyReports.set(report.runId, report)
        return
      }
      throw new PipelineConflictError('当前没有在等待这一份验证结果')
    },

    async selectLane(projectId, laneId) {
      const project = await store.get(projectId)
      const race = project?.race
      if (!project || !race || race.status !== 'choosing') {
        throw new PipelineConflictError('赛马不在选择中')
      }
      const lane = race.lanes.find((l) => l.id === laneId)
      if (!lane || lane.status !== 'passed') {
        throw new PipelineConflictError('只能选择通过的一路')
      }
      await store.update(projectId, (p) => {
        if (p.race) p.race.selectedLaneId = laneId
        return null
      })
    },

    async confirmRace(projectId) {
      const project = await store.get(projectId)
      const race = project?.race
      if (!project || !race || race.status !== 'choosing' || !race.selectedLaneId) {
        throw new PipelineConflictError('还没有选择一路，不能确认')
      }
      if (race.stage === 'plans') {
        await confirmPlanRace(projectId, project, race)
        return
      }
      const lane = race.lanes.find((l) => l.id === race.selectedLaneId)
      if (!lane || lane.status !== 'passed' || !lane.artifactRef) {
        throw new PipelineConflictError('选中的一路没有通过的产物')
      }
      const specCard = [...project.cards].reverse().find((c) => c.id === race.specCardId)
      const title =
        specCard && specCard.kind === 'spec'
          ? specCard.title
          : specCard && specCard.kind === 'changeSpec'
            ? specCard.summary
            : lane.title
      const html = await store.readArtifact(lane.artifactRef)
      const versionId = randomUUID()
      const versionNumber = (project.versions.reduce((m, v) => Math.max(m, v.number), 0) ?? 0) + 1
      const sizeBytes = Buffer.byteLength(html ?? '', 'utf8')
      const results = laneResults.get(lane.id)
      const reportData: ReportData = lane.report ?? {
        changed: results?.plan?.steps.map((s) => s.title) ?? [],
        verified: [],
        unverified: [],
      }
      const otherLane = race.lanes.find((l) => l.id !== lane.id) ?? null
      await store.update(projectId, (p) => {
        // 对话流：规格卡片 → 选中这一路的过程 → 版本卡片与汇报 → 另一路的草稿卡片（§6.4）
        const main = p.cards.filter((c) => !c.laneId)
        const chosen = p.cards.filter((c) => c.laneId === lane.id)
        const otherDraftCards = p.cards.filter((c) => c.laneId !== undefined && c.laneId !== lane.id && c.kind === 'draft')
        const otherHidden = p.cards.filter((c) => c.laneId !== undefined && c.laneId !== lane.id && c.kind !== 'draft')
        for (const c of chosen) c.laneId = undefined
        p.cards = [...main, ...chosen, ...otherHidden]
        // 另一路没通过时已经有一份草稿：选定之后同样只能看和丢弃（BR-10）
        const otherDraft = otherLane?.draftId ? p.drafts.find((d) => d.id === otherLane.draftId) : undefined
        if (otherDraft && otherDraft.status === 'open') {
          otherDraft.reason = 'raceUnselected'
          otherDraft.continuable = false
        }
        for (const c of otherDraftCards) {
          if (c.kind === 'draft') {
            c.reason = 'raceUnselected'
            c.status = 'viewOnly'
          }
        }
        p.versions.push({
          id: versionId,
          number: versionNumber,
          title,
          createdAt: iso(),
          source: lane.source,
          artifactRef: `v:${versionId}`,
          sizeBytes,
          form: artifactForm(html ?? ''),
        })
        p.currentVersionId = versionId
        p.cards.push({
          id: randomUUID(),
          createdAt: iso(),
          runId: null,
          kind: 'version',
          source: lane.source,
          status: 'done',
          versionId,
          versionNumber,
          title,
        })
        p.cards.push({
          id: randomUUID(),
          createdAt: iso(),
          runId: null,
          kind: 'report',
          source: lane.source,
          status: 'done',
          changed: reportData.changed,
          verified: reportData.verified,
          unverified: reportData.unverified,
        })
        p.cards.push(...otherDraftCards)
        p.race = null
        return null
      })
      await store.copyArtifact(lane.artifactRef, `v:${versionId}`)
      // 未选中的那一路如果通过了，进草稿，只能看与丢弃（BR-10）
      const other = race.lanes.find((l) => l.id !== lane.id && l.status === 'passed')
      if (other && other.artifactRef) {
        await writeDraft(projectId, {
          reason: 'raceUnselected',
          failedItems: [],
          stoppedAtStep: 8,
          spec: specOf(project),
          plan: laneResults.get(other.id)?.plan ?? null,
          verificationPlan: other.verificationPlan,
          source: other.source,
          kind: 'first',
          title: other.title,
          messageText: '',
          artifactFrom: other.artifactRef,
          laneId: other.id,
        })
      }
      laneResults.delete(lane.id)
      if (other) laneResults.delete(other.id)
      await settle(projectId)
    },

    async dismissRace(projectId) {
      const project = await store.get(projectId)
      const race = project?.race
      if (!project || !race || race.status !== 'nonePassed') {
        throw new PipelineConflictError('只有两路都没通过时才能回到工作区')
      }
      await store.update(projectId, (p) => {
        p.race = null
        return null
      })
      for (const lane of race.lanes) laneResults.delete(lane.id)
      await settle(projectId)
    },

    async seedPresets() {
      await seedPresetsInto(store, config)
    },

    demoExamples(lang) {
      return examplesCache?.[lang] ?? []
    },
  }

  return pipeline
}
