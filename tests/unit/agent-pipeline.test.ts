import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { VerificationReport } from '../../shared/types/platform'
import { createPipeline } from '../../server/agent/pipeline'
import { ModelError } from '../../server/agent/model/errors'
import {
  EDIT_CHANGE_JSON,
  EDIT_QUESTION_JSON,
  GOOD_FILES_JSON,
  MemStore,
  PATCH_JSON,
  PLAN_JSON,
  SPEC_JSON,
  SPEC_WITH_QUESTION_JSON,
  addRun,
  fakeGatewayByPrompt,
  passingResults,
  settleTracker,
  startRun,
  testConfig,
  waitFor,
  type PromptKind,
  type Reply,
} from './agent-testkit'

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('aborted'))
      },
      { once: true },
    )
  })

type Responses = Partial<Record<PromptKind, Reply>>

// 实测（2026-12-17）模型会写浏览器存储；ADR-0030 后 localStorage 合法，垫片只垫它——
// sessionStorage 仍然没有、仍然被构建层检查拦下，修法是机械的：换成 localStorage。
// 产物形态收敛（ADR-0031）：code 回复只收 React 文件清单，违规点放进清单里的 src/App.jsx。
const STORAGE_FILES_JSON = GOOD_FILES_JSON.replace(
  "export default function App(){ return <div data-test='app'>",
  "export default function App(){ const x = JSON.parse(sessionStorage.getItem('k') || '[]'); return <div data-test='app'>",
)
const FIX_STORAGE_PATCH = JSON.stringify({
  patch: [{ path: 'src/App.jsx', find: "JSON.parse(sessionStorage.getItem('k') || '[]')", replace: "JSON.parse('[]')" }],
})
// 带一段可以原样替换的注释：补丁每次都命中，却什么都没修——检查会一直不通过
// （替换发生在 JSON 文本里，换行要写成 \\n 才是合法 JSON；标记独占一行，不把后面的代码吞进注释）
const KEEP_FILES_JSON = STORAGE_FILES_JSON.replace(
  'export default function App(){ ',
  'export default function App(){\\n  // keep-marker\\n  ',
)
const KEEP_PATCH = JSON.stringify({
  diagnosis: '代码直接读了 sessionStorage，沙箱里没有实现',
  patch: [{ path: 'src/App.jsx', find: '// keep-marker', replace: '// keep-marker' }],
})

// GOOD_FILES_JSON 的文件映射与条目数组：落库的 react 产物是序列化清单，内容断言按文件比对
const GOOD_FILES_ARRAY = (JSON.parse(GOOD_FILES_JSON) as { files: { path: string; content: string }[] }).files
const GOOD_FILES: Record<string, string> = Object.fromEntries(GOOD_FILES_ARRAY.map((f) => [f.path, f.content]))

async function setup(responses: Responses, opts: { limits?: Record<string, number> } = {}) {
  const store = new MemStore()
  const tracker = settleTracker()
  const gw = fakeGatewayByPrompt(responses)
  const pipeline = createPipeline({
    store,
    config: testConfig(opts.limits ?? {}),
    gateway: gw,
    onSettled: tracker.onSettled,
    sleep: abortableSleep,
  })
  return { store, pipeline, gw, tracker }
}

async function submitVerification(
  store: MemStore,
  pipeline: ReturnType<typeof createPipeline>,
  projectId: string,
  results: { criterion: string; kind: 'interaction' | 'persistence'; passed: boolean; error?: string }[] = [],
  rendered = true,
  errors: string[] = [],
  aborted = false,
): Promise<void> {
  const project = await store.get(projectId)
  const runId =
    project?.run?.status === 'waiting' ? project.run.id : (project?.race?.lanes.find((l) => l.status === 'waiting')?.id ?? null)
  if (!runId) throw new Error('没有在等待验证的运行')
  const report: VerificationReport = {
    runId,
    rendered,
    errors,
    results: results.map((r) => ({ criterion: r.criterion, kind: r.kind, passed: r.passed, error: r.error ?? '' })),
    ...(aborted ? { aborted: true } : {}),
  }
  await pipeline.submitVerification(projectId, report)
}

const ALL_PASS = [
  { criterion: 'c1', kind: 'interaction' as const, passed: true },
  { criterion: 'c2', kind: 'persistence' as const, passed: true },
]

describe('流水线：Build 首次成功（八步走到 Version 1）', () => {
  it('卡片顺序、运行状态与产物都正确', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.callsOf.code).toBe(1)
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done

    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.versions[0]?.number).toBe(1)
    expect(p?.versions[0]?.source).toBe('model')
    expect(p?.currentVersionId).toBe(p?.versions[0]?.id)
    expect(p?.run).toBeNull()
    expect(p?.cards.map((c) => c.kind)).toEqual([
      'user',
      'spec',
      'activity',
      'activity',
      'activity',
      'buildCheck',
      'verification',
      'activity',
      'version',
      'report',
    ])
    const check = p?.cards.find((c) => c.kind === 'buildCheck')
    expect(check && check.kind === 'buildCheck' && check.items).toHaveLength(8)
    expect(check && check.kind === 'buildCheck' && check.items.every((i) => i.passed)).toBe(true)
    const verification = p?.cards.find((c) => c.kind === 'verification')
    expect(verification && verification.kind === 'verification' && verification.items).toHaveLength(4)
    const report = p?.cards.find((c) => c.kind === 'report')
    expect(report && report.kind === 'report' && report.unverified.join(' ')).toContain('o1')
    expect(report && report.kind === 'report' && report.unverified.join(' ')).toContain('窄屏')
    const raw = await store.readArtifact(`v:${p?.versions[0]?.id}`)
    expect(JSON.parse(raw ?? '')).toEqual({ kind: 'react', entry: 'src/main.jsx', files: GOOD_FILES })
    // 不变量 8：第 2 步之前没有代码调用——第一次调用是规格，代码调用在规格与计划之后
    expect(gw.calls.length).toBe(3)
    expect(gw.calls[0]?.[0]?.content).toContain('完成标准')
    expect(gw.callsOf.spec).toBe(1)
  })
})

describe('流水线：Plan 审批', () => {
  it('批准前没有任何要代码的调用；批准后走完', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)

    let p = await store.get(projectId)
    expect(p?.run?.status).toBe('waiting')
    expect(p?.run?.waitingFor).toBe('question')
    const questionCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'question')
    expect(questionCard && questionCard.kind === 'question' && questionCard.status).toBe('waiting')
    expect(gw.callsOf.code ?? 0).toBe(0) // 批准之前没有代码调用

    await pipeline.answer(projectId, questionCard?.id ?? '', 'a')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'approval')
    p = await store.get(projectId)
    expect(gw.callsOf.code ?? 0).toBe(0)
    const planCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    expect(planCard && planCard.kind === 'plan' && planCard.status).toBe('waiting')

    await pipeline.decide(projectId, planCard?.id ?? '', 'approve')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.callsOf.code).toBe(1) // 批准之后才有代码调用
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    const planCardNow = [...(p?.cards ?? [])].find((c) => c.kind === 'plan')
    expect(planCardNow && planCardNow.kind === 'plan' && planCardNow.status).toBe('approved')
  })

  it('跳过问题也给出计划', async () => {
    const { store, pipeline } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan', kind: 'first' })
    await pipeline.start(projectId)
    const p = await store.get(projectId)
    const questionCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'question')
    await pipeline.answer(projectId, questionCard?.id ?? '', null)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'approval')
    const questionNow = [...((await store.get(projectId))?.cards ?? [])].find((c) => c.kind === 'question')
    expect(questionNow && questionNow.kind === 'question' && questionNow.status).toBe('skipped')
  })

  it('拒绝计划：不构建、不进草稿', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    const p = await store.get(projectId)
    const questionCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'question')
    await pipeline.answer(projectId, questionCard?.id ?? '', 'a')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'approval')
    const planCard = [...((await store.get(projectId))?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    await pipeline.decide(projectId, planCard?.id ?? '', 'decline')
    await settled
    const after = await store.get(projectId)
    expect(after?.run).toBeNull()
    expect(after?.versions).toHaveLength(0)
    expect(after?.drafts).toHaveLength(0)
    const planNow = [...(after?.cards ?? [])].find((c) => c.kind === 'plan')
    expect(planNow && planNow.kind === 'plan' && planNow.status).toBe('declined')
    expect(gw.callsOf.code ?? 0).toBe(0)
  })
})

/** 先走到 Version 1，供跟进消息的用例使用。 */
async function withVersion(responses: Responses, opts: { limits?: Record<string, number> } = {}) {
  const setup_ = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, ...responses }, opts)
  const { projectId } = await startRun(setup_.store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
  const settled = setup_.tracker.waitNext()
  const done = setup_.pipeline.start(projectId)
  await waitFor(async () => (await setup_.store.get(projectId))?.run?.waitingFor === 'verification')
  await submitVerification(setup_.store, setup_.pipeline, projectId, ALL_PASS)
  await settled
  await done
  return { ...setup_, projectId }
}

describe('流水线：跟进消息（ADR-0014）', () => {
  it('提问只出回答卡片，不构建、不产生版本', async () => {
    const { store, pipeline, gw, projectId, tracker } = await withVersion({ editDecide: EDIT_QUESTION_JSON })
    const before = (await store.get(projectId))?.versions.length ?? 0
    await addRun(store, projectId, { text: '这里为什么用蓝色？', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.run).toBeNull()
    expect(p?.versions.length).toBe(before)
    const answer = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'answer')
    expect(answer && answer.kind === 'answer' && answer.text).toBe('这是回答。')
    const notice = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'notice')
    expect(notice && notice.kind === 'notice' && notice.text).toContain('没有构建')
    expect(gw.callsOf.editDecide).toBe(1)
    expect(gw.callsOf.patch ?? 0).toBe(0)
  })

  it('修改走补丁并产生 Version 2', async () => {
    const { store, pipeline, projectId, tracker, gw } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: true }])
    await settled
    await done

    const p = await store.get(projectId)
    expect(p?.versions.length).toBe(2)
    expect(p?.versions[1]?.number).toBe(2)
    const html = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    expect(html).toContain("data-test='filter'")
    const changeSpec = [...(p?.cards ?? [])].find((c) => c.kind === 'changeSpec')
    expect(changeSpec).toBeDefined()
    const check = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'buildCheck')
    expect(check && check.kind === 'buildCheck' && check.items.find((i) => i.id === 'patch')?.passed).toBe(true)
    expect(gw.callsOf.editDecide).toBe(1)
    expect(gw.callsOf.patch).toBe(1)
  })

  it('跟进轮先计划：变更计划等待批准，批准后打补丁出 Version 2', async () => {
    const { store, pipeline, projectId } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'plan', kind: 'edit' })
    await pipeline.start(projectId) // 挂在批准上时返回

    const p = await store.get(projectId)
    // 变更规格与变更计划都出了，运行挂在批准上；补丁随卡片持久化（等待期间重启也能恢复）
    expect(p?.run?.status).toBe('waiting')
    expect(p?.run?.waitingFor).toBe('approval')
    expect(p?.versions).toHaveLength(1)
    // 验证项也在运行上：批准后恢复的运行靠它等浏览器验证（缺了会永远等不到）
    expect(p?.run?.verificationPlan?.checks.map((c) => c.criterion)).toEqual(['c3'])
    const planCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    expect(planCard && planCard.kind === 'plan' && planCard.status).toBe('waiting')
    expect(planCard && planCard.kind === 'plan' && planCard.steps.map((s) => s.title)).toEqual(
      JSON.parse(EDIT_CHANGE_JSON).changes,
    )
    const changeSpec = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'changeSpec')
    expect(changeSpec && changeSpec.kind === 'changeSpec' && (changeSpec.patch?.length ?? 0)).toBeGreaterThan(0)
    // 批准之前没有应用补丁的构建层检查（还没有打补丁）

    await pipeline.decide(projectId, planCard?.id ?? '', 'approve')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: true }])
    await waitFor(async () => (await store.get(projectId))?.versions.length === 2)
    const after = await store.get(projectId)
    expect(after?.run).toBeNull()
    expect(after?.versions[1]?.number).toBe(2)
    const html = await store.readArtifact(`v:${after?.versions[1]?.id}`)
    expect(html).toContain("data-test='filter'")
    const planNow = [...(after?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    expect(planNow && planNow.kind === 'plan' && planNow.status).toBe('approved')
  })

  it('跟进轮先计划：拒绝变更计划，不构建、不进草稿、版本不变', async () => {
    const { store, pipeline, projectId, gw } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'plan', kind: 'edit' })
    await pipeline.start(projectId)
    const planCard = [...((await store.get(projectId))?.cards ?? [])].reverse().find((c) => c.kind === 'plan')

    await pipeline.decide(projectId, planCard?.id ?? '', 'decline')
    const after = await store.get(projectId)
    expect(after?.run).toBeNull()
    expect(after?.versions).toHaveLength(1)
    expect(after?.drafts).toHaveLength(0)
    const planNow = [...(after?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    expect(planNow && planNow.kind === 'plan' && planNow.status).toBe('declined')
    expect(gw.callsOf.editDecide).toBe(1)
    expect(gw.callsOf.patch).toBe(1) // 只有判定那一次给出补丁，没有再次调用
  })
})

describe('流水线：构建层检查不通过时自动修复一次（ADR-0021）', () => {
  // 实测（2026-12-17）模型会写浏览器存储；localStorage 已由平台垫实现（ADR-0030），夹具用被拦的 sessionStorage
  const kinds = (p: { cards: { kind: string; status?: string }[] }) => p.cards.map((c) => `${c.kind}${c.status === 'failed' ? '(failed)' : ''}`)

  it('首次生成：检查不通过 → 出"自动修复"卡片 → 再查通过 → Version 1 里是修好的内容', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_FILES_JSON, repair: FIX_STORAGE_PATCH })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts).toHaveLength(0)
    expect(kinds(p!)).toEqual(['user', 'spec', 'activity', 'activity', 'activity', 'buildCheck(failed)', 'activity', 'buildCheck', 'verification', 'activity', 'version', 'report'])
    // 前三张活动卡片是初始化、计划、写代码；第四张是自动修复
    const repairCard = p?.cards.filter((c) => c.kind === 'activity')[3]
    expect(repairCard?.title).toBe('自动修复')
    expect(repairCard?.items.join(' ')).toContain('数据存取可用')
    const checks = p?.cards.filter((c) => c.kind === 'buildCheck')
    expect(checks?.[1]?.status).toBe('done')
    const html = await store.readArtifact(`v:${p?.versions[0]?.id}`)
    expect(html).not.toContain('sessionStorage')
    expect(gw.callsOf.code).toBe(1)
    expect(gw.callsOf.repair).toBe(1)
  })

  it('修复的补丁命中不了：把原因附回去再提醒一次，仍命中不了才进草稿（ADR-0029 补记）', async () => {
    const noHit = JSON.stringify({ patch: [{ path: 'src/App.jsx', find: '<找不到的一段>', replace: 'x' }] })
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_FILES_JSON, repair: noHit })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('数据存取可用')
    expect(p?.cards.filter((c) => c.kind === 'buildCheck')).toHaveLength(1)
    // 卡片如实写明第一次为什么不可用、已经提醒过一次；第二次仍命中不了，这一轮按没修成处理
    const repairCard = p?.cards.filter((c) => c.kind === 'activity')[3]
    expect(repairCard?.items.join(' ')).toContain('这一轮的输出不可用')
    expect(gw.callsOf.repair).toBe(2)
  })

  it('修完仍不通过：自动继续两轮、共修三次，每次一张卡片写明判断；仍不通过才进草稿（ADR-0029）', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: KEEP_FILES_JSON, repair: KEEP_PATCH }, { limits: { callsFirst: 8 } })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.cards.filter((c) => c.kind === 'buildCheck').map((c) => c.status)).toEqual(['failed', 'failed', 'failed', 'failed'])
    const repairs = p?.cards.filter((c) => c.kind === 'activity' && c.title?.startsWith('自动修复')) ?? []
    expect(repairs.map((c) => c.title)).toEqual(['自动修复', '自动修复（第 2 次）', '自动修复（第 3 次）'])
    // 判断写在那张卡片上，不只写"修一次"
    expect(repairs[0]?.items.join(' ')).toContain('判断：代码直接读了 sessionStorage，沙箱里没有实现')
    expect(gw.callsOf.repair).toBe(3)
  })

  it('关掉自动继续（AUTO_RECOVER_ROUNDS=0）：只修 ADR-0021 的那一次，第二张检查卡片不通过就进草稿', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: KEEP_FILES_JSON, repair: KEEP_PATCH }, { limits: { autoRecoverRounds: 0 } })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.cards.filter((c) => c.kind === 'buildCheck').map((c) => c.status)).toEqual(['failed', 'failed'])
    expect(gw.callsOf.repair).toBe(1)
  })

  it('修复返回的内容不是补丁：按没修成处理，草稿里仍是原来的未通过项', async () => {
    // 修复的输出不可用：附原因再提醒一次（ADR-0029 补记），每次修复调用还要内部重试一次（ADR-0031 收敛后与其它 JSON 同规则）——
    // 前三步 3 次 + 两次修复调用各重试 = 7 次，给足额度，这条用例验的不是额度
    const { store, pipeline, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_FILES_JSON, repair: '这不是补丁' },
      { limits: { callsFirst: 7 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('数据存取可用')
  })

  it('追加修改：补丁漏了验证项要用的定位名 → 自动修复补上 → Version 2', async () => {
    const patchWithoutFilter = JSON.stringify({
      patch: [{ path: 'src/App.jsx', find: "return <div data-test='app'>", replace: "return <div data-test='app'><div>筛选</div>" }],
    })
    const { store, pipeline, gw, tracker, projectId } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: patchWithoutFilter, repair: FIX_FILTER_PATCH })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: true }])
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(2)
    const checks = p?.cards.filter((c) => c.kind === 'buildCheck')
    expect(checks?.map((c) => c.status)).toEqual(['done', 'failed', 'done'])
    expect(checks?.[1]?.items.find((i) => i.id === 'selectors')?.detail).toContain('filter')
    const html = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    expect(html).toContain("data-test='filter'")
    expect(gw.callsOf.repair).toBe(1)
  })

  it('追加修改：修复只能用补丁，整份重写不接受（不变量 5）', async () => {
    const patchWithoutFilter = JSON.stringify({
      patch: [{ path: 'src/App.jsx', find: "return <div data-test='app'>", replace: "return <div data-test='app'><div>筛选</div>" }],
    })
    const { store, pipeline, tracker, projectId } = await withVersion(
      {
        editDecide: EDIT_CHANGE_JSON,
        patch: patchWithoutFilter,
        repair: GOOD_FILES_JSON.replace(
          "<span data-test='out'>v</span>",
          "<div data-test='filter'>筛选</div><span data-test='out'>v</span>",
        ),
      },
      // 二次提醒要再花一次调用（ADR-0029 补记）：给足额度，这条用例验的是不变量 5，不是额度
      { limits: { callsEdit: 10 } },
    )
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('filter')
    const repairCard = p?.cards.filter((c) => c.kind === 'activity' && c.title?.startsWith('自动修复'))[0]
    expect(repairCard?.items.join(' ')).toContain('这一轮的输出不可用')
  })

  it('追加修改：调用额度在修复的时候用完 → 草稿照实列出没通过的项，不让"超出上限"一句盖住（ADR-0029）', async () => {
    const patchWithoutFilter = JSON.stringify({
      patch: [{ path: 'src/App.jsx', find: "return <div data-test='app'>", replace: "return <div data-test='app'><div>筛选</div>" }],
    })
    // 判定、补丁各用一次，额度就到顶：修复那一次调用拿不到额度
    const { store, pipeline, tracker, projectId } = await withVersion(
      { editDecide: EDIT_CHANGE_JSON, patch: patchWithoutFilter, repair: FIX_FILTER_PATCH },
      { limits: { callsEdit: 2 } },
    )
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts[0]?.reason).toBe('runLimit')
    const items = p?.drafts[0]?.failedItems ?? []
    // 真实没通过的那一条在前，上限那一句在后
    expect(items.join(' ')).toContain('filter')
    expect(items[items.length - 1]).toContain('调用上限')
  })
})

describe('流水线：不通过时先判断再恢复（ADR-0029）', () => {
  // 原样替换的补丁：命中、合规，但没有改动任何行为
  const identity = (diagnosis: string, verification?: unknown) =>
    JSON.stringify({
      diagnosis,
      patch: [{ path: 'src/App.jsx', find: "<span data-test='out'>v</span>", replace: "<span data-test='out'>v</span>" }],
      ...(verification === undefined ? {} : { verification }),
    })
  const FIRST_FAIL = [
    { criterion: 'c1', kind: 'interaction' as const, passed: true },
    { criterion: 'c2', kind: 'persistence' as const, passed: false, error: '刷新后数据不在了' },
  ]
  const verificationCards = (p: { cards: { kind: string; status?: string }[] }) =>
    p.cards.filter((c) => c.kind === 'verification').map((c) => c.status)
  const waitingAttempt = (store: MemStore, projectId: string, attempt: number) =>
    waitFor(async () => {
      const p = await store.get(projectId)
      return p?.run?.waitingFor === 'verification' && p.run.verifyAttempt === attempt
    })

  it('行为层验证不通过 → 自动恢复 → 再验证通过：没有草稿，Version 1；卡片上写着这一轮的判断', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: identity('点击之后没有重新渲染列表') })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    // 自动恢复之后重新进入验证：同一轮运行里的第二次等待
    await waitingAttempt(store, projectId, 2)
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts).toHaveLength(0)
    expect(verificationCards(p!)).toEqual(['failed', 'done'])
    const recover = p?.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
    expect(recover && recover.kind === 'activity' && recover.detail).toBe('行为层验证没有通过，先判断是代码没做到还是验证项写错了，再修一次')
    expect(recover?.items.join(' ')).toContain('判断：点击之后没有重新渲染列表')
    expect(recover?.items.join(' ')).toContain('刷新后数据不在了')
    expect(gw.callsOf.repair).toBe(1)
  })

  // 2026-12-18 实测（待办清单）：恢复的输出落不了地时，原来这一轮直接判没修成；现在把原因附回去再提醒一次
  it('恢复的输出落不了地：附原因再提醒一次，第二次补丁命中 → 同一轮内恢复，不进草稿（ADR-0029 补记）', async () => {
    const noHit = JSON.stringify({ patch: [{ path: 'src/App.jsx', find: '<找不到的一段>', replace: 'x' }] })
    const { store, pipeline, gw, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_FILES_JSON,
      repair: (nth: number) => (nth === 0 ? noHit : identity('第二次的补丁就命中了')),
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitingAttempt(store, projectId, 2)
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts).toHaveLength(0)
    expect(gw.callsOf.repair).toBe(2)
    const recover = p?.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
    // 同一张卡片上：第一次为什么不可用、提醒过一次、第二次的判断与替换
    expect(recover?.items.join(' ')).toContain('这一轮的输出不可用')
    expect(recover?.items.join(' ')).toContain('判断：第二次的补丁就命中了')
    // 第二次调用把原因带回了提示词
    const repairCalls = gw.calls.filter((m) => m.map((x) => x.content).join('\n').includes('未通过的项'))
    expect(repairCalls[1]?.map((x) => x.content).join('\n')).toContain('上一轮的输出不可用')
  })

  // 2026-12-18 实测（待办清单）：第二轮恢复的补丁命中了，却把 TodoItem.jsx 写坏（少一个右括号）。补丁先落了地，
  // 到下一步的构建层检查才发现，又占掉一次自动修复——额度已经不够，带着编译不过的产物进了草稿。
  // 现在输出落地之前先过一遍构建层检查：多出未通过项的不落地，原因附回同一轮重写一次（ADR-0029 补记）。
  describe('输出落地之前先过构建层检查', () => {
    // 命中得了、却把文件写坏：少一个右括号，编译不过
    const breakCompile = (diagnosis: string) =>
      JSON.stringify({
        diagnosis,
        patch: [{ path: 'src/App.jsx', find: "<span data-test='out'>v</span></div> }", replace: "<span data-test='out'>v</span></div>" }],
      })
    const checkStatuses = (p: { cards: { kind: string; status?: string }[] }) =>
      p.cards.filter((c) => c.kind === 'buildCheck').map((c) => c.status)

    it('恢复的补丁把文件写坏：不落地，报错附回同一轮重写，第二次补丁落了地 → 同一轮内恢复，构建层检查没有被破坏', async () => {
      const { store, pipeline, gw, tracker } = await setup({
        spec: SPEC_JSON,
        plan: PLAN_JSON,
        code: GOOD_FILES_JSON,
        repair: (nth: number) => (nth === 0 ? breakCompile('点击之后没有重新渲染列表') : identity('第二次的补丁把括号闭合了')),
      })
      const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
      const settled = tracker.waitNext()
      const done = pipeline.start(projectId)
      await waitingAttempt(store, projectId, 1)
      await submitVerification(store, pipeline, projectId, FIRST_FAIL)
      await waitingAttempt(store, projectId, 2)
      await submitVerification(store, pipeline, projectId, ALL_PASS)
      await settled
      await done
      const p = await store.get(projectId)
      expect(p?.versions).toHaveLength(1)
      expect(p?.drafts).toHaveLength(0)
      // 写坏的补丁从没落过地：恢复之后重新检查也通过，全程没有一张不通过的检查卡片；恢复也只有一轮
      expect(checkStatuses(p!)).toEqual(['done', 'done'])
      expect(verificationCards(p!)).toEqual(['failed', 'done'])
      expect(gw.callsOf.repair).toBe(2)
      const recover = p?.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
      // 同一张卡片上：第一次为什么不可用、第二次的判断与替换
      expect(recover?.items.join(' ')).toContain('这一轮的输出不可用')
      expect(recover?.items.join(' ')).toContain('src/App.jsx')
      expect(recover?.items.join(' ')).toContain('判断：第二次的补丁把括号闭合了')
      // 第二次调用带着报错回了提示词
      const repairCalls = gw.calls.filter((m) => m.map((x) => x.content).join('\n').includes('未通过的项'))
      const second = repairCalls[1]?.map((x) => x.content).join('\n') ?? ''
      expect(second).toContain('上一轮的输出不可用')
      expect(second).toContain('src/App.jsx')
    })

    it('提醒之后仍然写坏：补丁不落地，按没修成处理，带着原来的未通过项进草稿；产物还是编译得过的那一份', async () => {
      const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: breakCompile('又写坏了') })
      const { projectId, runId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
      const settled = tracker.waitNext()
      const done = pipeline.start(projectId)
      await waitingAttempt(store, projectId, 1)
      const before = await store.readArtifact(`r:${runId}`)
      await submitVerification(store, pipeline, projectId, FIRST_FAIL)
      await settled
      await done
      const p = await store.get(projectId)
      expect(p?.versions).toHaveLength(0)
      expect(p?.drafts[0]?.reason).toBe('verification')
      expect(p?.drafts[0]?.failedItems.join(' ')).toContain('刷新后数据不在了')
      expect(checkStatuses(p!)).toEqual(['done'])
      expect(gw.callsOf.repair).toBe(2)
      expect(await store.readArtifact(`r:${runId}`)).toBe(before)
    })
  })

  it('两次都不通过：两轮用完进草稿，原因 verification，写最后一次没通过的项', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: identity('没修好') })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitingAttempt(store, projectId, 2)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitingAttempt(store, projectId, 3)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('verification')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('刷新后数据不在了')
    expect(verificationCards(p!)).toEqual(['failed', 'failed', 'failed'])
    expect(gw.callsOf.repair).toBe(2)
    // 恢复按轮数叫，不与构建层的自动修复混在一起数（ADR-0029 补记）
    expect(p?.cards.filter((c) => c.kind === 'activity' && (c.title ?? '').startsWith('自动恢复')).map((c) => c.title)).toEqual(['自动恢复', '自动恢复（第 2 轮）'])
  })

  // 浏览器端中止（动作 60 秒没返回、沙箱被卸载）时报告带 aborted：页面里已经跑不下去，再让模型改代码也验不了
  it('浏览器端中止验证：不让模型改代码，直接进草稿，原因 verification、写"没有执行完"的项', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: identity('不该被调用') })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    const reason = '验证在页面里没有执行完：验证动作 60 秒内没有返回结果'
    await submitVerification(
      store,
      pipeline,
      projectId,
      ALL_PASS.map((r) => ({ ...r, passed: false, error: reason })),
      true,
      [],
      true,
    )
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('verification')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain(reason)
    // 只等过这一次，没有再次进入验证
    expect(verificationCards(p!)).toEqual(['failed'])
    expect(gw.callsOf.repair).toBe(0)
  })

  it('恢复调用进行中点停止：草稿原因是已停止，不再自动继续', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: () => ({ hang: true }) })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitFor(async () => gw.callsOf.repair === 1)
    await pipeline.stop(projectId)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('stopped')
    expect(p?.run).toBeNull()
  })

  it('额度在恢复的时候用完：不自动继续，草稿写没通过的验证项与上限', async () => {
    // 规格、计划、代码各一次，再留一次给第一轮恢复：第二轮恢复拿不到额度
    const { store, pipeline, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: identity('没修好') },
      { limits: { callsFirst: 4 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitingAttempt(store, projectId, 2)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('runLimit')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('刷新后数据不在了')
    expect(p?.drafts[0]?.failedItems[p!.drafts[0]!.failedItems.length - 1]).toContain('调用上限')
  })

  it('验证项修订合规：采用修订、出通知卡片，验证按修订后的项执行；完成标准的原文不变', async () => {
    const revised = {
      checks: [
        { criterion: 'c1', kind: 'interaction', steps: [{ type: 'click', selector: '[data-test=app]' }] },
        {
          criterion: 'c2',
          kind: 'persistence',
          steps: [{ type: 'click', selector: '[data-test=app]' }],
          after: [{ type: 'expect', selector: '[data-test=out]', text: 'v' }],
        },
      ],
    }
    const repair = JSON.stringify({
      diagnosis: 'c1 的验证项断言了一个必然存在的元素不出现，是验证项写错了',
      patch: [{ path: 'src/App.jsx', find: "JSON.parse(sessionStorage.getItem('k') || '[]')", replace: "JSON.parse('[]')" }],
      verification: revised,
    })
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_FILES_JSON, repair })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    const waiting = await store.get(projectId)
    expect(waiting?.run?.verificationPlan).toEqual(revised)
    expect(waiting?.cards.find((c) => c.kind === 'notice')?.text).toBe('验证项已修订：只改了步骤与定位方式，完成标准没有变。')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    // 规格卡片上的完成标准一个字没动
    const specCard = p?.cards.find((c) => c.kind === 'spec')
    expect(specCard && specCard.kind === 'spec' ? specCard.criteria : null).toEqual(['c1', 'c2'])
  })

  it('验证项修订改了对应的完成标准：不采用，仍用原验证项，出卡片说明', async () => {
    const tampered = {
      checks: [
        { criterion: 'c1 改写成别的', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] },
        { criterion: 'c2', kind: 'persistence', steps: [{ type: 'click', selector: '[data-test=app]' }] },
      ],
    }
    const repair = JSON.stringify({
      diagnosis: '验证项写错了',
      patch: [{ path: 'src/App.jsx', find: "JSON.parse(sessionStorage.getItem('k') || '[]')", replace: "JSON.parse('[]')" }],
      verification: tampered,
    })
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_FILES_JSON, repair })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    const waiting = await store.get(projectId)
    expect(waiting?.run?.verificationPlan).toEqual(JSON.parse(SPEC_JSON).verification)
    expect(waiting?.cards.find((c) => c.kind === 'notice')?.text).toContain('没有采用')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
  })
})

// 2026-12-19，所有者拍板：恢复轮开始时主助手判断这一轮由谁接手；请到的角色发一张发言卡、意见交给修复那次调用，
// 每轮至多一位、每次运行累计上限 LIMIT_TEAM_SUMMONS（ADR-0029 补记二）。路由与请将都不致命：失败就直修。
describe('流水线：恢复轮的轮次路由（ADR-0029 补记二）', () => {
  const identity = (diagnosis: string) =>
    JSON.stringify({
      diagnosis,
      patch: [{ path: 'src/App.jsx', find: "<span data-test='out'>v</span>", replace: "<span data-test='out'>v</span>" }],
    })
  const FIRST_FAIL = [
    { criterion: 'c1', kind: 'interaction' as const, passed: true },
    { criterion: 'c2', kind: 'persistence' as const, passed: false, error: '刷新后数据不在了' },
  ]
  const waitingAttempt = (store: MemStore, projectId: string, attempt: number) =>
    waitFor(async () => {
      const p = await store.get(projectId)
      return p?.run?.waitingFor === 'verification' && p.run.verifyAttempt === attempt
    })
  const runThrough = async (responses: Responses, limits: Record<string, number>) => {
    const { store, pipeline, gw, tracker } = await setup(responses, { limits })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitingAttempt(store, projectId, 1)
    await submitVerification(store, pipeline, projectId, FIRST_FAIL)
    await waitingAttempt(store, projectId, 2)
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    return { store, gw, projectId, p: (await store.get(projectId))! }
  }

  it('路由点名 Eve：发言卡与意见出现，修复调用带着意见，版本照常产出', async () => {
    const { store, gw, p } = await runThrough(
      {
        spec: SPEC_JSON,
        plan: PLAN_JSON,
        code: GOOD_FILES_JSON,
        route: JSON.stringify({ role: 'verifier', why: '验证项疑似写错' }),
        perspective: JSON.stringify({ point: '先核对持久化断言的数据准备', note: '刷新前先等在途请求' }),
        repair: identity('按 Eve 的意见修了'),
      },
      { teamSummons: 2, callsFirst: 8 },
    )
    expect(p.versions).toHaveLength(1)
    expect(p.drafts).toHaveLength(0)
    expect(gw.callsOf.route).toBe(1)
    expect(gw.callsOf.perspective).toBe(1)
    const recover = p.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
    expect(recover?.items.join(' ')).toContain('本轮由Eve（verifier）接手：验证项疑似写错')
    const said = p.cards.find((c) => c.kind === 'agent' && c.role === 'verifier' && c.part === 'perspective')
    expect(said && said.kind === 'agent' && said.status).toBe('done')
    expect(said && said.kind === 'agent' && said.text).toBe('先核对持久化断言的数据准备')
    const repairCall = gw.calls.find((m) => m.map((x) => x.content).join('\n').includes('用户最初的话'))
    expect(repairCall?.map((x) => x.content).join('\n')).toContain('本轮流路由请 Eve（verifier）先看过：先核对持久化断言的数据准备')
    void store
  })

  it('点将上限为 0：不路由也不请将，直接修，版本照常产出', async () => {
    const { gw, p } = await runThrough({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: identity('直接修了') }, { teamSummons: 0 })
    expect(p.versions).toHaveLength(1)
    expect(p.drafts).toHaveLength(0)
    expect(gw.callsOf.route).toBe(0)
    expect(gw.callsOf.perspective).toBe(0)
    expect(gw.callsOf.repair).toBe(1)
    const recover = p.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
    expect(recover?.items.join(' ')).not.toContain('接手')
  })

  it('路由调用失败：按不请角色处理，修复照常进行，不进草稿', async () => {
    const { gw, p } = await runThrough(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, route: { error: new Error('路由通道失败') }, repair: identity('直接修了') },
      { teamSummons: 2, callsFirst: 8 },
    )
    expect(p.versions).toHaveLength(1)
    expect(p.drafts).toHaveLength(0)
    expect(gw.callsOf.route).toBe(1)
    expect(gw.callsOf.perspective).toBe(0)
    const recover = p.cards.find((c) => c.kind === 'activity' && c.title === '自动恢复')
    expect(recover?.items.join(' ')).not.toContain('接手')
  })
})

const FIX_FILTER_PATCH = JSON.stringify({
  patch: [{ path: 'src/App.jsx', find: '<div>筛选</div>', replace: "<div data-test='filter'>筛选</div>" }],
})

describe('流水线：失败进草稿，不覆盖版本（不变量 2）', () => {
  it('构建层检查不通过：原因 buildCheck，版本数不变', async () => {
    const badFilesJson = GOOD_FILES_JSON.replace(
      "<span data-test='out'>v</span>",
      "<img src='https://example.com/a.png' /><span data-test='out'>v</span>",
    )
    // 没配修复回复（回复为空）：修复走完"附原因再提醒一次"（ADR-0029 补记），每次调用还要内部重试一次（ADR-0031 收敛）——给足额度
    const { store, pipeline, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: badFilesJson },
      { limits: { callsFirst: 7 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('外部')
    const draftCard = [...(p?.cards ?? [])].find((c) => c.kind === 'draft')
    expect(draftCard && draftCard.kind === 'draft' && draftCard.status).toBe('continuable')
  })

  it('已有版本时修改失败：上一版仍可用，currentVersionId 不变', async () => {
    const badPatch = JSON.stringify({ patch: [{ path: 'src/App.jsx', find: '<不存在的串>', replace: 'x' }] })
    const { store, pipeline, tracker } = await setup(
      {
        spec: SPEC_JSON,
        plan: PLAN_JSON,
        code: GOOD_FILES_JSON,
        editDecide: EDIT_CHANGE_JSON,
        patch: badPatch,
      },
      // 二次提醒要再花一次调用（ADR-0029 补记），给足额度：这条用例验的是版本不被覆盖
      { limits: { callsEdit: 10 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    let settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const before = await store.get(projectId)
    const currentBefore = before?.currentVersionId
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const after = await store.get(projectId)
    expect(after?.versions.length).toBe(1)
    expect(after?.currentVersionId).toBe(currentBefore)
    expect(after?.drafts[0]?.reason).toBe('buildCheck')
    expect(after?.drafts[0]?.baseVersionNumber).toBe(1)
  })

  it('行为层验证不通过：原因 verification', async () => {
    // 没配修复回复（回复为空）：修复走完"附原因再提醒一次"（ADR-0029 补记），每次调用还要内部重试一次（ADR-0031 收敛）——给足额度
    const { store, pipeline, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON },
      { limits: { callsFirst: 7 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c1', kind: 'interaction', passed: false, error: '找不到元素' }])
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('verification')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('找不到元素')
  })

  it('验收：缺一条完成标准的结果也不通过', async () => {
    // 没配修复回复（回复为空）：修复走完"附原因再提醒一次"（ADR-0029 补记），每次调用还要内部重试一次（ADR-0031 收敛）——给足额度
    const { store, pipeline, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON },
      { limits: { callsFirst: 7 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c1', kind: 'interaction', passed: true }])
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('verification')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('c2')
  })

  it('调用上限：原因 runLimit，说明超出多少次', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, { limits: { callsFirst: 2 } })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('runLimit')
    expect(p?.drafts[0]?.failedItems[0]).toContain('调用上限')
    expect(p?.drafts[0]?.spec?.title).toBe('待办清单')
  })

  it('时间上限：一开始就超时 → timeout', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first', deadlineInMs: -1 })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('timeout')
  })

  it('验证等不到浏览器：等到时间上限 → timeout', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first', deadlineInMs: 200 })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('timeout')
    expect(p?.versions).toHaveLength(0)
  })

  it('排队超时：queueTimeout', async () => {
    const { store, pipeline, tracker } = await setup({ spec: (() => ({ error: new ModelError('queue-timeout', '排队超时') })) as Reply })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('queueTimeout')
  })

  it('停止：已产出的内容进可继续的草稿', async () => {
    const { store, pipeline, gw, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: () => ({ hang: true }),
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(() => gw.callsOf.code === 1)
    await pipeline.stop(projectId)
    await settled
    await done.catch(() => undefined)
    const p = await store.get(projectId)
    expect(p?.run).toBeNull()
    expect(p?.drafts[0]?.reason).toBe('stopped')
    expect(p?.drafts[0]?.continuable).toBe(true)
    expect(p?.drafts[0]?.spec?.title).toBe('待办清单')
    expect(p?.versions).toHaveLength(0)
  })
})

describe('流水线：从草稿继续（ADR-0015）', () => {
  it('带着未通过项从构建步接着走；规格与计划复用，不再调用', async () => {
    // 关掉自动继续：这条用例要的是一份停在验证步的草稿，验的是 ADR-0015 的续做机制；自动继续的路径另有一组用例（ADR-0029）
    const { store, pipeline, gw, tracker } = await setup(
      { spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON, repair: PATCH_JSON },
      { limits: { autoRecoverRounds: 0 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    let settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [
      { criterion: 'c1', kind: 'interaction', passed: true },
      { criterion: 'c2', kind: 'persistence', passed: false, error: '刷新后不在' },
    ])
    await settled
    await done
    let p = await store.get(projectId)
    const draft = p?.drafts[0]
    expect(draft?.reason).toBe('verification')
    expect(draft?.spec?.title).toBe('待办清单')
    expect(draft?.plan).not.toBeNull()
    expect(draft?.artifactRef).not.toBeNull()
    const callsBefore = gw.calls.length
    // 从草稿继续：一次新的运行
    settled = tracker.waitNext()
    await addRun(store, projectId, { text: '继续', mode: 'build', kind: 'continue', fromDraftId: draft?.id ?? null })
    const done2 = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.calls.length).toBe(callsBefore + 1) // 只有修复这一次调用；规格与计划复用（不变量 8 的延续）
    expect(gw.calls[callsBefore]?.some((m) => m.content.includes('未通过的项'))).toBe(true)
    expect(gw.callsOf.repair).toBe(1)
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done2
    p = await store.get(projectId)
    expect(p?.versions.length).toBe(1)
    expect(p?.versions[0]?.number).toBe(1)
    const oldDraft = p?.drafts.find((d) => d.id === draft?.id)
    expect(oldDraft?.status).toBe('continued')
  })

  it('追加修改停在行为层验证后继续：从构建步开始，修复以草稿里的生成物为底（修改已经打过补丁），不是上一版；通过后是 Version 2', async () => {
    // 实测（2026-12-17）：平台层按草稿停下的那一步（验证）启动运行，构建被跳过，验证拿到的是空的生成物
    const repair = JSON.stringify({
      patch: [{ path: 'src/App.jsx', find: "<div data-test='filter'>筛选</div>", replace: "<div data-test='filter'>筛选（点“全部”显示所有）</div>" }],
    })
    // 关掉自动继续：先拿到一份停在验证步的草稿（ADR-0015 的续做机制），自动继续另有用例（ADR-0029）
    const { store, pipeline, projectId, tracker, gw } = await withVersion(
      { editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON, repair },
      { limits: { autoRecoverRounds: 0 } },
    )
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    let settled = tracker.waitNext()
    let done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: false, error: '点了筛选，列表没变' }])
    await settled
    await done
    let p = await store.get(projectId)
    const draft = p?.drafts.find((d) => d.reason === 'verification')
    expect(draft?.stoppedAtStep).toBe(6)
    const draftHtml = await store.readArtifact(`d:${draft?.id ?? ''}`)
    expect(draftHtml).toContain("data-test='filter'")

    // 平台层从构建步启动（停在验证或验收的草稿也从构建步开始）
    const callsBefore = gw.calls.length
    settled = tracker.waitNext()
    await addRun(store, projectId, { text: '从草稿继续', mode: 'build', kind: 'continue', fromDraftId: draft?.id ?? null, step: 4 })
    done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.calls.length).toBe(callsBefore + 1) // 只有修复这一次调用
    const repairUser = gw.calls[callsBefore]?.find((m) => m.role === 'user')?.content ?? ''
    expect(repairUser).toContain('点了筛选，列表没变')
    expect(repairUser).toContain("data-test='filter'") // 底稿是草稿里的生成物；上一版里没有这个元素
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: true }])
    await settled
    await done
    p = await store.get(projectId)
    expect(p?.versions).toHaveLength(2)
    expect(p?.versions[1]?.number).toBe(2)
    const html = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    expect(html).toContain('筛选（点“全部”显示所有）')
    expect(p?.drafts.find((d) => d.id === draft?.id)?.status).toBe('continued')
  })
})

describe('流水线：赛马', () => {
  it('两路都通过 → choosing，产物更小的一路标 best，确认后成版本、另一路进 viewOnly 草稿', async () => {
    // 两路都通过验收时，完成标准数必然相同；此时比脚本错误数（同为 0），再比生成物大小
    const filesA = GOOD_FILES_ARRAY
    const filesB = [...filesA, { path: 'src/extra.js', content: '// more' }]
    const { store, pipeline, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: (nth) => JSON.stringify({ files: nth === 0 ? filesA : filesB }),
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'race', kind: 'first' })
    let settled = tracker.waitNext()
    await pipeline.start(projectId)
    await waitFor(async () => {
      const p = await store.get(projectId)
      return p?.race?.lanes.every((l) => l.status === 'waiting') ?? false
    })
    const p1 = await store.get(projectId)
    const lanes = p1?.race?.lanes ?? []
    expect(lanes).toHaveLength(2)
    for (const lane of lanes) {
      await pipeline.submitVerification(projectId, {
        runId: lane.id,
        rendered: true,
        errors: [],
        results: passingResults([
          { criterion: 'c1', kind: 'interaction' },
          { criterion: 'c2', kind: 'persistence' },
        ]),
      })
    }
    await settled
    let p = await store.get(projectId)
    expect(p?.race?.status).toBe('choosing')
    // 每一路只有一张验证卡片：结果写回那张"进行中"的卡，不会再多出一张
    for (const lane of lanes) {
      const verifications = (p?.cards ?? []).filter((c) => c.kind === 'verification' && c.laneId === lane.id)
      expect(verifications).toHaveLength(1)
      expect(verifications[0]?.status).toBe('done')
    }
    const bestLanes = (p?.race?.lanes ?? []).filter((l) => l.best)
    expect(bestLanes).toHaveLength(1) // 产物更小的一路标 best，不会两个都标
    const bestLane = bestLanes[0]
    const bestRaw = await store.readArtifact(bestLane?.artifactRef ?? '')
    expect((JSON.parse(bestRaw ?? '') as { files: Record<string, string> }).files).toEqual(GOOD_FILES)
    expect(p?.versions).toHaveLength(0) // 确认之前哪一路都不是版本
    await pipeline.selectLane(projectId, bestLane?.id ?? '')
    await pipeline.confirmRace(projectId)
    p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.race).toBeNull()
    const draft = p?.drafts.find((d) => d.reason === 'raceUnselected')
    expect(draft?.continuable).toBe(false)
    const unselectedLaneId = lanes.find((l) => l.id !== bestLane?.id)?.id
    const draftCard = [...(p?.cards ?? [])].find((c) => c.kind === 'draft' && c.laneId === unselectedLaneId)
    expect(draftCard && draftCard.kind === 'draft' && draftCard.status).toBe('viewOnly')
    expect(draftCard && draftCard.kind === 'draft' && draftCard.laneId).toBe(unselectedLaneId)
  })

  it('只有一路通过：选择阶段另一路的草稿可继续，通过的一路标 best；确认后另一路只能看和丢弃（BR-10）', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'race', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await waitFor(async () => {
      const p = await store.get(projectId)
      return p?.race?.lanes.every((l) => l.status === 'waiting') ?? false
    })
    const p1 = await store.get(projectId)
    const lanes = p1?.race?.lanes ?? []
    // 第一路：c2 没通过 → 进草稿
    await pipeline.submitVerification(projectId, {
      runId: lanes[0]?.id ?? '',
      rendered: true,
      errors: [],
      results: [
        { criterion: 'c1', kind: 'interaction', passed: true, error: '' },
        { criterion: 'c2', kind: 'persistence', passed: false, error: '刷新后不在' },
      ],
    })
    await waitFor(async () => {
      const p = await store.get(projectId)
      return p?.race?.lanes[0]?.status === 'failed'
    })
    // 第二路：全部通过
    await pipeline.submitVerification(projectId, {
      runId: lanes[1]?.id ?? '',
      rendered: true,
      errors: [],
      results: passingResults([
        { criterion: 'c1', kind: 'interaction' },
        { criterion: 'c2', kind: 'persistence' },
      ]),
    })
    await settled
    const p = await store.get(projectId)
    expect(p?.race?.status).toBe('choosing')
    const passedLane = p?.race?.lanes.find((l) => l.status === 'passed')
    expect(passedLane?.best).toBe(true)
    const failedLane = p?.race?.lanes.find((l) => l.status === 'failed')
    expect(failedLane?.draftId).not.toBeNull()
    const draftCard = [...(p?.cards ?? [])].find((c) => c.kind === 'draft' && c.laneId === failedLane?.id)
    expect(draftCard && draftCard.kind === 'draft' && draftCard.status).toBe('continuable')
    // 每一路一张验证卡片，状态跟着结果走
    expect((p?.cards ?? []).filter((c) => c.kind === 'verification').map((c) => c.status).sort()).toEqual(['done', 'failed'])
    expect((p?.cards ?? []).filter((c) => c.kind === 'verification')).toHaveLength(2)

    // 确认选择之后：另一路的草稿改成只能看和丢弃；选中一路的过程回到对话流，另一路的草稿卡片排在最后
    if (!passedLane) throw new Error('缺少通过的一路')
    const settled2 = tracker.waitNext()
    await pipeline.selectLane(projectId, passedLane.id)
    await pipeline.confirmRace(projectId)
    await settled2
    const done = await store.get(projectId)
    expect(done?.race).toBeNull()
    expect(done?.versions).toHaveLength(1)
    expect(done?.drafts).toHaveLength(1)
    expect(done?.drafts[0]?.reason).toBe('raceUnselected')
    expect(done?.drafts[0]?.continuable).toBe(false)
    const last = done?.cards.at(-1)
    expect(last?.kind === 'draft' && last.status).toBe('viewOnly')
    const kinds = (done?.cards ?? []).map((c) => c.kind)
    const versionIndex = kinds.lastIndexOf('version')
    const chosenActivity = (done?.cards ?? []).find((c) => !c.laneId && c.kind === 'activity')
    expect(chosenActivity).toBeDefined()
    expect(done?.cards.indexOf(chosenActivity!)).toBeLessThan(versionIndex)
    expect((done?.cards ?? []).filter((c) => c.laneId && c.kind !== 'draft').every((c) => c.laneId === failedLane?.id)).toBe(true)
  })

  it('两路都没通过：nonePassed，回到工作区', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'race', kind: 'first' })
    let settled = tracker.waitNext()
    await pipeline.start(projectId)
    await waitFor(async () => {
      const p = await store.get(projectId)
      return p?.race?.lanes.every((l) => l.status === 'waiting') ?? false
    })
    const p1 = await store.get(projectId)
    for (const lane of p1?.race?.lanes ?? []) {
      await pipeline.submitVerification(projectId, {
        runId: lane.id,
        rendered: false,
        errors: ['页面崩了'],
        results: [],
      })
    }
    await settled
    let p = await store.get(projectId)
    expect(p?.race?.status).toBe('nonePassed')
    expect(p?.drafts.filter((d) => d.reason === 'verification')).toHaveLength(2)
    settled = tracker.waitNext()
    await pipeline.dismissRace(projectId)
    await settled
    p = await store.get(projectId)
    expect(p?.race).toBeNull()
    expect(p?.versions).toHaveLength(0)
  })

  it('赛马中途停止：两路各留一份可以继续的草稿', async () => {
    const { store, pipeline, gw, tracker } = await setup({
      spec: SPEC_JSON,
      plan: () => ({ hang: true }),
    })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'race', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(() => gw.callsOf.plan === 2)
    await pipeline.stop(projectId)
    await settled
    await done.catch(() => undefined)
    const p = await store.get(projectId)
    expect(p?.race).toBeNull()
    const drafts = p?.drafts.filter((d) => d.reason === 'raceStopped') ?? []
    expect(drafts).toHaveLength(2)
    expect(drafts.every((d) => d.continuable)).toBe(true)
    const draftCards = (p?.cards ?? []).filter((c) => c.kind === 'draft' && c.reason === 'raceStopped')
    expect(draftCards.every((c) => c.kind === 'draft' && c.status === 'continuable' && c.laneId)).toBe(true)
  })
})

describe('流水线：计划赛马（ADR-0028）', () => {
  it('问答共用 → 两份计划并排（不标 best）→ 选一份升主 → 实施问答选单路 → Version 1', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, { limits: { verifyStepWaitMs: 5_000 } })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan-race', kind: 'first' })
    tracker.waitNext()
    await pipeline.start(projectId)
    // 规格与问题一起出；问答共用（只出一次规格）
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'question')
    expect(gw.callsOf.spec).toBe(1)
    const p0 = await store.get(projectId)
    const q = p0?.cards.find((c) => c.kind === 'question')
    if (!q || q.kind !== 'question') throw new Error('缺少问题卡')
    await pipeline.answer(projectId, q.id, q.options[0]?.id ?? null)

    // 两路并行各出一份计划 → choosing，计划没有可验证的结果，不标 best
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'choosing')
    const p1 = await store.get(projectId)
    expect(p1?.race?.stage).toBe('plans')
    expect(p1?.race?.lanes.every((l) => l.status === 'passed' && !l.best)).toBe(true)
    expect(gw.callsOf.plan).toBe(2)
    const planCards = (p1?.cards ?? []).filter((c) => c.kind === 'plan')
    expect(planCards).toHaveLength(2)
    expect(planCards.every((c) => c.laneId !== undefined)).toBe(true)

    // 选中第一份并确认：升为主计划（去 lane 标记），未选一份的卡片退到末尾；平台合成"怎么实施？"
    const lane0 = p1?.race?.lanes[0]
    if (!lane0) throw new Error('缺少第一路')
    await pipeline.selectLane(projectId, lane0.id)
    await pipeline.confirmRace(projectId)
    const p2 = await store.get(projectId)
    expect(p2?.race).toBeNull()
    expect(p2?.run?.waitingFor).toBe('question')
    expect(p2?.run?.step).toBe(4)
    const implQ = [...(p2?.cards ?? [])].reverse().find((c) => c.kind === 'question' && c.purpose === 'impl-choice')
    if (!implQ || implQ.kind !== 'question') throw new Error('缺少实施问答卡')
    expect(implQ.options.map((o) => o.id)).toEqual(['single', 'double'])
    const promoted = (p2?.cards ?? []).find((c) => c.kind === 'plan' && !c.laneId)
    expect(promoted).toBeDefined()
    const unselected = (p2?.cards ?? []).filter((c) => c.laneId !== undefined)
    expect(unselected.every((c) => c.kind !== 'draft')).toBe(true) // 计划不是生成物，不进草稿区

    // 选单路：接着第 4 步跑完，不再有第三次计划调用
    await pipeline.answer(projectId, implQ.id, 'single')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.callsOf.plan).toBe(2)
    expect(gw.callsOf.code).toBe(1)
    const settledEnd = tracker.waitNext()
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settledEnd
    const done = await store.get(projectId)
    expect(done?.versions).toHaveLength(1)
    expect(done?.run).toBeNull()
  })

  it('实施问答选两路：以选中计划建赛马，两路从第 4 步起跑，不重新规划', async () => {
    const filesA = GOOD_FILES_ARRAY
    const filesB = [...filesA, { path: 'src/extra.js', content: '// more' }]
    const { store, pipeline, gw, tracker } = await setup(
      { spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: (nth) => JSON.stringify({ files: nth === 0 ? filesA : filesB }) },
      { limits: { verifyStepWaitMs: 5_000 } },
    )
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan-race', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'question')
    const p0 = await store.get(projectId)
    const q = p0?.cards.find((c) => c.kind === 'question')
    if (!q || q.kind !== 'question') throw new Error('缺少问题卡')
    await pipeline.answer(projectId, q.id, q.options[0]?.id ?? null)
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'choosing')
    const p1 = await store.get(projectId)
    const lane0 = p1?.race?.lanes[0]
    if (!lane0) throw new Error('缺少第一路')
    await pipeline.selectLane(projectId, lane0.id)
    await pipeline.confirmRace(projectId)
    const p2 = await store.get(projectId)
    const implQ = [...(p2?.cards ?? [])].reverse().find((c) => c.kind === 'question' && c.purpose === 'impl-choice')
    if (!implQ || implQ.kind !== 'question') throw new Error('缺少实施问答卡')

    await pipeline.answer(projectId, implQ.id, 'double')
    await waitFor(async () => (await store.get(projectId))?.race?.lanes.every((l) => l.status === 'waiting'))
    const p3 = await store.get(projectId)
    expect(p3?.race?.stage).toBe('build')
    // 两路从第 4 步起跑：这一事实由下面的"计划调用仍是 2"保证（起步后 step 会继续往前走，不断言它）
    expect(gw.callsOf.plan).toBe(2) // 两路共用选中的计划，没有第三次规划
    expect(gw.callsOf.code).toBe(2)

    for (const lane of p3?.race?.lanes ?? []) {
      await pipeline.submitVerification(projectId, {
        runId: lane.id,
        rendered: true,
        errors: [],
        results: passingResults([
          { criterion: 'c1', kind: 'interaction' },
          { criterion: 'c2', kind: 'persistence' },
        ]),
      })
    }
    await settled
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'choosing')
    const p4 = await store.get(projectId)
    const anyPassed = p4?.race?.lanes.find((l) => l.status === 'passed')
    if (!anyPassed) throw new Error('缺少通过的一路')
    const settled2 = tracker.waitNext()
    await pipeline.selectLane(projectId, anyPassed.id)
    await pipeline.confirmRace(projectId)
    await settled2
    const done = await store.get(projectId)
    expect(done?.versions).toHaveLength(1)
    expect(done?.race).toBeNull()
  })

  it('中途停止：两路各留一张停在计划步的草稿', async () => {
    const { store, pipeline } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: { hang: true }, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'plan-race', kind: 'first' })
    void pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'question')
    const p0 = await store.get(projectId)
    const q = p0?.cards.find((c) => c.kind === 'question')
    if (!q || q.kind !== 'question') throw new Error('缺少问题卡')
    await pipeline.answer(projectId, q.id, q.options[0]?.id ?? null)
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'racing')
    await pipeline.stop(projectId)
    await waitFor(async () => (await store.get(projectId))?.race === null)
    const done = await store.get(projectId)
    const stopped = (done?.drafts ?? []).filter((d) => d.reason === 'raceStopped')
    expect(stopped).toHaveLength(2)
    expect(stopped.every((d) => d.stoppedAtStep === 3)).toBe(true)
    expect(done?.versions).toHaveLength(0)
  })
})

describe('流水线：编辑赛马（ADR-0028 B6）', () => {
  it('跟进轮赛马：变更规格共用一次判定，两路各出补丁，选一路确认出 Version 2', async () => {
    const { store, pipeline, projectId, gw } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'race', kind: 'edit' })
    await pipeline.start(projectId)
    await waitFor(async () => {
      const p = await store.get(projectId)
      return p?.race?.edit === true && p.race.lanes.every((l) => l.status === 'waiting')
    })

    let p = await store.get(projectId)
    expect(p?.run).toBeNull()
    expect(p?.versions).toHaveLength(1) // 确认之前版本不变
    const lanes = p?.race?.lanes ?? []
    expect(lanes).toHaveLength(2)
    for (const lane of lanes) {
      await pipeline.submitVerification(projectId, {
        runId: lane.id,
        rendered: true,
        errors: [],
        results: passingResults([{ criterion: 'c3', kind: 'interaction' }]),
      })
    }
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'choosing')

    await pipeline.selectLane(projectId, lanes[0]!.id)
    await pipeline.confirmRace(projectId)
    p = await store.get(projectId)
    expect(p?.race).toBeNull()
    expect(p?.versions).toHaveLength(2)
    expect(p?.versions[1]?.title).toBe('加筛选') // 版本标题取变更规格的摘要
    const html = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    expect(html).toContain("data-test='filter'")
    expect(p?.drafts.find((d) => d.reason === 'raceUnselected')).toBeDefined()
    // 判定三次：主判定出变更规格一次，两路各出各的补丁再各一次
    expect(gw.callsOf.editDecide).toBe(3)
  })

  it('跟进轮同勾：变更计划批准后两路赛马实施这次修改', async () => {
    const { store, pipeline, projectId } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'plan-race', kind: 'edit' })
    await pipeline.start(projectId) // 挂在批准上时返回

    let p = await store.get(projectId)
    expect(p?.run?.waitingFor).toBe('approval')
    const planCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    await pipeline.decide(projectId, planCard?.id ?? '', 'approve')
    await waitFor(async () => {
      const q = await store.get(projectId)
      return q?.race?.edit === true && q.race.lanes.every((l) => l.status === 'waiting')
    })

    p = await store.get(projectId)
    const lanes = p?.race?.lanes ?? []
    for (const lane of lanes) {
      await pipeline.submitVerification(projectId, {
        runId: lane.id,
        rendered: true,
        errors: [],
        results: passingResults([{ criterion: 'c3', kind: 'interaction' }]),
      })
    }
    await waitFor(async () => (await store.get(projectId))?.race?.status === 'choosing')
    await pipeline.selectLane(projectId, lanes[0]!.id)
    await pipeline.confirmRace(projectId)
    const after = await store.get(projectId)
    expect(after?.versions).toHaveLength(2)
    const planNow = [...(after?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    expect(planNow && planNow.kind === 'plan' && planNow.status).toBe('approved')
  })
})

describe('流水线：草稿保留上限（BR-13）', () => {
  it('超出上限时最旧的一份自动丢弃，卡片留一行说明', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, { limits: { draftsKept: 2 } })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    for (let i = 0; i < 3; i++) {
      const settled = tracker.waitNext()
      await addRun(store, projectId, { text: `第 ${i + 1} 次超时`, mode: 'build', kind: 'edit', deadlineInMs: -1 })
      await pipeline.start(projectId)
      await settled
    }
    const p = await store.get(projectId)
    expect(p?.drafts.filter((d) => d.status === 'open')).toHaveLength(2)
    const discarded = p?.drafts.filter((d) => d.status === 'discarded') ?? []
    expect(discarded).toHaveLength(1)
    const card = [...(p?.cards ?? [])].find((c) => c.kind === 'draft' && c.draftId === discarded[0]?.id)
    expect(card && card.kind === 'draft' && card.failedItems.join(' ')).toContain('系统已清理')
  })
})

describe('流水线：模型不可用切演示模式（不变量 6）', () => {
  const scenariosReady = existsSync(new URL('../../server/agent/demo/scenarios.ts', import.meta.url))

  it.skipIf(!scenariosReady)('大脑抛 ModelError 时出说明卡片并按场景记录走完，内容带演示标记', async () => {
    const mod = (await import('../../server/agent/demo/scenarios')) as typeof import('../../server/agent/demo/scenarios')
    const text = '做一个待办清单：能添加、勾选完成、删除，刷新后数据还在'
    const scenario = mod.matchScenario(text) ?? mod.scenarios.find((s) => s.race) ?? mod.scenarios[0]
    const { store, pipeline, tracker } = await setup({
      spec: () => ({ error: new ModelError('rate-limit', 'too many requests') }),
    })
    const { projectId } = await startRun(store, { text, mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(
      async () => (await store.get(projectId))?.run?.waitingFor === 'verification',
      8000,
    )
    const mid = await store.get(projectId)
    expect(mid?.run?.source).toBe('demo')
    const notice = (mid?.cards ?? []).find((c) => c.kind === 'notice' && c.tone === 'warning')
    expect(notice && notice.kind === 'notice' && notice.text).toContain('演示')
    const specCard = (mid?.cards ?? []).find((c) => c.kind === 'spec')
    expect(specCard && specCard.kind === 'spec' && specCard.source).toBe('demo')
    const report: VerificationReport = {
      runId: mid?.run?.id ?? '',
      rendered: true,
      errors: [],
      results: scenario.verification.checks.map((c) => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' })),
    }
    await pipeline.submitVerification(projectId, report)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.versions[0]?.source).toBe('demo')
    expect(p?.cards.every((c) => c.source === 'demo' || c.kind === 'user')).toBe(true)
  })

  it.skipIf(!scenariosReady)('Plan 模式下模型不可用：回答后直接出计划、批准后直接构建，不重复出规格与问题', async () => {
    const mod = (await import('../../server/agent/demo/scenarios')) as typeof import('../../server/agent/demo/scenarios')
    const text = '做一个待办清单：能添加、勾选完成、删除，刷新后数据还在'
    const scenario = mod.matchScenario(text) ?? mod.scenarios.find((s) => s.race) ?? mod.scenarios[0]
    const { store, pipeline, gw, tracker } = await setup({
      spec: () => ({ error: new ModelError('key-invalid', 'invalid api key') }),
    })
    const { projectId } = await startRun(store, { text, mode: 'plan', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'question', 8000)
    let p = await store.get(projectId)
    expect(p?.run?.source).toBe('demo')
    const questionCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'question')
    if (!questionCard || questionCard.kind !== 'question') throw new Error('缺少问题卡片')
    const specCalls = gw.callsOf.spec

    await pipeline.answer(projectId, questionCard.id, questionCard.options[0]?.id ?? null)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'approval', 8000)
    p = await store.get(projectId)
    expect(p?.cards.filter((c) => c.kind === 'spec')).toHaveLength(1)
    expect(p?.cards.filter((c) => c.kind === 'question')).toHaveLength(1)
    expect(p?.cards.filter((c) => c.kind === 'plan')).toHaveLength(1)

    const planCard = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'plan')
    if (!planCard || planCard.kind !== 'plan') throw new Error('缺少计划卡片')
    await pipeline.decide(projectId, planCard.id, 'approve')
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification', 8000)
    p = await store.get(projectId)
    // 恢复运行时沿用演示大脑：没有再撞模型，也没有从头重产
    expect(gw.callsOf.spec).toBe(specCalls)
    expect(p?.cards.filter((c) => c.kind === 'spec')).toHaveLength(1)
    expect(p?.cards.filter((c) => c.kind === 'plan')).toHaveLength(1)
    expect(p?.cards.filter((c) => c.kind === 'activity').length).toBeGreaterThan(0)

    await submitVerification(
      store,
      pipeline,
      projectId,
      scenario.verification.checks.map((c) => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' })),
    )
    await settled
    await done
    expect((await store.get(projectId))?.versions).toHaveLength(1)
  })

  it.skipIf(!scenariosReady)('演示模式下从草稿继续：用的是草稿记下的原始需求，不会落到别的场景', async () => {
    const { store, pipeline, tracker } = await setup({
      spec: () => ({ error: new ModelError('key-invalid', 'invalid api key') }),
    })
    const text = '做一个番茄计时器：25 分钟倒计时，可以开始、暂停、重置，记下今天完成了几个'
    const { projectId } = await startRun(store, { text, mode: 'build', kind: 'first' })
    // 第一次运行：行为验证不通过 → 可继续的草稿
    let settled = tracker.waitNext()
    const firstDone = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification', 8000)
    const first = await store.get(projectId)
    const firstRunId = first?.run?.id ?? ''
    const plan = first?.run?.verificationPlan?.checks ?? []
    await pipeline.submitVerification(projectId, {
      runId: firstRunId,
      rendered: true,
      errors: [],
      results: plan.map((c) => ({ criterion: c.criterion, kind: c.kind, passed: false, error: '故意不通过' })),
    })
    await settled
    await firstDone
    const drafted = await store.get(projectId)
    const draft = drafted?.drafts[0]
    expect(draft?.reason).toBe('verification')
    expect(draft?.continuable).toBe(true)
    expect(draft?.messageText).toBe(text)

    // 从草稿继续（平台层会放一张写着"从草稿继续"的用户卡片）：产物仍是番茄计时器，不是演示大脑的兜底场景
    settled = tracker.waitNext()
    await addRun(store, projectId, { text: '从草稿继续', mode: 'build', kind: 'continue', fromDraftId: draft?.id ?? null })
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification', 8000)
    const second = await store.get(projectId)
    expect(second?.run?.id).not.toBe(firstRunId)
    const html = await store.readArtifact(`r:${second?.run?.id ?? ''}`)
    // 产物是 react 清单（ADR-0031）：按文件文本核对，番茄计时器的开始按钮在 App.jsx 里
    const parsedDraft = JSON.parse(html ?? '') as { files: Record<string, string> }
    expect(parsedDraft.files['src/App.jsx']).toContain('data-test="start"')
    await pipeline.submitVerification(projectId, {
      runId: second?.run?.id ?? '',
      rendered: true,
      errors: [],
      results: (second?.run?.verificationPlan?.checks ?? []).map((c) => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' })),
    })
    await settled
    await done
    const finished = await store.get(projectId)
    expect(finished?.versions).toHaveLength(1)
    expect(finished?.drafts[0]?.status).toBe('continued')
  })
})

describe('流水线：守卫', () => {
  it('重复 start 不会开出两个执行体', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = Promise.all([pipeline.start(projectId), pipeline.start(projectId), pipeline.start(projectId)])
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.calls.length).toBe(3) // 只有一次运行的调用
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    expect((await store.get(projectId))?.versions.length).toBe(1)
  })

  it('submitVerification 在没有等待时抛冲突', async () => {
    const { store, pipeline } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    await expect(pipeline.submitVerification(projectId, { runId: 'nope', rendered: true, errors: [], results: [] })).rejects.toThrow()
    void store
  })
})

describe('流水线：react 多文件工程（ADR-0031）', () => {
  const REACT_FILES_JSON = JSON.stringify({
    files: [
      { path: 'index.html', content: '<!doctype html>\n<html>\n<head><meta charset="utf-8"><title>t</title></head>\n<body><div id="root"></div></body>\n</html>' },
      { path: 'src/main.jsx', content: "import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')).render(<App />);" },
      { path: 'src/App.jsx', content: "import React from 'react';\nexport default function App(){ return <div data-test='app'><span data-test='out'>v</span></div> }" },
    ],
  })

  it('首次生成：模型回 JSON 文件清单 → 落库为 react 产物，卡片按文件数汇报，预览读出来是装配后的 HTML', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: REACT_FILES_JSON })
    const { projectId } = await startRun(store, { text: '做一个 React 计数器', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    const raw = await store.readArtifact(`v:${p?.versions[0]?.id}`)
    expect(raw?.startsWith('{"kind":"react"')).toBe(true)
    // 生成卡片按 react 工程汇报
    const genCard = p?.cards.filter((c) => c.kind === 'activity').find((c) => c.items.join(' ').includes('React 工程'))
    expect(genCard).toBeTruthy()
    expect(gw.callsOf.code).toBe(1)
  })

  it('跟进补丁带 path：精确改到指定文件 → Version 2；命中不了按原方式进草稿', async () => {
    const CHANGE_JSON = JSON.stringify({
      kind: 'change',
      summary: '加一个标题',
      changes: ['App.jsx 里加 h1'],
      criteria: ['页面显示标题'],
      verification: { checks: [{ criterion: 'c1', kind: 'interaction', steps: [{ type: 'expect', selector: '[data-test=app]' }] }] },
    })
    const PATCH_JSON = JSON.stringify({
      patch: [{ path: 'src/App.jsx', find: "return <div data-test='app'><span data-test='out'>v</span></div>", replace: "return <div data-test='app'><h1>标题</h1><span data-test='out'>v</span></div>" }],
    })
    const { store, pipeline, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: REACT_FILES_JSON,
      editDecide: CHANGE_JSON,
      patch: PATCH_JSON,
    })
    const { projectId } = await startRun(store, { text: '做一个 React 计数器', mode: 'build', kind: 'first' })
    let settled = tracker.waitNext()
    const done1 = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done1

    await addRun(store, projectId, { text: '加一个标题', mode: 'build', kind: 'edit' })
    settled = tracker.waitNext()
    const done2 = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done2

    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(2)
    const raw = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    const parsed = JSON.parse(raw ?? '')
    expect(parsed.files['src/App.jsx']).toContain('<h1>标题</h1>')
    expect(parsed.files['src/App.jsx']).not.toContain("return <div data-test='app'><span")
    // 其余文件原样（只改要改的）
    expect(parsed.files['src/main.jsx']).toContain("createRoot")
  })
})

describe('流水线：服务端无头验证沙箱（ADR-0032）', () => {
  function fakeVerifyRunner(
    behavior: (target: { projectId: string; runId: string; artifactRef: string }) => Promise<VerificationReport>,
  ) {
    const calls: { projectId: string; runId: string; artifactRef: string; criteria: string[] }[] = []
    const runner: import('../../server/verify/runner').VerifyRunner = {
      available: () => true,
      execute: async (t) => {
        calls.push({ projectId: t.projectId, runId: t.runId, artifactRef: t.artifactRef, criteria: t.plan.checks.map((c) => c.criterion) })
        return behavior(t)
      },
      dispose: async () => undefined,
    }
    return { runner, calls }
  }

  async function setupWithRunner(responses: Responses, runner: import('../../server/verify/runner').VerifyRunner | undefined) {
    const store = new MemStore()
    const tracker = settleTracker()
    const gw = fakeGatewayByPrompt(responses)
    const pipeline = createPipeline({
      store,
      config: testConfig(),
      gateway: gw,
      onSettled: tracker.onSettled,
      sleep: abortableSleep,
      verifyRunner: runner,
    })
    return { store, pipeline, gw, tracker }
  }

  it('runner 可用：进程内执行并出报告，不进浏览器等待；卡片标注 server、宿主标记留在运行上', async () => {
    const { runner, calls } = fakeVerifyRunner(async (t) => ({
      runId: t.runId,
      rendered: true,
      errors: [],
      results: [
        { criterion: 'c1', kind: 'interaction', passed: true, error: '' },
        { criterion: 'c2', kind: 'persistence', passed: true, error: '' },
      ],
      host: 'server',
    }))
    const { store, pipeline, tracker } = await setupWithRunner({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, runner)
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await settled
    await done

    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.run).toBeNull()
    // 收到的是这一轮运行与它的验证计划，产物指向本轮运行
    expect(calls).toHaveLength(1)
    expect(calls[0]?.projectId).toBe(projectId)
    expect(calls[0]?.criteria).toEqual(['c1', 'c2'])
    expect(calls[0]?.artifactRef).toBe(`r:${calls[0]?.runId}`)
    const card = p?.cards.find((c) => c.kind === 'verification')
    expect(card && card.kind === 'verification' && card.host).toBe('server')
  })

  it('runner 抛错：清宿主标记退回浏览器通道，人工交回结果照常收敛出版本', async () => {
    const { runner, calls } = fakeVerifyRunner(async () => {
      throw new Error('浏览器启动失败')
    })
    const { store, pipeline, tracker } = await setupWithRunner({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_FILES_JSON }, runner)
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    const done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    // 退回后宿主标记不再是 server：浏览器端可以接手
    expect((await store.get(projectId))?.run?.verifyHost).toBe('client')
    await submitVerification(store, pipeline, projectId, ALL_PASS)
    await settled
    await done
    expect(calls).toHaveLength(1)
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    const card = p?.cards.find((c) => c.kind === 'verification')
    expect(card && card.kind === 'verification' && card.host).toBe('client')
  })
})
