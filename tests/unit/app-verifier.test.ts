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

function harness(plan: VerificationPlan, putMs = 30) {
  const log: Log[] = []
  const state = { stored: null as string | null, putsInFlight: 0, reordered: 0, gets: [] as (string | null)[], loads: 0 }
  let report: VerificationReport | null = null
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
      report = init.body as VerificationReport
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
      setTimeout(() => {
        appSeq += 1
        verifier.handleMessage(toVerifier({ atoms: 'set', id: appSeq, key: 'todos', value: '["写周报"]', scope: 'verify' }))
      }, 2)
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
    },
  } as unknown as HTMLIFrameElement

  vi.stubGlobal('$fetch', fetchMock)
  verifier = createVerifier({
    projectId: () => 'p1',
    getFrame: () => frame,
    artifactUrl: (ref) => `/api/projects/p1/artifact?ref=${ref}&verify=1`,
  })
  const submit = () => verifier.submit([{ id: `run-${++targetSeq}`, artifactRef: 'r:run-1', plan }])
  // 按 25 毫秒一步推进假时钟，直到结果交回（驱动的每一步等待都有时限，最多 70 秒）
  const settle = async () => {
    for (let t = 0; t < 70000 && report === null; t += 25) await vi.advanceTimersByTimeAsync(25)
    if (report === null) throw new Error('70 秒内验证没有交回结果')
    return report
  }
  return { state, log, submit, settle }
}

const plan: VerificationPlan = {
  checks: [
    { criterion: '能添加', kind: 'interaction', steps: [{ type: 'wait', ms: 0 }] },
    { criterion: '能删除', kind: 'interaction', steps: [{ type: 'wait', ms: 0 }] },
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
})
