import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { VerificationReport } from '../../shared/types/platform'
import { createPipeline } from '../../server/agent/pipeline'
import { ModelError } from '../../server/agent/model/errors'
import {
  EDIT_CHANGE_JSON,
  EDIT_QUESTION_JSON,
  GOOD_HTML,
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
  }
  await pipeline.submitVerification(projectId, report)
}

const ALL_PASS = [
  { criterion: 'c1', kind: 'interaction' as const, passed: true },
  { criterion: 'c2', kind: 'persistence' as const, passed: true },
]

describe('流水线：Build 首次成功（八步走到 Version 1）', () => {
  it('卡片顺序、运行状态与产物都正确', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const html = await store.readArtifact(`v:${p?.versions[0]?.id}`)
    expect(html).toBe(GOOD_HTML)
    // 不变量 8：第 2 步之前没有代码调用——第一次调用是规格，代码调用在规格与计划之后
    expect(gw.calls.length).toBe(3)
    expect(gw.calls[0]?.[0]?.content).toContain('完成标准')
    expect(gw.callsOf.spec).toBe(1)
  })
})

describe('流水线：Plan 审批', () => {
  it('批准前没有任何要代码的调用；批准后走完', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_WITH_QUESTION_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
async function withVersion(responses: Responses) {
  const setup_ = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML, ...responses })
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
    expect(html).toContain('data-test="filter"')
    const changeSpec = [...(p?.cards ?? [])].find((c) => c.kind === 'changeSpec')
    expect(changeSpec).toBeDefined()
    const check = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'buildCheck')
    expect(check && check.kind === 'buildCheck' && check.items.find((i) => i.id === 'patch')?.passed).toBe(true)
    expect(gw.callsOf.editDecide).toBe(1)
    expect(gw.callsOf.patch).toBe(1)
  })
})

describe('流水线：构建层检查不通过时自动修复一次（ADR-0021）', () => {
  // 实测（2026-12-17）：提示词里写了不要用 localStorage，模型仍然会写；构建层检查拦下后修法是机械的
  const STORAGE_HTML = GOOD_HTML.replace(
    '<script>const x = 1</script>',
    "<script>const x = JSON.parse(localStorage.getItem('k') || '[]')</script>",
  )
  const FIX_STORAGE_PATCH = JSON.stringify({
    patch: [{ find: "JSON.parse(localStorage.getItem('k') || '[]')", replace: "JSON.parse('[]')" }],
  })
  const kinds = (p: { cards: { kind: string; status?: string }[] }) => p.cards.map((c) => `${c.kind}${c.status === 'failed' ? '(failed)' : ''}`)

  it('首次生成：检查不通过 → 出"自动修复"卡片 → 再查通过 → Version 1 里是修好的内容', async () => {
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_HTML, repair: FIX_STORAGE_PATCH })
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
    expect(repairCard?.items.join(' ')).toContain('数据经存储桥存取')
    const checks = p?.cards.filter((c) => c.kind === 'buildCheck')
    expect(checks?.[1]?.status).toBe('done')
    const html = await store.readArtifact(`v:${p?.versions[0]?.id}`)
    expect(html).not.toContain('localStorage')
    expect(gw.callsOf.code).toBe(1)
    expect(gw.callsOf.repair).toBe(1)
  })

  it('修复的补丁命中不了：按原来的方式进草稿，原因 buildCheck、写原来的未通过项', async () => {
    const noHit = JSON.stringify({ patch: [{ find: '<找不到的一段>', replace: 'x' }] })
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_HTML, repair: noHit })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('数据经存储桥存取')
    expect(p?.cards.filter((c) => c.kind === 'buildCheck')).toHaveLength(1)
    expect(gw.callsOf.repair).toBe(1)
  })

  it('修完仍不通过：只修一次，第二张检查卡片不通过，进草稿', async () => {
    const notFixing = JSON.stringify({ patch: [{ find: '<div data-test="out">v</div>', replace: '<div data-test="out">v2</div>' }] })
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_HTML, repair: notFixing })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(0)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.cards.filter((c) => c.kind === 'buildCheck').map((c) => c.status)).toEqual(['failed', 'failed'])
    expect(gw.callsOf.repair).toBe(1)
  })

  it('修复返回的内容不是补丁：按没修成处理，草稿里仍是原来的未通过项', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: STORAGE_HTML, repair: '这不是补丁' })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('数据经存储桥存取')
  })

  it('追加修改：补丁漏了验证项要用的定位名 → 自动修复补上 → Version 2', async () => {
    const patchWithoutFilter = JSON.stringify({
      patch: [{ find: '<body data-test="app">', replace: '<body data-test="app"><div>筛选</div>' }],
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
    expect(html).toContain('data-test="filter"')
    expect(gw.callsOf.repair).toBe(1)
  })

  it('追加修改：修复只能用补丁，整份重写不接受（不变量 5）', async () => {
    const patchWithoutFilter = JSON.stringify({
      patch: [{ find: '<body data-test="app">', replace: '<body data-test="app"><div>筛选</div>' }],
    })
    const { store, pipeline, tracker, projectId } = await withVersion({
      editDecide: EDIT_CHANGE_JSON,
      patch: patchWithoutFilter,
      repair: GOOD_HTML.replace('<div data-test="out">', '<div data-test="filter">筛选</div><div data-test="out">'),
    })
    await addRun(store, projectId, { text: '加一个筛选', mode: 'build', kind: 'edit' })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.versions).toHaveLength(1)
    expect(p?.drafts[0]?.reason).toBe('buildCheck')
    expect(p?.drafts[0]?.failedItems.join(' ')).toContain('filter')
  })
})

const FIX_FILTER_PATCH = JSON.stringify({
  patch: [{ find: '<div>筛选</div>', replace: '<div data-test="filter">筛选</div>' }],
})

describe('流水线：失败进草稿，不覆盖版本（不变量 2）', () => {
  it('构建层检查不通过：原因 buildCheck，版本数不变', async () => {
    const badHtml = GOOD_HTML.replace('</body>', '<img src="https://example.com/a.png"></body>')
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: badHtml })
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
    const badPatch = JSON.stringify({ patch: [{ find: '<不存在的串>', replace: 'x' }] })
    const { store, pipeline, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_HTML,
      editDecide: EDIT_CHANGE_JSON,
      patch: badPatch,
    })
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML }, { limits: { callsFirst: 2 } })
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first', deadlineInMs: -1 })
    const settled = tracker.waitNext()
    await pipeline.start(projectId)
    await settled
    const p = await store.get(projectId)
    expect(p?.drafts[0]?.reason).toBe('timeout')
  })

  it('验证等不到浏览器：等到时间上限 → timeout', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML, repair: PATCH_JSON })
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
      patch: [{ find: '<div data-test="filter">筛选</div>', replace: '<div data-test="filter">筛选（点"全部"显示所有）</div>' }],
    })
    const { store, pipeline, projectId, tracker, gw } = await withVersion({ editDecide: EDIT_CHANGE_JSON, patch: PATCH_JSON, repair })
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
    expect(draftHtml).toContain('data-test="filter"')

    // 平台层从构建步启动（停在验证或验收的草稿也从构建步开始）
    const callsBefore = gw.calls.length
    settled = tracker.waitNext()
    await addRun(store, projectId, { text: '从草稿继续', mode: 'build', kind: 'continue', fromDraftId: draft?.id ?? null, step: 4 })
    done = pipeline.start(projectId)
    await waitFor(async () => (await store.get(projectId))?.run?.waitingFor === 'verification')
    expect(gw.calls.length).toBe(callsBefore + 1) // 只有修复这一次调用
    const repairUser = gw.calls[callsBefore]?.find((m) => m.role === 'user')?.content ?? ''
    expect(repairUser).toContain('点了筛选，列表没变')
    expect(repairUser).toContain('data-test="filter"') // 底稿是草稿里的生成物；上一版里没有这个元素
    await submitVerification(store, pipeline, projectId, [{ criterion: 'c3', kind: 'interaction', passed: true }])
    await settled
    await done
    p = await store.get(projectId)
    expect(p?.versions).toHaveLength(2)
    expect(p?.versions[1]?.number).toBe(2)
    const html = await store.readArtifact(`v:${p?.versions[1]?.id}`)
    expect(html).toContain('筛选（点"全部"显示所有）')
    expect(p?.drafts.find((d) => d.id === draft?.id)?.status).toBe('continued')
  })
})

describe('流水线：赛马', () => {
  it('两路都通过 → choosing，产物更小的一路标 best，确认后成版本、另一路进 viewOnly 草稿', async () => {
    // 两路都通过验收时，完成标准数必然相同；此时比脚本错误数（同为 0），再比生成物大小
    const htmlA = GOOD_HTML
    const htmlB = GOOD_HTML.replace('</html>', '<!-- more --></html>')
    const { store, pipeline, tracker } = await setup({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: (nth) => (nth === 0 ? htmlA : htmlB),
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
    const bestHtml = await store.readArtifact(bestLane?.artifactRef ?? '')
    expect(bestHtml).toBe(htmlA)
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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

describe('流水线：草稿保留上限（BR-13）', () => {
  it('超出上限时最旧的一份自动丢弃，卡片留一行说明', async () => {
    const { store, pipeline, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML }, { limits: { draftsKept: 2 } })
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
    expect(html).toContain('data-test="start"')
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
    const { store, pipeline, gw, tracker } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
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
    const { store, pipeline } = await setup({ spec: SPEC_JSON, plan: PLAN_JSON, code: GOOD_HTML })
    const { projectId } = await startRun(store, { text: '做一个待办清单', mode: 'build', kind: 'first' })
    await expect(pipeline.submitVerification(projectId, { runId: 'nope', rendered: true, errors: [], results: [] })).rejects.toThrow()
    void store
  })
})
