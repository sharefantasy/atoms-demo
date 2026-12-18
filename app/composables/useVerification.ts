// 行为层验证的驱动：找到等待验证的目标（运行或赛马一路），在隐藏沙箱里逐条独立地执行验证项并交回结果
// （每条开始前等上一条的写入落地、清掉验证数据、重新加载页面并等它安定，ADR-0018、ADR-0020）。
// 验证项来自模型写的规格，属外部输入：先用 zod 校验再执行（§7.2、AGENTS §5）。
import { z } from 'zod'
import type {
  Project,
  VerificationPlan,
  VerificationReport,
  VerificationResult,
  VerifyStep,
} from '../../shared/types/platform'
import { withBase } from '../utils/withBase'

/** 等待验证的一个目标：runId 或 laneId，加上它的产物取法与验证项。 */
export interface VerifyTarget {
  id: string
  artifactRef: string
  plan: VerificationPlan
  /** 同一轮运行里第几次等待验证（ADR-0029）：自动恢复之后会再验证一次，编号不同才算新的目标。 */
  attempt?: number
}

/** 目标的去重编号：运行编号加第几次验证。 */
function targetKey(target: VerifyTarget): string {
  return target.attempt === undefined ? target.id : `${target.id}@${target.attempt}`
}

const verifyStepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('type'), selector: z.string(), value: z.string() }),
  z.object({ type: z.literal('click'), selector: z.string() }),
  z.object({ type: z.literal('press'), selector: z.string(), key: z.string() }),
  z.object({
    type: z.literal('expect'),
    selector: z.string(),
    text: z.string().optional(),
    count: z.number().int().nonnegative().optional(),
    minCount: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal('wait'), ms: z.number() }),
])

const criterionCheckSchema = z.object({
  criterion: z.string(),
  kind: z.enum(['interaction', 'persistence']),
  steps: z.array(verifyStepSchema),
  after: z.array(verifyStepSchema).optional(),
})

export const verificationPlanSchema = z.object({ checks: z.array(criterionCheckSchema) })

/** 收集此刻需要验证的目标；验证项校验不过的目标直接跳过（不合格的计划不做执行）。
 *  verifyHost=server 的目标已由服务端无头沙箱接管（ADR-0032），浏览器端不再重复执行。 */
export function collectVerifyTargets(project: Project): VerifyTarget[] {
  const targets: VerifyTarget[] = []
  const run = project.run
  if (run && run.status === 'waiting' && run.waitingFor === 'verification' && run.artifactRef && run.verificationPlan && run.verifyHost !== 'server') {
    const parsed = verificationPlanSchema.safeParse(run.verificationPlan)
    if (parsed.success) targets.push({ id: run.id, artifactRef: run.artifactRef, plan: parsed.data, attempt: run.verifyAttempt })
  }
  for (const lane of project.race?.lanes ?? []) {
    if (lane.status === 'waiting' && lane.artifactRef && lane.verificationPlan && lane.verifyHost !== 'server') {
      const parsed = verificationPlanSchema.safeParse(lane.verificationPlan)
      if (parsed.success) targets.push({ id: lane.id, artifactRef: lane.artifactRef, plan: parsed.data })
    }
  }
  return targets
}

const READY_TIMEOUT_MS = 15000
const RUN_TIMEOUT_MS = 60000
// 页面就绪之后等它把启动时的数据读写做完（见 settleAfterReady）
const SETTLE_IDLE_MS = 200
const SETTLE_MAX_MS = 2000
// 持久化分支刷新前的等待：桥上还有在途请求时不按 2 秒硬放行，放宽到 12 秒（桥请求自己 10 秒会超时回来，
// 总有尽头）。慢页面上保存往返超过 2 秒时，抢在最后一次保存前刷新会读到旧值，行为层验证假报"刷新后数据不在"（2026-12-18 实测）
const SETTLE_MAX_BUSY_MS = 12000

type RunOutcome = { ok: boolean; error: string | null; errors: string[] }

export interface VerifierOptions {
  projectId: () => string
  getFrame: () => HTMLIFrameElement | null
  /** 验证用的产物地址（带 verify=1）。 */
  artifactUrl: (ref: string) => string
}

export interface Verifier {
  handleMessage(event: MessageEvent): void
  /** 把新目标入队；已处理与处理中的目标不会重复做。 */
  submit(targets: VerifyTarget[]): void
  dispose(): void
}

// 已完成的目标记在模块级：SPA 内组件重挂载不会重复提交同一份报告；页面刷新后自然清空。
const completedTargets = new Set<string>()

export function createVerifier(opts: VerifierOptions): Verifier {
  const inFlight = new Set<string>()
  const queue: VerifyTarget[] = []
  let pumping = false
  let disposed = false
  let loadSeq = 0
  let runSeq = 0
  let readyResolve: (() => void) | null = null
  /** 最近一次收到沙箱存储请求或回完一次请求的时刻；页面就绪时记为"此刻"。 */
  let lastStorageAt = 0
  /** 正在处理、还没回给沙箱的存储请求数。 */
  let storageInFlight = 0
  const runWaiters = new Map<number, (outcome: RunOutcome) => void>()

  const bridgeMessage = z.discriminatedUnion('atoms', [
    z.object({ atoms: z.literal('ready') }),
    z.object({
      atoms: z.literal('result'),
      id: z.number(),
      ok: z.boolean(),
      error: z.string().nullable().optional(),
      errors: z.array(z.string()).optional(),
    }),
    z.object({ atoms: z.literal('get'), id: z.number(), key: z.string(), scope: z.string().optional() }),
    z.object({ atoms: z.literal('set'), id: z.number(), key: z.string(), value: z.string().optional(), scope: z.string().optional() }),
    z.object({ atoms: z.literal('del'), id: z.number(), key: z.string(), scope: z.string().optional() }),
  ])
  type StorageMessage =
    | { atoms: 'get'; id: number; key: string; scope?: string }
    | { atoms: 'set'; id: number; key: string; value?: string; scope?: string }
    | { atoms: 'del'; id: number; key: string; scope?: string }

  const valueResponse = z.object({ value: z.string().nullable() })
  const okResponse = z.object({ ok: z.boolean() })

  function reply(kind: 'value' | 'saved', id: number, extra: Record<string, unknown>): void {
    opts.getFrame()?.contentWindow?.postMessage({ atoms: kind, id, ...extra }, '*')
  }

  function scopedKey(scope: string | undefined, key: string): string {
    return scope === 'verify' ? 'verify:' + key : key
  }

  function errorText(err: unknown): string {
    const text = err instanceof Error ? err.message : String(err)
    return text.length > 200 ? text.slice(0, 200) : text
  }

  // 验证沙箱的存储桥：验证模式的读写都落在 verify: 前缀下，结束整批清掉。
  async function bridgeStorage(msg: StorageMessage): Promise<void> {
    const key = scopedKey(msg.scope, msg.key)
    storageInFlight += 1
    lastStorageAt = Date.now()
    // 标注成 string：避开 Nitro 按现存路由收窄方法名的类型推导（接口路由由别的模块提供）
    const base: string = withBase(`/api/projects/${encodeURIComponent(opts.projectId())}/app-data`)
    try {
      if (msg.atoms === 'get') {
        const raw: unknown = await $fetch(base, { query: { key } })
        const res = valueResponse.safeParse(raw)
        if (!res.success) throw new Error('应用数据接口的响应格式不对')
        reply('value', msg.id, { value: res.data.value })
        return
      }
      if (msg.atoms === 'set') {
        const raw: unknown = await $fetch(base, { method: 'PUT', body: { key, value: msg.value ?? '' } })
        const res = okResponse.safeParse(raw)
        if (!res.success || !res.data.ok) throw new Error('写入应用数据没有成功')
        reply('saved', msg.id, { ok: true })
        return
      }
      const raw: unknown = await $fetch(base, { method: 'DELETE', query: { key } })
      const res = okResponse.safeParse(raw)
      if (!res.success || !res.data.ok) throw new Error('删除应用数据没有成功')
      reply('saved', msg.id, { ok: true })
    } catch (err) {
      // 接口失败回给沙箱处理，不抛到页面上
      if (msg.atoms === 'get') reply('value', msg.id, { value: null, error: errorText(err) })
      else reply('saved', msg.id, { ok: false, error: errorText(err) })
    } finally {
      storageInFlight -= 1
      lastStorageAt = Date.now()
    }
  }

  /** 等沙箱的 iframe 挂载（最多 2 秒）；组件卸载了就不再等。 */
  async function waitForFrame(): Promise<HTMLIFrameElement | null> {
    for (let i = 0; i < 40; i += 1) {
      const frame = opts.getFrame()
      if (frame) return frame
      if (disposed) return null
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return null
  }

  /** 加载产物并等 ready；15 秒没有 ready 视为没渲染出来。ready 之后等页面安定下来再交给验证项。 */
  async function loadUntilReady(artifactRef: string): Promise<boolean> {
    const frame = await waitForFrame()
    if (!frame) return false
    const ready = await new Promise<boolean>((resolve) => {
      // 加个递增参数，保证同一个 ref 也会真正重新加载（从干净状态开始）
      loadSeq += 1
      const base = opts.artifactUrl(artifactRef)
      frame.src = `${base}${base.includes('?') ? '&' : '?'}_t=${String(loadSeq)}`
      const timer = setTimeout(() => {
        readyResolve = null
        resolve(false)
      }, READY_TIMEOUT_MS)
      readyResolve = () => {
        clearTimeout(timer)
        resolve(true)
      }
    })
    if (ready) await settleAfterReady()
    return ready
  }

  /**
   * 等页面安定：生成的应用几乎都是"先经存储桥读出数据，再渲染或才允许操作"，ready（DOMContentLoaded）比这一步早。
   * 抢在它前面执行动作，应用会拿旧状态覆盖刚才的输入（实测：添加一条待办后列表仍是空的，就是这个时序）。
   * 清空验证数据之前也要等它：应用在动作之后自己发起的保存是异步的，验证项执行完的那一刻它可能还在路上。
   * 规则：存储桥没有未回的请求、且 200 毫秒没有新的请求，视为安定；最多等 2 秒，不用存储桥的应用只多等 200 毫秒。
   */
  async function settleAfterReady(strict = false): Promise<void> {
    const start = Date.now()
    lastStorageAt = start
    while (!disposed) {
      const idleFor = Date.now() - lastStorageAt
      if (idleFor >= SETTLE_IDLE_MS && storageInFlight === 0) return
      // 硬上限：普通等待 2 秒；strict（持久化分支刷新前）在桥上还有在途请求时放宽到 12 秒
      const cap = strict && storageInFlight > 0 ? SETTLE_MAX_BUSY_MS : SETTLE_MAX_MS
      if (Date.now() - start >= cap) return
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, Math.max(SETTLE_IDLE_MS - idleFor, 20))))
    }
  }

  /** 让沙箱执行一组动作并等 result；60 秒没有结果按失败处理（等待必须有超时）。 */
  function runSteps(steps: VerifyStep[]): Promise<RunOutcome> {
    return new Promise((resolve, reject) => {
      const frame = opts.getFrame()
      if (!frame || disposed) {
        reject(new Error('验证沙箱不可用'))
        return
      }
      runSeq += 1
      const id = runSeq
      const timer = setTimeout(() => {
        runWaiters.delete(id)
        reject(new Error('验证动作 60 秒内没有返回结果'))
      }, RUN_TIMEOUT_MS)
      runWaiters.set(id, (outcome) => {
        clearTimeout(timer)
        resolve(outcome)
      })
      frame.contentWindow?.postMessage({ atoms: 'run', id, steps }, '*')
    })
  }

  async function clearVerifyData(projectId: string): Promise<void> {
    try {
      await $fetch(withBase(`/api/projects/${encodeURIComponent(projectId)}/app-data`), { method: 'DELETE', query: { prefix: 'verify:' } })
    } catch {
      // 清理失败不阻塞验证
    }
  }

  async function runTarget(target: VerifyTarget): Promise<void> {
    const projectId = opts.projectId()
    const results: VerificationResult[] = []
    const collected = new Set<string>()
    // 每一条从干净状态开始（ADR-0018）：等上一条留下的写入落地、清掉验证数据、重新加载页面。模型写的验证项默认"页面刚打开"，
    // 各自在 steps 里准备自己要的数据；连在同一个页面上执行，前一条留下的数据会把后一条的断言判错。
    // 清空之前必须先等存储桥安定：前一条最后一次保存还没回完就清空，它可能晚于清空落到服务端，把旧数据带进下一条
    //（实测 2026-12-17：删除项因此被判不通过——列表里多了一条上一条留下的待办）。
    let rendered = true
    // 中止的原因（沙箱不可用、动作超时）：有它就不再往下执行，没执行到的验证项逐条写明，立刻交回（ADR-0029）
    let abort: string | null = null
    for (const check of target.plan.checks) {
      if (disposed) return
      let passed = false
      let error = ''
      try {
        if (rendered) {
          await settleAfterReady()
          if (disposed) return
          await clearVerifyData(projectId)
          if (disposed) return
          rendered = await loadUntilReady(target.artifactRef)
          if (disposed) return
        }
        if (!rendered) {
          results.push({ criterion: check.criterion, kind: check.kind, passed: false, error: '页面没有渲染出来，无法执行验证' })
          continue
        }
        const first = await runSteps(check.steps)
        for (const e of first.errors) collected.add(e)
        passed = first.ok
        error = first.error ?? ''
        // 持久化：操作、刷新、再检查；没有 after 就视为通过
        if (passed && check.kind === 'persistence' && check.after && check.after.length > 0) {
          // 刷新前也要等存储桥安定：最后一次点击触发的保存是异步的（经父页面走接口），
          // 抢在它落地前刷新，保存就死在半路，刷新后读到的是旧值（实测 2026-12-17：
          // 番茄钟"点两次到 2、刷新后仍是 2"因此偶发判不通过，e2e-05 / e2e-17 各中招一次；
          // 2026-12-18 再实测：慢页面上保存往返超 2 秒，硬上限放行了刷新，同一假象——strict 等在途请求收尾）
          await settleAfterReady(true)
          if (disposed) return
          const reloaded = await loadUntilReady(target.artifactRef)
          if (disposed) return
          if (!reloaded) {
            passed = false
            error = '刷新后页面没有重新渲染，无法检查数据是否还在'
          } else {
            const second = await runSteps(check.after)
            for (const e of second.errors) collected.add(e)
            if (!second.ok) {
              passed = false
              error = second.error ?? ''
            }
          }
        }
      } catch (err) {
        abort = errorText(err)
        break
      }
      results.push({ criterion: check.criterion, kind: check.kind, passed, error })
    }
    if (disposed) return
    if (abort !== null) {
      // 以前这里是静默放弃：结果不交回，服务端一直等到运行的时间上限（实测约 8 分钟）才结束
      for (const check of target.plan.checks.slice(results.length)) {
        results.push({ criterion: check.criterion, kind: check.kind, passed: false, error: `验证在页面里没有执行完：${abort}` })
      }
    }
    // 没有验证项时也要回答"能不能渲染"，不能凭空写成通过
    if (abort === null && rendered && target.plan.checks.length === 0) rendered = await loadUntilReady(target.artifactRef)
    if (disposed) return
    // 等最后一条的写入落地，再清掉这一轮的验证数据，交回结果
    await settleAfterReady()
    if (disposed) return
    await clearVerifyData(projectId)
    if (disposed) return
    const report: VerificationReport = { runId: target.id, rendered, errors: [...collected], results, ...(abort === null ? {} : { aborted: true }) }
    try {
      await $fetch(withBase(`/api/projects/${encodeURIComponent(projectId)}/verification`), { method: 'POST', body: report })
    } catch (err) {
      // 409：服务端已经不在等这一份结果（比如刷新前的那一轮已经交过），不算错误
      const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode
      if (status === 409) console.info('[verify] 服务端已不再等待这份验证结果，忽略。')
      else console.error('[verify] 验证结果提交失败，交由服务端按时间上限处理。', err)
    }
  }

  function pump(): void {
    if (pumping || disposed) return
    const next = queue.shift()
    if (!next) return
    pumping = true
    inFlight.add(targetKey(next))
    void runTarget(next)
      .catch((err) => console.error('[verify] 目标验证中断。', err))
      .finally(() => {
        inFlight.delete(targetKey(next))
        // 没跑完（组件已卸载）的目标不记完成：下次挂载会重新验证
        if (!disposed) completedTargets.add(targetKey(next))
        pumping = false
        pump()
      })
  }

  function handleMessage(event: MessageEvent): void {
    const frame = opts.getFrame()
    if (!frame || event.source !== frame.contentWindow) return
    const parsed = bridgeMessage.safeParse(event.data)
    if (!parsed.success) return
    const msg = parsed.data
    if (msg.atoms === 'ready') {
      const resolve = readyResolve
      readyResolve = null
      resolve?.()
      return
    }
    if (msg.atoms === 'result') {
      const waiter = runWaiters.get(msg.id)
      if (!waiter) return
      runWaiters.delete(msg.id)
      waiter({ ok: msg.ok, error: msg.error ?? null, errors: msg.errors ?? [] })
      return
    }
    void bridgeStorage(msg)
  }

  function submit(targets: VerifyTarget[]): void {
    if (disposed) return
    for (const target of targets) {
      const key = targetKey(target)
      if (completedTargets.has(key) || inFlight.has(key)) continue
      if (queue.some((q) => targetKey(q) === key)) continue
      queue.push(target)
    }
    pump()
  }

  function dispose(): void {
    disposed = true
    // 未完成的目标从处理中集合去掉：刷新页面后会重新验证（不变量 7）
    for (const id of [...inFlight]) inFlight.delete(id)
    queue.length = 0
  }

  return { handleMessage, submit, dispose }
}
