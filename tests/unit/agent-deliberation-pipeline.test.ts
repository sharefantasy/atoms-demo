// 流水线里的团队研讨（ADR-0023）：开关关着时流程不变；开着时简报 → 角色 → 汇总，一次发言一张卡片；
// 简报与角色的失败不致命；停止立即生效；Key 类错误照旧切演示；演示模式走同一条路。
import { describe, expect, it } from 'vitest'
import type { AgentCard, Draft, VerificationPlan } from '../../shared/types/platform'
import type { ChatMessage, ModelGateway } from '../../server/agent/model/gateway'
import { ModelError } from '../../server/agent/model/errors'
import { createPipeline } from '../../server/agent/pipeline'
import {
  GOOD_HTML,
  MemStore,
  PLAN_JSON,
  SPEC_JSON,
  SPEC_WITH_QUESTION_JSON,
  addRun,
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
}

function gatewayByKind(responses: Partial<Record<Kind, string | Reply>>, demo = false) {
  const calls: { kind: Kind; messages: ChatMessage[] }[] = []
  const state = { status: (demo ? 'demo' : 'ready') as 'demo' | 'ready', reason: null, checkedAt: null }
  const entryOf = (kind: Kind): string | Reply | undefined => responses[kind]
  const gateway = {
    calls,
    status: () => state,
    probe: async () => state,
    complete: async (messages: ChatMessage[], opts: { signal: AbortSignal }) => {
      const all = messages.map((m) => m.content).join('\n')
      const kind = (MARKERS.find(([, marker]) => all.includes(marker))?.[0] ?? 'code') as Kind
      calls.push({ kind, messages })
      const entry = entryOf(kind)
      if (entry && typeof entry !== 'string') {
        if (entry.wait) await entry.wait
        if (entry.hang) {
          return new Promise<never>((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
        }
        if (entry.error) throw entry.error
      }
      return { content: typeof entry === 'string' ? entry : '', finishReason: 'stop' as const, channel: 'primary' as const }
    },
  }
  return gateway as unknown as ModelGateway & { calls: { kind: Kind; messages: ChatMessage[] }[] }
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => clearTimeout(t), { once: true })
    void reject
  })

const specBody = JSON.parse(SPEC_JSON) as { spec: object; verification: object }
const BRIEF = JSON.stringify({ brief: '我请两位一起看：产品定范围，验证看怎样证明。', roles: ['product', 'verifier'] })
const say = (role: string) => JSON.stringify({ point: `${role} 的一条意见`, note: `${role} 的考虑` })
const withAssembly = JSON.stringify({
  assembly: { summary: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] },
  ...specBody,
})

async function setup(responses: Parameters<typeof gatewayByKind>[0], opts: { on?: boolean; demo?: boolean; callsFirst?: number } = {}) {
  const store = new MemStore()
  const tracker = settleTracker()
  const gw = gatewayByKind(responses, opts.demo)
  const config = testConfig(opts.callsFirst ? { callsFirst: opts.callsFirst } : {})
  const pipeline = createPipeline({
    store,
    config: { ...config, teamDeliberation: opts.on ?? true },
    gateway: gw,
    onSettled: tracker.onSettled,
    sleep: abortableSleep,
  })
  return { store, pipeline, gw, tracker }
}

const agentsOf = async (store: MemStore, projectId: string): Promise<AgentCard[]> =>
  (await store.get(projectId))!.cards.filter((c): c is AgentCard => c.kind === 'agent')

const briefShape = (cards: AgentCard[]) => cards.map((c) => `${c.part}:${c.role}:${c.status}`)

const atVerification = (store: MemStore, projectId: string) => waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')

describe('流水线：开关关着', () => {
  it('没有简报、角色与汇总的调用，也没有研讨的卡片；规格的消息与原来相同', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML }, { on: false })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['spec', 'plan', 'code'])
    expect(await agentsOf(store, projectId)).toEqual([])
    const specUser = gw.calls[0]!.messages[1]!.content
    expect(specUser).toBe('用户的需求：做一个待办清单')
    expect(gw.calls[0]!.messages[0]!.content).not.toContain('assembly')
    void tracker
  })
})

describe('流水线：开关开着', () => {
  it('顺序是简报 → 名单上的每一位 → 汇总并写规格；一次发言一张卡片；运行状态写着"团队正在商量规格（第 2/8 步）"', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { store, pipeline, gw } = await setup({
      brief: { wait: gate },
      product: say('product'),
      verifier: say('verifier'),
      spec: withAssembly,
      plan: PLAN_JSON,
      code: GOOD_HTML,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 1)
    // 简报还没回来：卡片进行中，运行状态是第 2 步
    let running = await store.get(projectId)
    expect(running?.run?.step).toBe(2)
    expect(running?.run?.activity).toBe('团队正在商量规格（第 2/8 步）')
    expect(briefShape(await agentsOf(store, projectId))).toEqual(['brief:main:running'])
    release()
    await atVerification(store, projectId)
    await done.catch(() => undefined)

    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'verifier', 'spec', 'plan', 'code'])
    const cards = await agentsOf(store, projectId)
    expect(briefShape(cards)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect(cards[0]).toMatchObject({ source: 'model', text: '我请两位一起看：产品定范围，验证看怎样证明。', invited: ['product', 'verifier'] })
    expect(cards[1]).toMatchObject({ text: 'product 的一条意见', note: 'product 的考虑' })
    expect(cards[2]).toMatchObject({ text: 'verifier 的一条意见', note: 'verifier 的考虑' })
    expect(cards[3]).toMatchObject({ text: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] })
    expect(cards.map((c) => c.runId)).toEqual([running?.run?.id, running?.run?.id, running?.run?.id, running?.run?.id])
    // 卡片都属于这一次运行，不带"属于哪一路"的标记
    expect(cards.every((c) => c.laneId === undefined)).toBe(true)
    // 规格那一次调用看到了简报与两条意见，并且带上了汇总的约定
    const specCall = gw.calls[3]!.messages
    expect(specCall[1]!.content).toContain('主助手的简报：我请两位一起看')
    expect(specCall[1]!.content).toContain('- product：product 的一条意见（考虑：product 的考虑）')
    expect(specCall[0]!.content).toContain('"dispositions"')
    // 角色看到的是需求与简报
    expect(gw.calls[1]!.messages[1]!.content).toBe('用户的需求：做一个待办清单\n主助手的简报：我请两位一起看：产品定范围，验证看怎样证明。')
    // 规格卡片照常出现，在汇总卡之后
    const p = await store.get(projectId)
    const kinds = p!.cards.map((c) => c.kind)
    expect(kinds.indexOf('spec')).toBeGreaterThan(kinds.lastIndexOf('agent'))
    expect(p!.run?.verificationPlan?.checks).toHaveLength(2)
  })

  it('一位都没请：只有简报卡与汇总卡，没有角色卡；规格照常', async () => {
    const { store, pipeline, gw } = await setup({
      brief: JSON.stringify({ brief: '这句话很清楚，不用请人。', roles: [] }),
      spec: withAssembly,
      plan: PLAN_JSON,
      code: GOOD_HTML,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
    expect(briefShape(await agentsOf(store, projectId))).toEqual(['brief:main:done', 'assembly:main:done'])
    expect(gw.calls[1]!.messages[1]!.content).toContain('主助手的简报：这句话很清楚，不用请人。')
    expect(gw.calls[1]!.messages[0]!.content).toContain('没有收到任何意见时')
  })

  it('简报的回复不合法：简报卡失败并写明下一步，不请任何人，规格照常产出', async () => {
    const { store, pipeline, gw } = await setup({ brief: '这不是 JSON', spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
    const cards = await agentsOf(store, projectId)
    expect(briefShape(cards)).toEqual(['brief:main:failed', 'assembly:main:done'])
    expect(cards[0]!.text).toContain('规格会照常写出')
    expect(cards[0]!.text).not.toContain('JSON')
    // 简报失败时什么都不带给规格：消息与没有研讨时相同
    expect(gw.calls[1]!.messages[1]!.content).toBe('用户的需求：做一个待办清单')
    expect((await store.get(projectId))!.cards.some((c) => c.kind === 'spec' && c.status === 'done')).toBe(true)
  })

  it('某一位角色失败：那一张卡失败，其余角色照常，规格只带上拿到的那条意见', async () => {
    const { store, pipeline, gw } = await setup({
      brief: BRIEF,
      product: say('product'),
      verifier: '乱写',
      spec: withAssembly,
      plan: PLAN_JSON,
      code: GOOD_HTML,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    const cards = await agentsOf(store, projectId)
    expect(briefShape(cards)).toEqual(['brief:main:done', 'perspective:product:done', 'perspective:verifier:failed', 'assembly:main:done'])
    expect(gw.calls[3]!.messages[1]!.content).toContain('- product：product 的一条意见')
    expect(gw.calls[3]!.messages[1]!.content).not.toContain('verifier：')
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
        code: GOOD_HTML,
      },
      { callsFirst: 5 },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await settled
    await done.catch(() => undefined)
    // 简报 1 次，之后只剩 4 次：请两位之后剩余刚好够"汇总一次加重试一次"，后两位不请
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'design', 'spec', 'plan'])
    const cards = await agentsOf(store, projectId)
    expect(briefShape(cards)).toEqual([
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
    const { store, pipeline, gw, tracker } = await setup({ brief: { hang: true }, spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(() => gw.calls.length === 1)
    await pipeline.stop(projectId)
    await settled
    await done.catch(() => undefined)
    expect(briefShape(await agentsOf(store, projectId))).toEqual(['brief:main:stopped'])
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
    const { store, pipeline, gw } = await setup({
      brief: { error: new ModelError('transient', '模型接口返回 503') },
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_HTML,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    const cards = await agentsOf(store, projectId)
    expect(cards[0]).toMatchObject({ part: 'brief', status: 'failed', source: 'model' })
    expect(cards[0]!.text).toContain('模型通道这次没有回应')
    const p = await store.get(projectId)
    expect(p?.cards.some((c) => c.kind === 'spec' && c.source === 'model')).toBe(true)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'spec', 'plan', 'code'])
  })

  it('Key 类的错误不被研讨吞掉：那一张卡失败，平台照旧切到演示模式重跑，出演示的研讨', async () => {
    const { store, pipeline, gw } = await setup({
      brief: { error: new ModelError('key-invalid', '模型接口返回 401') },
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_HTML,
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    // 模型只被调用了一次（简报）；之后全是演示数据
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief'])
    const cards = await agentsOf(store, projectId)
    expect(cards[0]).toMatchObject({ part: 'brief', status: 'failed', source: 'model' })
    expect(briefShape(cards.slice(1))).toEqual([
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
  })

  it('一开始就是演示模式：没有模型调用，研讨的卡片照常出现并带演示标记', async () => {
    const { store, pipeline, gw } = await setup({}, { demo: true })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const done = pipeline.start(projectId)
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    expect(gw.calls).toEqual([])
    const cards = await agentsOf(store, projectId)
    expect(briefShape(cards)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect(cards.every((c) => c.source === 'demo')).toBe(true)
    expect(cards[0]!.text).toContain('待办清单')
    expect(cards[5]!.dispositions).toHaveLength(4)
    expect(cards[0]!.thought).toBeUndefined()
  })

  it('Plan 模式：研讨之后规格与问题一起出', async () => {
    const { store, pipeline, gw } = await setup({ brief: BRIEF, product: say('product'), verifier: say('verifier'), spec: SPEC_WITH_QUESTION_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan', kind: 'first' })
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'question')
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['brief', 'product', 'verifier', 'spec'])
    const p = await store.get(projectId)
    expect(p?.cards.some((c) => c.kind === 'question')).toBe(true)
    expect(briefShape(await agentsOf(store, projectId))).toHaveLength(4)
  })

  it('草稿里已有规格：从草稿继续时不重新研讨，也不出新卡片', async () => {
    const spec = { title: '待办清单', goal: '做一个待办清单', points: ['添加'], criteria: ['c1'], outOfScope: [] }
    const verification: VerificationPlan = { checks: [{ criterion: 'c1', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] }] }
    const { store, pipeline, gw } = await setup({ plan: PLAN_JSON, code: GOOD_HTML })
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
    await atVerification(store, projectId)
    await done.catch(() => undefined)
    expect(gw.calls.map((c) => c.kind)).toEqual(['plan', 'code'])
    expect(await agentsOf(store, projectId)).toEqual([])
  })
})
