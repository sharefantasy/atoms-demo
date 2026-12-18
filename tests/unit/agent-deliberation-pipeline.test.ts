// 流水线里的团队研讨（ADR-0023）：开关关着时流程不变；开着时简报 → 角色 → 汇总，一次发言一张卡片；
// 简报与角色的失败不致命；停止立即生效；Key 类错误照旧切演示；演示模式走同一条路。
import { describe, expect, it } from 'vitest'
import type { AgentCard, Draft, VerificationPlan } from '../../shared/types/platform'
import type { CallHooks, ChatMessage, ModelGateway } from '../../server/agent/model/gateway'
import { ModelError } from '../../server/agent/model/errors'
import { createPipeline } from '../../server/agent/pipeline'
import {
  GOOD_FILES_JSON,
  MemStore,
  PLAN_JSON,
  SPEC_JSON,
  SPEC_WITH_QUESTION_JSON,
  addRun,
  passingResults,
  settleTracker,
  startRun,
  testConfig,
  waitFor,
} from './agent-testkit'

// 按提示词的特征串认出这是哪一次调用。角色的文件里也有"写成规格与完成标准"，所以角色要排在规格前面。
const MARKERS = [
  ['brief', '只对话，不写代码'],
  ['product', '产品经理 Bob'],
  ['design', '设计师 Carol'],
  ['engineerView', '工程师 Dave。主助手正在'],
  ['verifier', '验证工程师 Eve'],
  ['spec', '写成规格与完成标准'],
  ['plan', '实现计划'],
] as const
type Kind = (typeof MARKERS)[number][0] | 'code'

interface Reply {
  content?: string
  error?: ModelError
  hang?: boolean
  wait?: Promise<void>
  /** 替通道在调用一开始报钩子：排队位置、重试、等待。 */
  fire?: (hooks: CallHooks) => void
}

function gatewayByKind(responses: Partial<Record<Kind, string | Reply>>, demo = false) {
  const calls: { kind: Kind; messages: ChatMessage[] }[] = []
  // 同一时刻在途的调用数与峰值：两位同时请、不超过通道的并发上限，要有测试守着
  const live = { active: 0, peak: 0 }
  const state = { status: (demo ? 'demo' : 'ready') as 'demo' | 'ready', reason: null, checkedAt: null }
  const gateway = {
    calls,
    live,
    status: () => state,
    probe: async () => state,
    complete: async (messages: ChatMessage[], opts: { signal: AbortSignal; hooks: CallHooks }) => {
      live.active += 1
      live.peak = Math.max(live.peak, live.active)
      try {
        const all = messages.map((m) => m.content).join('\n')
        const kind = (MARKERS.find(([, marker]) => all.includes(marker))?.[0] ?? 'code') as Kind
        calls.push({ kind, messages })
        const entry = responses[kind]
        // 一开始就是演示模式 = 没有配置 Key：真实通道这时抛 config 类错误，平台随即切到演示数据。这里与它保持一致。
        if (!entry && demo) throw new ModelError('config', '没有配置模型 Key')
        if (entry && typeof entry !== 'string') {
          entry.fire?.(opts.hooks)
          if (entry.wait) await entry.wait
          if (entry.hang) {
            return await new Promise<never>((_, reject) =>
              opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
            )
          }
          if (entry.error) throw entry.error
        }
        return { content: typeof entry === 'string' ? entry : (entry?.content ?? ''), finishReason: 'stop' as const, channel: 'primary' as const }
      } finally {
        live.active -= 1
      }
    },
  }
  return gateway as unknown as ModelGateway & { calls: { kind: Kind; messages: ChatMessage[] }[]; live: typeof live }
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => clearTimeout(t), { once: true })
  })

const specBody = JSON.parse(SPEC_JSON) as { spec: object; verification: object }
const BRIEF = JSON.stringify({ brief: '我请两位一起看：产品定范围，验证看怎样证明。', roles: ['product', 'verifier'] })
// 四位都请：两位同时说，另两位先排队
const BRIEF4 = JSON.stringify({ brief: '四位一起看', roles: ['product', 'design', 'engineer', 'verifier'] })
const say = (role: string) => JSON.stringify({ point: `${role} 的一条意见`, note: `${role} 的考虑` })
const SAID4 = { product: say('product'), design: say('design'), engineerView: say('engineer'), verifier: say('verifier') }
const withAssembly = JSON.stringify({
  assembly: { summary: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] },
  ...specBody,
})

type Pipeline = ReturnType<typeof createPipeline>

async function setup(responses: Partial<Record<Kind, string | Reply>>, opts: { on?: boolean; demo?: boolean; callsFirst?: number; thought?: boolean } = {}) {
  const store = new MemStore()
  const tracker = settleTracker()
  const gw = gatewayByKind(responses, opts.demo)
  // 开关开着时用新的默认上限 10（研讨最多多出五次调用）；开关关着时是原来的 5
  const config = testConfig({ callsFirst: opts.callsFirst ?? (opts.on === false ? 5 : 10) })
  const pipeline: Pipeline = createPipeline({
    store,
    config: { ...config, teamDeliberation: opts.on ?? true, deliberationLiveThought: opts.thought ?? true },
    gateway: gw,
    onSettled: tracker.onSettled,
    sleep: abortableSleep,
  })
  return { store, pipeline, gw, tracker }
}

const agentsOf = async (store: MemStore, projectId: string): Promise<AgentCard[]> =>
  (await store.get(projectId))!.cards.filter((c): c is AgentCard => c.kind === 'agent')

const shape = (cards: AgentCard[]) => cards.map((c) => `${c.part}:${c.role}:${c.status}`)

const waitingFor = (store: MemStore, projectId: string, what: string) =>
  waitFor(async () => (await store.get(projectId))?.run?.waitingFor === what, 15_000)

/** 这些测试只关心行为层验证之前的部分：到了"等浏览器"就交回一份全部通过的结果，让这一次运行正常走完。 */
async function finishAtVerification(store: MemStore, pipeline: Pipeline, tracker: { waitNext(): Promise<void> }, projectId: string, done: Promise<void>): Promise<void> {
  await waitingFor(store, projectId, 'verification')
  const run = (await store.get(projectId))!.run!
  const settled = tracker.waitNext()
  await pipeline.submitVerification(projectId, { runId: run.id, rendered: true, errors: [], results: passingResults(run.verificationPlan?.checks ?? []) })
  await settled
  await done.catch(() => undefined)
}

const mainReplies = { spec: withAssembly, plan: PLAN_JSON, code: GOOD_FILES_JSON }

describe('流水线：开关关着', () => {
  it('没有简报、角色与汇总的调用，也没有研讨的卡片；规格的消息与原来相同；写规格时运行状态是"正在写规格"', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { store, pipeline, gw, tracker } = await setup({ spec: { wait: gate, content: SPEC_JSON }, plan: PLAN_JSON, code: GOOD_FILES_JSON }, { on: false })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 1)
    expect((await store.get(projectId))?.run?.activity).toBe('正在写规格（第 2/8 步）')
    release()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.calls.map((c) => c.kind)).toEqual(['spec', 'plan', 'code'])
    expect(await agentsOf(store, projectId)).toEqual([])
    expect(gw.calls[0]!.messages[1]!.content).toBe('用户的需求：做一个待办清单')
    expect(gw.calls[0]!.messages[0]!.content).not.toContain('assembly')
  })
})

describe('流水线：开关开着', () => {
  it('顺序是简报 → 名单上的每一位 → 汇总并写规格；一次发言一张卡片；运行状态先写"团队正在商量规格"，再写"正在写规格"', async () => {
    let release!: () => void
    let releaseSpec!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const specGate = new Promise<void>((resolve) => (releaseSpec = resolve))
    const { store, pipeline, gw, tracker } = await setup({
      brief: { wait: gate, content: BRIEF },
      product: say('product'),
      verifier: say('verifier'),
      ...mainReplies,
      spec: { wait: specGate, content: withAssembly },
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 1)
    // 简报还没回来：卡片进行中，运行状态是第 2 步
    const early = await store.get(projectId)
    const runId = early?.run?.id
    expect(early?.run?.step).toBe(2)
    expect(early?.run?.activity).toBe('团队正在商量规格（第 2/8 步）')
    expect(shape(await agentsOf(store, projectId))).toEqual(['brief:main:running'])
    release()
    await waitFor(() => gw.calls.length === 4)
    // 角色都说完了，主助手开始写规格：运行状态从"团队正在商量"换成"正在写规格"，汇总卡进行中
    expect((await store.get(projectId))?.run?.activity).toBe('正在写规格（第 2/8 步）')
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:verifier:done',
      'assembly:main:running',
    ])
    releaseSpec()
    await waitingFor(store, projectId, 'verification')
    // 内存仓库交回的是同一个对象：运行结束之后 run 会被清空，所以先记下要断言的值
    const atWait = await store.get(projectId)
    const kindsAtWait = atWait?.cards.map((c) => c.kind) ?? []
    const plannedChecks = atWait?.run?.verificationPlan?.checks?.length ?? 0
    await finishAtVerification(store, pipeline, tracker, projectId, done)

    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'verifier', 'spec', 'plan', 'code'])
    const cards = await agentsOf(store, projectId)
    expect(shape(cards)).toEqual(['brief:main:done', 'perspective:product:done', 'perspective:verifier:done', 'assembly:main:done'])
    expect(cards.map((c) => c.runId)).toEqual([runId, runId, runId, runId])
    // 研讨属于主过程：卡片上没有"属于哪一路"的标记
    expect(cards.every((c) => c.laneId === undefined)).toBe(true)
    expect(cards[0]).toMatchObject({ source: 'model', text: '我请两位一起看：产品定范围，验证看怎样证明。', invited: ['product', 'verifier'] })
    expect(cards[1]).toMatchObject({ text: 'product 的一条意见', note: 'product 的考虑' })
    expect(cards[2]).toMatchObject({ text: 'verifier 的一条意见', note: 'verifier 的考虑' })
    expect(cards[3]).toMatchObject({ text: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] })
    // 角色看到的是需求原话与简报；规格那一次调用看到了简报与两条意见，并带上了汇总的约定
    expect(gw.calls[1]!.messages[1]!.content).toBe('用户的需求：做一个待办清单\n主助手的简报：我请两位一起看：产品定范围，验证看怎样证明。')
    const specMessages = gw.calls[3]!.messages
    expect(specMessages[1]!.content).toContain('主助手的简报：我请两位一起看')
    expect(specMessages[1]!.content).toContain('- product：product 的一条意见（考虑：product 的考虑）')
    expect(specMessages[1]!.content).toContain('- verifier：verifier 的一条意见')
    expect(specMessages[0]!.content).toContain('"dispositions"')
    // 规格卡片照常出现，在汇总卡之后；这一次运行最后进了版本库
    expect(kindsAtWait.indexOf('spec')).toBeGreaterThan(kindsAtWait.lastIndexOf('agent'))
    expect(plannedChecks).toBe(2)
    expect((await store.get(projectId))?.versions).toHaveLength(1)
  })

  it('两位同时请：名单上的卡片一次出齐，前两位进行中、其余排队；一位说完排队的顶上；同时在途的调用不超过两位', async () => {
    let releaseProduct!: () => void
    let releaseDesign!: () => void
    let releaseEngineer!: () => void
    const productGate = new Promise<void>((resolve) => (releaseProduct = resolve))
    const designGate = new Promise<void>((resolve) => (releaseDesign = resolve))
    const engineerGate = new Promise<void>((resolve) => (releaseEngineer = resolve))
    const { store, pipeline, gw, tracker } = await setup({
      brief: BRIEF4,
      ...SAID4,
      product: { wait: productGate, content: say('product') },
      design: { wait: designGate, content: say('design') },
      engineerView: { wait: engineerGate, content: say('engineer') },
      ...mainReplies,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 3)
    // 产品与设计在说，工程与验证排着：位置是这一次研讨里的次序
    const early = await agentsOf(store, projectId)
    expect(shape(early)).toEqual([
      'brief:main:done',
      'perspective:product:running',
      'perspective:design:running',
      'perspective:engineer:queued',
      'perspective:verifier:queued',
    ])
    expect(early.slice(1).map((c) => c.queuePosition)).toEqual([null, null, 1, 2])
    // 设计先说完：工程顶上，验证往前挪一位
    releaseDesign()
    await waitFor(() => gw.calls.length === 4)
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:running',
      'perspective:design:done',
      'perspective:engineer:running',
      'perspective:verifier:queued',
    ])
    expect((await agentsOf(store, projectId))[4]!.queuePosition).toBe(1)
    releaseEngineer()
    releaseProduct()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.live.peak).toBe(2)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'design', 'engineerView', 'verifier', 'spec', 'plan', 'code'])
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
  })

  it('谁先说完不影响：意见按名单顺序交给规格，卡片也按名单顺序排', async () => {
    let releaseProduct!: () => void
    const productGate = new Promise<void>((resolve) => (releaseProduct = resolve))
    const { store, pipeline, gw, tracker } = await setup({ brief: BRIEF4, ...SAID4, product: { wait: productGate, content: say('product') }, ...mainReplies })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    // 产品还在说，另外三位已经说完了
    await waitFor(() => gw.calls.length === 5)
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:running',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
    ])
    releaseProduct()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    const given = gw.calls.find((c) => c.kind === 'spec')!.messages[1]!.content
    const at = ['product', 'design', 'engineer', 'verifier'].map((role) => given.indexOf(`- ${role}：${role} 的一条意见`))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('排队与重试写在各自的卡片上，运行状态上照旧；调用结束就清掉', async () => {
    let releaseProduct!: () => void
    let releaseDesign!: () => void
    const productGate = new Promise<void>((resolve) => (releaseProduct = resolve))
    const designGate = new Promise<void>((resolve) => (releaseDesign = resolve))
    const nextAt = new Date(Date.now() + 60_000).toISOString()
    let designHooks!: CallHooks
    const { store, pipeline, gw, tracker } = await setup({
      brief: BRIEF4,
      ...SAID4,
      product: { wait: productGate, content: say('product') },
      design: {
        fire: (hooks) => {
          designHooks = hooks
          hooks.onQueue(1)
          hooks.onRetry(1, nextAt)
        },
        wait: designGate,
        content: say('design'),
      },
      ...mainReplies,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 3)
    let cards = await agentsOf(store, projectId)
    expect(cards[1]).toMatchObject({ status: 'running', queuePosition: null })
    expect(cards[1]!.retry).toBeUndefined()
    expect(cards[2]).toMatchObject({ status: 'running', queuePosition: 1, retry: { attempt: 1, max: 2, nextAt } })
    // 顶栏的显示不变：运行状态上也有这一份
    expect((await store.get(projectId))?.run).toMatchObject({ queuePosition: 1, retry: { attempt: 1, max: 2, nextAt } })
    // 轮到它了、退避也等完了：卡片上的排队与重试跟着清掉，仍然是进行中
    designHooks.onQueue(null)
    designHooks.onWait(null)
    await waitFor(async () => (await agentsOf(store, projectId))[2]!.retry === null)
    cards = await agentsOf(store, projectId)
    expect(cards[2]).toMatchObject({ status: 'running', queuePosition: null, retry: null })
    releaseProduct()
    releaseDesign()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    cards = await agentsOf(store, projectId)
    expect(cards.every((c) => c.status === 'done' && c.queuePosition === null && !c.retry)).toBe(true)
  })

  it('两位在说、两位排队时点停止：四张都变成已停止，已完成的内容进草稿区，停在第 2 步', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: BRIEF4, product: { hang: true }, design: { hang: true }, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 3)
    await pipeline.stop(projectId)
    await settled
    await done.catch(() => undefined)
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:stopped',
      'perspective:design:stopped',
      'perspective:engineer:stopped',
      'perspective:verifier:stopped',
    ])
    const p = await store.get(projectId)
    expect(p?.run).toBeNull()
    expect(p?.drafts[0]).toMatchObject({ reason: 'stopped', stoppedAtStep: 2 })
    expect(p?.versions).toHaveLength(0)
  })

  it('额度只够再请一位：第二位就不请了——两位同时过检查，后一位看到的是前一位已经计过的数', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: BRIEF4, ...SAID4, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, { callsFirst: 4 })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await settled
    await done.catch(() => undefined)
    // 上限 4：简报一次、产品一次之后只剩两次，正好是给汇总留的；设计、工程、验证都不请。之后规格与计划用掉最后两次，写代码时额度用尽
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'spec', 'plan'])
    const cards = await agentsOf(store, projectId)
    expect(shape(cards)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:failed',
      'perspective:engineer:failed',
      'perspective:verifier:failed',
      'assembly:main:done',
    ])
    expect(cards.slice(2, 5).every((c) => c.text.includes('这一位没有请到'))).toBe(true)
    expect((await store.get(projectId))?.drafts[0]?.reason).toBe('runLimit')
  })

  it('Key 类的错误：在途的那一位收尾之后才交给主流程，没轮到的卡片跟着失败；平台照旧切到演示模式重跑', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { store, pipeline, gw, tracker } = await setup({
      brief: BRIEF4,
      product: { error: new ModelError('key-invalid', '模型接口返回 401') },
      design: { wait: gate, content: say('design') },
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_FILES_JSON,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    // 产品那一位已经失败；设计还在说，工程与验证还在排队：主流程还没切演示，没有切换说明
    await waitFor(() => gw.calls.length === 3)
    expect(shape(await agentsOf(store, projectId))).toEqual([
      'brief:main:done',
      'perspective:product:failed',
      'perspective:design:running',
      'perspective:engineer:queued',
      'perspective:verifier:queued',
    ])
    expect((await store.get(projectId))?.cards.some((c) => c.kind === 'notice')).toBe(false)
    release()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'design'])
    const cards = await agentsOf(store, projectId)
    expect(shape(cards.slice(0, 5))).toEqual([
      'brief:main:done',
      'perspective:product:failed',
      'perspective:design:done',
      'perspective:engineer:failed',
      'perspective:verifier:failed',
    ])
    expect(cards[3]!.text).toContain('模型通道这次没有回应')
    expect(shape(cards.slice(5))).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect((await store.get(projectId))?.versions).toHaveLength(1)
  })

  it('实时思路写在这张卡片上（汇总卡就是规格那一次调用，也一样），调用结束就清掉；开关关着时钩子里没有它', async () => {
    let release!: () => void
    let releaseSpec!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const specGate = new Promise<void>((resolve) => (releaseSpec = resolve))
    let productHooks!: CallHooks
    let specHooks!: CallHooks
    const { store, pipeline, gw, tracker } = await setup({
      brief: BRIEF,
      product: { fire: (hooks) => (productHooks = hooks), wait: gate, content: say('product') },
      verifier: say('verifier'),
      ...mainReplies,
      spec: { fire: (hooks) => (specHooks = hooks), wait: specGate, content: withAssembly },
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 3)
    // 通道每 500 毫秒最多报一次；哪一位在思考，思路就在哪一位的卡片上
    productHooks.onThought?.({ phase: 'reasoning', tail: '让我想想范围', chars: 0 })
    await waitFor(async () => (await agentsOf(store, projectId))[1]!.thought?.tail === '让我想想范围')
    const cards = await agentsOf(store, projectId)
    expect(cards[1]!.thought).toEqual({ phase: 'reasoning', tail: '让我想想范围', chars: 0 })
    expect(cards[2]).toMatchObject({ status: 'done', thought: null })
    productHooks.onThought?.({ phase: 'writing', tail: '让我想想范围', chars: 12 })
    await waitFor(async () => (await agentsOf(store, projectId))[1]!.thought?.chars === 12)
    release()
    await waitFor(() => gw.calls.length === 4)
    specHooks.onThought?.({ phase: 'writing', tail: '', chars: 30 })
    await waitFor(async () => (await agentsOf(store, projectId))[3]!.thought?.chars === 30)
    releaseSpec()
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect((await agentsOf(store, projectId)).every((c) => !c.thought)).toBe(true)

    // 开关关着：不采集，钩子不会被调用
    let quiet: CallHooks | undefined
    const off = await setup({
      brief: BRIEF,
      product: { fire: (hooks) => (quiet = hooks), content: say('product') },
      verifier: say('verifier'),
      ...mainReplies,
    }, { thought: false })
    const second = await startRun(off.store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const finished = off.pipeline.start(second.projectId)
    await finishAtVerification(off.store, off.pipeline, off.tracker, second.projectId, finished)
    expect(quiet?.onThought).toBeUndefined()
    expect((await agentsOf(off.store, second.projectId)).every((c) => !c.thought)).toBe(true)
  })

  it('一位都没请：只有简报卡与汇总卡，没有角色卡；规格照常', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: JSON.stringify({ brief: '这句话很清楚，不用请人。', roles: [] }), ...mainReplies })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
    expect(shape(await agentsOf(store, projectId))).toEqual(['brief:main:done', 'assembly:main:done'])
    expect(gw.calls[1]!.messages[1]!.content).toContain('主助手的简报：这句话很清楚，不用请人。')
    expect(gw.calls[1]!.messages[0]!.content).toContain('没有收到任何意见时')
  })

  it('简报的回复不合法：简报卡失败并写明下一步，不请任何人，规格照常产出', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: '这不是 JSON', spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
    const cards = await agentsOf(store, projectId)
    expect(shape(cards)).toEqual(['brief:main:failed', 'assembly:main:done'])
    expect(cards[0]!.text).toContain('规格会照常写出')
    expect(cards[0]!.text).not.toContain('JSON')
    // 简报失败时什么都不带给规格：消息与没有研讨时相同
    expect(gw.calls[1]!.messages[1]!.content).toBe('用户的需求：做一个待办清单')
    expect((await store.get(projectId))?.versions).toHaveLength(1)
  })

  it('某一位角色失败：那一张卡失败，其余角色照常，规格只带上拿到的那条意见', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: BRIEF, product: say('product'), verifier: '乱写', ...mainReplies })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(shape(await agentsOf(store, projectId))).toEqual(['brief:main:done', 'perspective:product:done', 'perspective:verifier:failed', 'assembly:main:done'])
    expect(gw.calls[3]!.messages[1]!.content).toContain('- product：product 的一条意见')
    expect(gw.calls[3]!.messages[1]!.content).not.toContain('verifier：')
    expect((await store.get(projectId))?.versions).toHaveLength(1)
  })

  it('额度：角色的调用只用富余的部分，给汇总留两次；请不到的那一位写明原因', async () => {
    const { store, pipeline, gw, tracker } = await setup(
      {
        brief: JSON.stringify({ brief: '四位一起看', roles: ['product', 'design', 'engineer', 'verifier'] }),
        product: say('product'),
        design: say('design'),
        engineerView: say('engineer'),
        verifier: say('verifier'),
        spec: SPEC_JSON,
        plan: PLAN_JSON,
        code: GOOD_FILES_JSON,
      },
      { callsFirst: 5 },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await settled
    await done.catch(() => undefined)
    // 上限 5（原来的默认值）：简报一次之后只剩四次，请两位之后剩余刚好够"汇总一次加重试一次"，后两位不请；
    // 之后规格、计划用掉最后两次，写代码时额度真的用尽——所以上限要跟着上调
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'design', 'spec', 'plan'])
    const cards = await agentsOf(store, projectId)
    expect(shape(cards)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:failed',
      'perspective:verifier:failed',
      'assembly:main:done',
    ])
    expect(cards[3]!.text).toContain('这一位没有请到')
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('runLimit')
    expect(p?.drafts[0]?.spec?.title).toBe('待办清单')
  })

  it('使用者点停止：进行中的卡片变成已停止，已完成的内容进草稿区，停在第 2 步', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: { hang: true }, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 1)
    await pipeline.stop(projectId)
    await settled
    await done.catch(() => undefined)
    expect(shape(await agentsOf(store, projectId))).toEqual(['brief:main:stopped'])
    const p = await store.get(projectId)
    expect(p?.run).toBeNull()
    expect(p?.drafts[0]?.reason).toBe('stopped')
    expect(p?.drafts[0]?.stoppedAtStep).toBe(2)
    expect(p?.versions).toHaveLength(0)
  })

  it('规格或验证项不合法：汇总卡失败，进草稿区（与现在相同）', async () => {
    const { store, pipeline, tracker } = await setup({ brief: BRIEF, product: say('product'), verifier: say('verifier'), spec: '{"spec": {}}' })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await settled
    await done.catch(() => undefined)
    const cards = await agentsOf(store, projectId)
    expect(cards.at(-1)).toMatchObject({ part: 'assembly', status: 'failed' })
    expect((await store.get(projectId))?.drafts[0]?.reason).toBe('buildCheck')
  })

  it('模型的瞬时错误：那一张卡失败，规格照常产出，不切演示模式', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: { error: new ModelError('transient', '模型接口返回 503') }, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    const cards = await agentsOf(store, projectId)
    expect(cards[0]).toMatchObject({ part: 'brief', status: 'failed', source: 'model' })
    expect(cards[0]!.text).toContain('模型通道这次没有回应')
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
    const p = await store.get(projectId)
    expect(p?.cards.some((c) => c.kind === 'spec' && c.source === 'model')).toBe(true)
    expect(p?.versions).toHaveLength(1)
  })

  it('Key 类的错误不被研讨吞掉：那一张卡失败，平台照旧切到演示模式重跑，出演示的研讨', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: { error: new ModelError('key-invalid', '模型接口返回 401') }, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    // 模型只被调用了一次（简报）；之后全是演示数据
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief'])
    const cards = await agentsOf(store, projectId)
    expect(cards[0]).toMatchObject({ part: 'brief', status: 'failed', source: 'model' })
    expect(cards[0]!.text).toContain('模型通道这次没有回应')
    expect(shape(cards.slice(1))).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect(cards.slice(1).every((c) => c.source === 'demo')).toBe(true)
    const p = await store.get(projectId)
    expect(p?.cards.some((c) => c.kind === 'notice')).toBe(true)
    expect(p?.cards.some((c) => c.kind === 'spec' && c.source === 'demo')).toBe(true)
    expect(p?.versions).toHaveLength(1)
  })

  it('一开始就是演示模式：注定失败的模型尝试不留卡片，没有切换说明；研讨的卡片带演示标记，没有思路行', async () => {
    const { store, pipeline, gw, tracker } = await setup({}, { demo: true })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    // 没有配置 Key：模型只被撞了一次（规格那一步），随后切到演示数据从第 2 步重来
    expect(gw.calls.map((c) => c.kind)).toEqual(['spec'])
    const p = await store.get(projectId)
    const cards = await agentsOf(store, projectId)
    expect(shape(cards)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect(p?.cards.every((c) => c.kind === 'user' || c.source === 'demo')).toBe(true)
    expect(p?.cards.some((c) => c.kind === 'notice')).toBe(false)
    expect(cards[0]!.invited).toEqual(['product', 'design', 'engineer', 'verifier'])
    expect(cards[0]!.text).toContain('待办清单')
    expect(cards[5]!.dispositions).toHaveLength(4)
    // 演示模式没有模型，也就没有思路行
    expect(cards.every((c) => !c.thought)).toBe(true)
    expect(p?.versions).toHaveLength(1)
  })

  it('Plan 模式：研讨之后规格与问题一起出', async () => {
    const { store, pipeline, gw, tracker } = await setup({ brief: BRIEF, product: say('product'), verifier: say('verifier'), spec: SPEC_WITH_QUESTION_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitingFor(store, projectId, 'question')
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'verifier', 'spec'])
    expect((await store.get(projectId))?.cards.some((c) => c.kind === 'question')).toBe(true)
    expect(shape(await agentsOf(store, projectId))).toHaveLength(4)
    void tracker
  })

  it('草稿里已有规格：从草稿继续时不重新研讨，也不出新卡片', async () => {
    const spec = { title: '待办清单', goal: '做一个待办清单', points: ['添加'], criteria: ['c1'], outOfScope: [] }
    const verification: VerificationPlan = { checks: [{ criterion: 'c1', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] }] }
    const { store, pipeline, gw, tracker } = await setup({ plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const draft: Draft = {
      id: 'draft-1',
      reason: 'stopped',
      stoppedAtStep: 3,
      failedItems: [],
      createdAt: new Date().toISOString(),
      source: 'model',
      kind: 'first',
      title: '待办清单',
      artifactRef: null,
      continuable: true,
      status: 'open',
      spec,
      plan: null,
      verificationPlan: verification,
      baseVersionNumber: null,
      messageText: '做一个待办清单',
    }
    await store.update(projectId, (p) => {
      p.run = null
      p.drafts.push(draft)
      return null
    })
    await addRun(store, projectId, { text: '从草稿继续', mode: 'build', kind: 'continue', fromDraftId: draft.id, step: 3 })
    const done = pipeline.start(projectId)
    await finishAtVerification(store, pipeline, tracker, projectId, done)
    expect(gw.calls.map((c) => c.kind)).toEqual(['plan', 'code'])
    expect(await agentsOf(store, projectId)).toEqual([])
  })
})
