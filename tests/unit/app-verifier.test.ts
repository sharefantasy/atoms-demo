// 行为层验证的驱动（父页面这一侧）的单元测试：每条验证项从干净状态开始——清空数据之前先等上一条的写入落地。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVerifier } from '../../app/composables/useVerification'
import type { VerificationPlan, VerificationReport } from '../../shared/types/platform'

type Log = [event: 'get' | 'put-start' | 'put-land' | 'delete' | 'report', at: number]

// 假的沙箱与应用：设 src 相当于重新加载——应用加载时读一次数据（get），5 毫秒后页面就绪；
// 收到动作之后应用自己保存一次（set，不等它回完），随即回报"动作执行完"。
// 假的服务端按真实服务端的行为建模：一次保存还在路上时来了清空，两者可能颠倒——清空先落地、保存后落地，
// 被清掉的键又回来（实测 2026-12-17：两者相隔 0 毫秒时 40 次里有 34 次，2 毫秒 8 次，5 毫秒 1 次，10 毫秒以上 0 次）。
// 每个用例用自己的目标编号：做完的目标记在模块级，同一个编号不会再做一遍
let targetSeq = 0

function harness(plan: VerificationPlan, putMs = 30, fault: { silent?: boolean; unmountAfterReady?: boolean } = {}) {
  const log: Log[] = []
  const state = { stored: null as string | null, putsInFlight: 0, reordered: 0, gets: [] as (string | null)[], loads: 0, runAt: 0, unmountedAt: 0 }
  const reports: VerificationReport[] = []
  const fetchMock = vi.fn(async (url: string, init: { method?: string; body?: Record<string, unknown> } = {}) => {
    const method = init.method ?? 'GET'
    if (url.endsWith('/app-data')) {
      if (method === 'GET') {
        const value = state.stored
        state.gets.push(value)
        log.push(['get', Date.now()])
        return { value }
      }
      if (method === 'PUT') {
        const body = init.body as { key: string; value: string }
        state.putsInFlight += 1
        log.push(['put-start', Date.now()])
        await new Promise<void>((resolve) => setTimeout(resolve, putMs))
        state.putsInFlight -= 1
        state.stored = body.value
        log.push(['put-land', Date.now()])
        return { ok: true }
      }
      // 清空（DELETE ?prefix=verify:）：有保存还没落地时，真实服务端偶尔会先做清空
      if (state.putsInFlight > 0) state.reordered += 1
      state.stored = null
      log.push(['delete', Date.now()])
      await new Promise<void>((resolve) => setTimeout(resolve, 1))
      return { ok: true }
    }
    if (url.endsWith('/verification')) {
      reports.push(init.body as VerificationReport)
      log.push(['report', Date.now()])
      return { ok: true }
    }
    throw new Error(`没有预料到的请求 ${method} ${url}`)
  })

  let verifier!: ReturnType<typeof createVerifier>
  let appSeq = 0
  const toVerifier = (data: unknown) => ({ source: win, data }) as MessageEvent
  const win = {
    postMessage(msg: { atoms?: string; id?: number }) {
      if (msg.atoms !== 'run') return
      state.runAt = Date.now()
      setTimeout(() => {
        appSeq += 1
        verifier.handleMessage(toVerifier({ atoms: 'set', id: appSeq, key: 'todos', value: '["写周报"]', scope: 'verify' }))
      }, 2)
      // silent：沙箱收到动作后永远不回结果（卡死的应用）
      if (fault.silent) return
      setTimeout(() => verifier.handleMessage(toVerifier({ atoms: 'result', id: msg.id, ok: true, errors: [] })), 5)
    },
  }
  const frame = {
    get contentWindow() {
      return win
    },
    set src(_value: string) {
      state.loads += 1
      setTimeout(() => {
        appSeq += 1
        verifier.handleMessage(toVerifier({ atoms: 'get', id: appSeq, key: 'todos', scope: 'verify' }))
      }, 5)
      setTimeout(() => verifier.handleMessage(toVerifier({ atoms: 'ready' })), 10)
      // unmountAfterReady：页面就绪、安定下来之前，沙箱被卸载（预览被切走）
      if (fault.unmountAfterReady) {
        setTimeout(() => {
          unmounted = true
          state.unmountedAt = Date.now()
        }, 100)
      }
    },
  } as unknown as HTMLIFrameElement
  let unmounted = false

  vi.stubGlobal('$fetch', fetchMock)
  verifier = createVerifier({
    projectId: () => 'p1',
    getFrame: () => (unmounted ? null : frame),
    artifactUrl: (ref) => `/api/projects/p1/artifact?ref=${ref}&verify=1`,
  })
  const submitTarget = (target: { id: string; artifactRef: string; plan: VerificationPlan; attempt?: number }) => verifier.submit([target])
  const submit = () => submitTarget({ id: `run-${++targetSeq}`, artifactRef: 'r:run-1', plan })
  // 按 25 毫秒一步推进假时钟，直到第 after + 1 份结果交回（驱动的每一步等待都有时限，最多 70 秒）
  const settle = async (after = 0) => {
    for (let t = 0; t < 70000 && reports.length <= after; t += 25) await vi.advanceTimersByTimeAsync(25)
    if (reports.length <= after) throw new Error('70 秒内验证没有交回结果')
    return reports[reports.length - 1]!
  }
  return { state, log, reports, submit, submitTarget, settle }
}

const plan: VerificationPlan = {
  checks: [
    { criterion: '能添加', kind: 'interaction', steps: [{ type: 'wait', ms: 0 }] },
    { criterion: '能删除', kind: 'interaction', steps: [{ type: 'wait', ms: 0 }] },
  ],
}

const persistPlan: VerificationPlan = {
  checks: [
    { criterion: '刷新后还在', kind: 'persistence', steps: [{ type: 'wait', ms: 0 }], after: [{ type: 'wait', ms: 0 }] },
  ],
}

describe('行为层验证的驱动：每条从干净状态开始', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('下一条开始前，上一条留下的保存已经落地、数据已经清空', async () => {
    vi.useFakeTimers()
    const h = harness(plan)
    h.submit()
    const report = await h.settle()
    expect(h.state.reordered).toBe(0)
    expect(h.state.gets).toEqual([null, null])
    expect(h.state.loads).toBe(2)
    expect(report.results.map((r) => r.passed)).toEqual([true, true])
  })

  it('清空发生在保存落地至少 200 毫秒之后（等存储桥安定）', async () => {
    vi.useFakeTimers()
    const h = harness(plan)
    h.submit()
    await h.settle()
    const landAt = h.log.find((e) => e[0] === 'put-land')?.[1]
    const deleteAt = h.log.filter((e) => e[0] === 'delete')[1]?.[1]
    expect(landAt).toBeTypeOf('number')
    expect(deleteAt).toBeTypeOf('number')
    expect((deleteAt ?? 0) - (landAt ?? 0)).toBeGreaterThanOrEqual(200)
  })

  it('最后一条的保存落地之后才做收尾的清空，验证数据不残留', async () => {
    vi.useFakeTimers()
    const h = harness(plan)
    h.submit()
    await h.settle()
    const lastLand = h.log.map((e) => e[0]).lastIndexOf('put-land')
    const lastDelete = h.log.map((e) => e[0]).lastIndexOf('delete')
    expect(lastLand).toBeGreaterThan(-1)
    expect(lastDelete).toBeGreaterThan(lastLand)
    expect(h.state.stored).toBeNull()
  })

  it('保存迟迟不回时也不会一直等：清空最多等 2 秒', async () => {
    vi.useFakeTimers()
    const h = harness(plan, 5000)
    h.submit()
    const report = await h.settle()
    expect(report.results.map((r) => r.passed)).toEqual([true, true])
    const startAt = h.log.find((e) => e[0] === 'put-start')?.[1] ?? 0
    const deleteAt = h.log.filter((e) => e[0] === 'delete')[1]?.[1] ?? Infinity
    expect(deleteAt - startAt).toBeLessThanOrEqual(2100)
  })

  // 持久化分支的刷新也要等保存落地：动作触发的保存经父页面走接口，是异步的，
  // 抢在它前面刷新，重载读到的就是旧值（实测 2026-12-17：番茄钟"点两次到 2、
  // 刷新后仍是 2"因此偶发判不通过，e2e-05 / e2e-17 各中招一次）。
  it('持久化验证：最后一次保存落地之后才刷新，重载读到的是刚写的值', async () => {
    vi.useFakeTimers()
    const h = harness(persistPlan)
    h.submit()
    const report = await h.settle()
    expect(report.results.map((r) => r.passed)).toEqual([true])
    // 第一次 get 是清空后的初次加载（空）；第二次 get 是持久化分支触发的刷新——
    // 不等保存落地就刷新时，这里读到的是 null
    expect(h.state.gets).toEqual([null, '["写周报"]'])
    expect(h.state.loads).toBe(2)
  })

  // 2026-12-18 实测闪失：页面慢时（开着 trace 录制的端到端、后台跑着测试的真浏览器），
  // 保存的往返会超过 2 秒；安定等待的硬上限在请求还在路上时就放行刷新，
  // 重载读到旧值，行为层验证假报"刷新后数据不在"。刷新前的等待必须等到桥上没有在途请求。
  it('持久化验证：保存往返超过 2 秒的慢页面上，刷新仍等到保存落地，不读到旧值', async () => {
    vi.useFakeTimers()
    const h = harness(persistPlan, 2600)
    h.submit()
    const report = await h.settle()
    expect(report.results.map((r) => r.passed)).toEqual([true])
    expect(h.state.gets).toEqual([null, '["写周报"]'])
    expect(h.state.loads).toBe(2)
  })
})

describe('行为层验证的驱动：有始有终，重新验证会再执行（ADR-0029）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // 实测（2026-12-17）：某一步 60 秒没有返回时，浏览器端静默放弃、不交回结果，服务端一直等到运行的时间上限（约 8 分钟）
  it('动作 60 秒没有返回：立刻交回结果并标明中止，没执行到的验证项逐条写明原因', async () => {
    vi.useFakeTimers()
    const h = harness(plan, 30, { silent: true })
    h.submit()
    const report = await h.settle()
    expect(report.aborted).toBe(true)
    expect(report.results.map((r) => [r.passed, r.error])).toEqual([
      [false, '验证在页面里没有执行完：验证动作 60 秒内没有返回结果'],
      [false, '验证在页面里没有执行完：验证动作 60 秒内没有返回结果'],
    ])
    // 从动作发出到结果交回：一次 60 秒的超时加上收尾（等存储桥安定、清空），5 秒内交回；以前是空等到运行的 8 分钟上限
    const reportAt = h.log.find((e) => e[0] === 'report')?.[1] ?? 0
    expect(reportAt - h.state.runAt).toBeGreaterThanOrEqual(60000)
    expect(reportAt - h.state.runAt).toBeLessThanOrEqual(65000)
  })

  it('沙箱在执行前被卸载：同样立刻交回，不静默放弃', async () => {
    vi.useFakeTimers()
    const h = harness(plan, 30, { unmountAfterReady: true })
    h.submit()
    const report = await h.settle()
    expect(report.aborted).toBe(true)
    expect(report.results.map((r) => [r.passed, r.error])).toEqual([
      [false, '验证在页面里没有执行完：验证沙箱不可用'],
      [false, '验证在页面里没有执行完：验证沙箱不可用'],
    ])
    expect(h.reports).toHaveLength(1)
    expect(h.state.loads).toBe(1)
    // 沙箱被卸载后 5 秒内交回（DR-9）
    const reportAt = h.log.find((e) => e[0] === 'report')?.[1] ?? 0
    expect(reportAt - h.state.unmountedAt).toBeLessThanOrEqual(5000)
  })

  it('同一轮运行第二次等待验证（attempt 加一）会再执行一次；编号不变不会重做', async () => {
    vi.useFakeTimers()
    const h = harness(plan)
    const target = { id: 'run-again', artifactRef: 'r:run-1', plan }
    h.submitTarget({ ...target, attempt: 1 })
    expect((await h.settle()).runId).toBe('run-again')
    // 再交同一个编号：做过了，不重做
    h.submitTarget({ ...target, attempt: 1 })
    await vi.advanceTimersByTimeAsync(500)
    expect(h.reports).toHaveLength(1)
    // 自动恢复之后重新验证：运行编号相同、attempt 加一，再执行一次，结果仍记在这轮运行上
    h.submitTarget({ ...target, attempt: 2 })
    const second = await h.settle(1)
    expect(second.runId).toBe('run-again')
    expect(second.aborted).toBeUndefined()
    expect(h.state.loads).toBe(4)
  })
})
