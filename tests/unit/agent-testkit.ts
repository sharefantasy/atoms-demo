// 智能体层单元测试的公共件：内存版 Store、假网关、构造运行状态的小工具。
// 不匹配 *.test.ts，不会被 vitest 当作测试执行。

import { randomUUID } from 'node:crypto'
import type { Card, Language, Mode, Project, ProjectEvent, ProjectSummary, RunKind } from '../../shared/types/platform'
import type { Config } from '../../server/config'
import type { Store } from '../../server/platform/store'
import type { CallHooks, ChatMessage, CompletionResult, ModelGateway } from '../../server/agent/model/gateway'
import { ModelError } from '../../server/agent/model/errors'

/** 内存实现的 Store：与真实实现同样的"update 回调里原地改"语义。 */
export class MemStore implements Store {
  private projects = new Map<string, Project>()
  private blobs = new Map<string, string>()
  private listeners = new Map<string, Set<(event: ProjectEvent) => void>>()

  async init(): Promise<void> {}

  async list(): Promise<ProjectSummary[]> {
    return [...this.projects.values()].map((p) => {
      const current = p.versions.find((v) => v.id === p.currentVersionId)
      return {
        id: p.id,
        name: p.name,
        mode: p.mode,
        preset: p.preset,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        currentVersionNumber: current?.number ?? null,
        versionCount: p.versions.length,
        demo: p.versions.some((v) => v.source === 'demo'),
      }
    })
  }

  async create(input: { name: string; mode: Mode; language: Language; preset: boolean }): Promise<Project> {
    const project: Project = {
      id: randomUUID(),
      name: input.name,
      mode: input.mode,
      preset: input.preset,
      language: input.language,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentVersionId: null,
      versions: [],
      drafts: [],
      queue: [],
      run: null,
      race: null,
      cards: [],
    }
    this.projects.set(project.id, project)
    return project
  }

  async get(id: string): Promise<Project | null> {
    return this.projects.get(id) ?? null
  }

  async update<T>(id: string, fn: (p: Project) => T): Promise<{ project: Project; result: T }> {
    const project = this.projects.get(id)
    if (!project) throw new Error('project not found')
    const result = fn(project)
    project.updatedAt = new Date().toISOString()
    this.emit(id, { type: 'project', project })
    return { project, result }
  }

  async readArtifact(ref: string): Promise<string | null> {
    return this.blobs.get(ref) ?? null
  }

  async writeArtifact(ref: string, html: string): Promise<void> {
    this.blobs.set(ref, html)
  }

  async copyArtifact(fromRef: string, toRef: string): Promise<void> {
    const html = this.blobs.get(fromRef)
    if (html === undefined) throw new Error(`artifact not found: ${fromRef}`)
    this.blobs.set(toRef, html)
  }

  async deleteArtifact(ref: string): Promise<void> {
    this.blobs.delete(ref)
  }

  async getAppData(_id: string, _key: string): Promise<string | null> {
    return null
  }

  async listAppData(_id: string, _prefix: string): Promise<Record<string, string>> {
    return {}
  }

  async setAppData(_id: string, _key: string, _value: string): Promise<void> {
    return
  }

  async deleteAppData(_id: string, _target: { key: string } | { prefix: string }): Promise<void> {
    return
  }

  subscribe(id: string, listener: (event: ProjectEvent) => void): () => void {
    let set = this.listeners.get(id)
    if (!set) {
      set = new Set()
      this.listeners.set(id, set)
    }
    set.add(listener)
    return () => set.delete(listener)
  }

  async bytesUsed(): Promise<number> {
    return 0
  }

  emit(id: string, event: ProjectEvent): void {
    const set = this.listeners.get(id)
    if (!set) return
    for (const listener of set) listener(event)
  }
}

export function testConfig(overrides: Partial<Config['limits']> = {}, model: Partial<Config['model']> = {}): Config {
  const limits = {
    callTimeoutSeconds: 2,
    runSeconds: 30,
    queueWaitSeconds: 2,
    platformConcurrency: 2,
    minIntervalMs: 0,
    retries: 2,
    callsFirst: 5,
    callsEdit: 3,
    callsPlan: 6,
    callsContinue: 4,
    autoRecoverRounds: 2,
    // 恢复轮点将默认关掉：既有测试的额度账都按"没有路由调用"校准；要测路由的用例显式传 teamSummons
    teamSummons: 0,
    messageChars: 2000,
    queueLength: 5,
    draftsKept: 10,
    generationsPerHour: 60,
    artifactBytes: 204800,
    storageBytes: 1024 * 1024 * 1024,
    verifyStepWaitMs: 3000,
    probeCacheSeconds: 60,
    probeTimeoutSeconds: 1,
  }
  for (const [k, v] of Object.entries(overrides)) {
    ;(limits as Record<string, number>)[k] = v as number
  }
  return {
    dataDir: './.tmp-test',
    model: {
      name: 'test-model',
      baseUrl: 'https://model.example/api',
      apiKey: 'test-key',
      thinking: 'disabled',
      reasoningEffort: 'low',
      jsonMode: true,
      maxOutputTokens: 1000,
      backup: null,
      ...model,
    },
    limits,
    demoCardDelayMs: [0, 0],
    presetsEnabled: false,
    teamDeliberation: false,
    deliberationLiveThought: false,
    // 单测里不启服务端验证沙箱：验证结果由测试自己交回（ADR-0032 的两条路径各有专门用例）
    verify: { runner: 'off', browserPath: '', runTimeoutMs: 60000, pageTimeoutMs: 15000 },
  }
}

/** 让一次调用挂起，直到运行信号中止（模拟一次不会返回的模型调用）。 */
export interface GatewayScript {
  content?: string
  error?: ModelError
  hang?: boolean
  finishReason?: 'stop' | 'length' | null
}

export function fakeGateway(script: (string | GatewayScript)[]): ModelGateway & { calls: ChatMessage[][]; fetchCount: number } {
  const calls: ChatMessage[][] = []
  let i = 0
  const gateway = {
    calls,
    fetchCount: 0,
    status: () => ({ status: 'ready', reason: null, checkedAt: null }),
    probe: async () => ({ status: 'ready', reason: null, checkedAt: null }),
    complete: async (messages: ChatMessage[], opts: { signal: AbortSignal; hooks: CallHooks }): Promise<CompletionResult> => {
      calls.push(messages)
      const entry = script[Math.min(i, script.length - 1)]
      i += 1
      if (typeof entry !== 'string' && entry?.hang) {
        return new Promise<CompletionResult>((_, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      if (typeof entry !== 'string' && entry?.error) throw entry.error
      const content = typeof entry === 'string' ? entry : (entry?.content ?? '')
      const finishReason = typeof entry === 'string' ? 'stop' : (entry?.finishReason ?? 'stop')
      return { content, finishReason: finishReason as CompletionResult['finishReason'], channel: 'primary' }
    },
  }
  return gateway
}

/** 按提示词的特征串识别这是哪一步的调用；赛马两路并发时顺序不定，必须按内容取预置回复。
 *  route 与 perspective 排在最前：它们的用户消息里带着"未通过的项"，先查才不会被认成修复。 */
const PROMPT_MARKERS = {
  route: '由谁接手',
  perspective: '一条最重要的意见',
  repair: '未通过的项',
  patch: '变更说明',
  editDecide: '修改还是提问',
  spec: '写成规格与完成标准',
  plan: '实现计划',
  code: '写出完整产物',
} as const

export type PromptKind = keyof typeof PROMPT_MARKERS
export type Reply = string | GatewayScript | ((nth: number) => string | GatewayScript)

/** 按调用种类取回复的假网关；nth 是同一种调用的第几次（从 0 起）。 */
export function fakeGatewayByPrompt(responses: Partial<Record<PromptKind, Reply>>): ModelGateway & {
  calls: ChatMessage[][]
  callsOf: Record<PromptKind, number>
} {
  const calls: ChatMessage[][] = []
  const callsOf: Record<PromptKind, number> = { route: 0, perspective: 0, repair: 0, patch: 0, editDecide: 0, spec: 0, plan: 0, code: 0 }
  function kindOf(messages: ChatMessage[]): PromptKind {
    const all = messages.map((m) => m.content).join('\n')
    for (const [kind, marker] of Object.entries(PROMPT_MARKERS) as [PromptKind, string][]) {
      if (all.includes(marker)) return kind
    }
    return 'code'
  }
  return {
    calls,
    callsOf,
    status: () => ({ status: 'ready', reason: null, checkedAt: null }),
    probe: async () => ({ status: 'ready', reason: null, checkedAt: null }),
    complete: async (messages: ChatMessage[], opts: { signal: AbortSignal; hooks: CallHooks }): Promise<CompletionResult> => {
      calls.push(messages)
      const kind = kindOf(messages)
      const nth = callsOf[kind]
      callsOf[kind] = nth + 1
      const reply = responses[kind]
      const entry: string | GatewayScript | undefined =
        typeof reply === 'function' ? reply(nth) : reply
      // 没写剧本的轮次路由按"不请角色"应答：不写 route 的既有测试保持原语义、也不多耗额度
      if (kind === 'route' && entry === undefined) {
        return { content: '{"role":"none","why":""}', finishReason: 'stop', channel: 'primary' }
      }
      if (typeof entry !== 'string' && entry?.hang) {
        return new Promise<CompletionResult>((_, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      if (typeof entry !== 'string' && entry?.error) throw entry.error
      const content = typeof entry === 'string' ? entry : (entry?.content ?? '')
      const finishReason = typeof entry === 'string' ? 'stop' : (entry?.finishReason ?? 'stop')
      return { content, finishReason: finishReason as CompletionResult['finishReason'], channel: 'primary' }
    },
  }
}

export interface StartedRun {
  projectId: string
  runId: string
  messageCardId: string
}

/** 平台层的职责：建项目、放用户卡片、建 RunState，然后调用 pipeline.start。 */
export async function startRun(
  store: Store,
  opts: {
    text: string
    mode: Mode
    kind: RunKind
    deadlineInMs?: number
    fromDraftId?: string | null
    language?: Language
  },
): Promise<StartedRun> {
  const project = await store.create({
    name: opts.text.slice(0, 20),
    mode: opts.mode,
    language: opts.language ?? 'zh',
    preset: false,
  })
  return addRun(store, project.id, opts)
}

/** 在已有项目上开一次运行（跟进消息、从草稿继续）。 */
export async function addRun(
  store: Store,
  projectId: string,
  opts: {
    text: string
    mode: Mode
    kind: RunKind
    deadlineInMs?: number
    fromDraftId?: string | null
    /** 从哪一步开始；默认第 1 步（从草稿继续时平台层会按草稿停下的位置给） */
    step?: number
  },
): Promise<StartedRun> {
  const runId = randomUUID()
  const messageCardId = randomUUID()
  await store.update(projectId, (p) => {
    const card: Card = {
      id: messageCardId,
      createdAt: new Date().toISOString(),
      runId: null,
      kind: 'user',
      text: opts.text,
      mode: opts.mode,
      state: 'accepted',
    }
    p.cards.push(card)
    p.run = {
      id: runId,
      kind: opts.kind,
      mode: opts.mode,
      source: 'model',
      status: 'running',
      step: opts.step ?? 1,
      activity: '',
      waitingFor: null,
      startedAt: new Date().toISOString(),
      deadline: new Date(Date.now() + (opts.deadlineInMs ?? 10_000)).toISOString(),
      messageCardId,
      fromDraftId: opts.fromDraftId ?? null,
      retry: null,
      modelWait: null,
      queuePosition: null,
      artifactRef: null,
      verificationPlan: null,
    }
    return null
  })
  return { projectId, runId, messageCardId }
}

/** onSettled 的测试替身：记录结算并让测试等到下一次结算（错过也不会挂起）。 */
export function settleTracker(): {
  onSettled: (projectId: string) => Promise<void>
  settled: string[]
  waitNext: () => Promise<void>
  count: number
} {
  const settled: string[] = []
  const waiters: (() => void)[] = []
  return {
    settled,
    get count() {
      return settled.length
    },
    onSettled: async (projectId: string) => {
      settled.push(projectId)
      const ws = [...waiters]
      waiters.length = 0
      for (const w of ws) w()
    },
    waitNext: () => {
      const before = settled.length
      return new Promise<void>((resolve) => {
        const tryResolve = () => {
          if (settled.length > before) resolve()
        }
        tryResolve()
        if (settled.length <= before) waiters.push(tryResolve)
      })
    },
  }
}

export async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** 测试用的行为层验证结果（全部通过）。 */
export function passingResults(criteria: { criterion: string; kind: 'interaction' | 'persistence' }[]) {
  return criteria.map((c) => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' }))
}

/** 旧的单文件 HTML 生成物（ADR-0031 收敛后 code 回复不再接受这种形态，仅为兼容仍在引用它的测试保留）。 */
export const GOOD_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body data-test="app"><div data-test="out">v</div><script>const x = 1</script></body></html>'

/** 一份能通过全部构建层检查的 React 文件清单（ADR-0031 收敛后 code 回复的唯一合法形态）；
 * App.jsx 保留旧 GOOD_HTML 的两个可断言点：data-test='app' 根元素与 data-test='out' 的 'v'。 */
export const GOOD_FILES_JSON = JSON.stringify({
  files: [
    { path: 'index.html', content: '<!doctype html>\n<html>\n<head><meta charset="utf-8"><title>t</title></head>\n<body><div id="root"></div></body>\n</html>' },
    { path: 'src/main.jsx', content: "import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')).render(<App />);" },
    { path: 'src/App.jsx', content: "import React from 'react';\nexport default function App(){ return <div data-test='app'><span data-test='out'>v</span></div> }" },
  ],
})

export const SPEC_JSON = JSON.stringify({
  spec: {
    title: '待办清单',
    goal: '做一个待办清单',
    points: ['添加', '勾选'],
    criteria: ['c1', 'c2'],
    outOfScope: ['o1'],
  },
  verification: {
    checks: [
      { criterion: 'c1', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] },
      { criterion: 'c2', kind: 'persistence', steps: [{ type: 'click', selector: '[data-test=app]' }], after: [{ type: 'expect', selector: '[data-test=out]', text: 'v' }] },
    ],
  },
})

export const SPEC_WITH_QUESTION_JSON = JSON.stringify({
  spec: {
    title: '待办清单',
    goal: '做一个待办清单',
    points: ['添加'],
    criteria: ['c1'],
    outOfScope: [],
  },
  verification: {
    checks: [{ criterion: 'c1', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] }],
  },
  question: { question: 'q?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
})

export const PLAN_JSON = JSON.stringify({
  plan: {
    summary: '计划摘要',
    steps: [{ title: '第一步', detail: '写页面' }],
    decisions: [{ title: '决定', reason: '理由' }],
    verification: [{ criterion: 'c1', how: '在沙箱里点一下' }],
  },
})

export const EDIT_QUESTION_JSON = JSON.stringify({ kind: 'question', text: '这是回答。' })

export const EDIT_CHANGE_JSON = JSON.stringify({
  kind: 'change',
  summary: '加筛选',
  changes: ['加一个筛选框'],
  criteria: ['c3'],
  verification: {
    checks: [{ criterion: 'c3', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=filter]' }] }],
  },
})

export const PATCH_JSON = JSON.stringify({
  patch: [{ path: 'src/App.jsx', find: "return <div data-test='app'>", replace: "return <div data-test='app'><div data-test='filter'>筛选</div>" }],
})
