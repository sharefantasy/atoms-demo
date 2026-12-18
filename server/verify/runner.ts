// 职责：行为层验证的服务端执行宿主——无头 Chromium 一次性上下文，产物经内存路由回填，存储桥进程内应答。
// 决策：ADR-0032；沙箱内部与客户端路径消费同一份产物组合（readArtifactHtml）与注入运行时，语义零重写。
// 与 Atoms 的取舍：竞品没有等价的逐条验证项受控执行；判罚环境与预览同引擎，不受用户标签页节流与存活影响。
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { VerificationPlan, VerificationReport, VerificationResult } from '../../shared/types/platform'
import { VERIFY_HOST_PAGE } from './host-page'

/** runner 对平台层的最小依赖：结构上就是 Platform 的一个子集，便于测试注入假实现。 */
export interface VerifyRunnerDeps {
  readArtifactHtml: (id: string, ref: string, mode: 'preview' | 'verify') => Promise<{ html: string } | null>
  getAppData: (id: string, key: string) => Promise<string | null>
  setAppData: (id: string, key: string, value: string) => Promise<void>
  deleteAppData: (id: string, target: { key: string } | { prefix: string }) => Promise<void>
}

export interface VerifyRunnerTarget {
  projectId: string
  runId: string
  artifactRef: string
  plan: VerificationPlan
}

export interface VerifyRunner {
  /** 浏览器二进制是否找得到（auto 模式下决定启用与否）。 */
  available(): boolean
  /** 在一次性上下文里执行一份验证计划，产出与浏览器通道同构的报告（host=server）。 */
  execute(target: VerifyRunnerTarget, signal?: AbortSignal): Promise<VerificationReport>
  dispose(): Promise<void>
}

export class RunnerUnavailableError extends Error {
  constructor(reason: string) {
    super(`服务端验证沙箱不可用：${reason}`)
  }
}

/** 浏览器发现：显式路径 → playwright 缓存里的 Chromium / headless shell → 系统安装的 Chromium/Chrome。 */
export function findVerifyBrowser(explicit: string): string | null {
  const candidates: string[] = []
  if (explicit) candidates.push(explicit)
  // playwright 的缓存目录按平台落点不同（PLAYWRIGHT_BROWSERS_PATH 可覆盖），两种布局的常见二进制都认
  const caches = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), '.cache', 'ms-playwright'), join(homedir(), 'Library', 'Caches', 'ms-playwright')].filter(
    (p): p is string => !!p,
  )
  for (const cache of caches) {
    try {
      for (const name of readdirSync(cache)) {
        if (!/^(chromium|chrome-headless-shell)/.test(name)) continue
        const rels: Array<[string, string]> = [
          ['chrome-linux', 'headless_shell'],
          ['chrome-linux', 'chrome'],
          ['chrome-linux64', 'headless_shell'],
          ['chrome-linux64', 'chrome'],
          ['chrome-mac', 'Google Chrome for Testing'],
          ['chrome-mac-arm64', 'Google Chrome for Testing'],
          ['chrome-headless-shell-mac', 'headless_shell'],
          ['chrome-headless-shell-mac-arm64', 'headless_shell'],
        ]
        for (const [dir, bin] of rels) {
          const p = join(cache, name, dir, bin)
          if (existsSync(p)) candidates.push(p)
        }
      }
    } catch {
      /* 该缓存目录不存在就看下一个 */
    }
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable')
  }
  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c
    } catch {
      /* 逐个探测，探测失败当不存在 */
    }
  }
  return null
}

/** 进程内只允许一个验证在无头内核里执行（ADR-0032：并发 1 封顶）；等待有上限，不开无限队。 */
const MAX_QUEUE_WAIT_MS = 120_000

interface VerifyOptions {
  browserPath: string
  runTimeoutMs: number
  pageTimeoutMs: number
}

export function createVerifyRunner(deps: VerifyRunnerDeps, opts: VerifyOptions): VerifyRunner {
  const executable = findVerifyBrowser(opts.browserPath)
  let browser: import('playwright-core').Browser | null = null
  let launchFailed = false
  let chain: Promise<unknown> = Promise.resolve()

  async function ensureBrowser(): Promise<import('playwright-core').Browser> {
    if (browser?.isConnected()) return browser
    if (launchFailed) throw new RunnerUnavailableError('浏览器启动已失败过，不再重试')
    const { chromium } = await import('playwright-core')
    // --no-sandbox 在这里是容器内标准做法：隔离边界是容器 + 无出网的内存路由 + 一次性上下文（ADR-0032），
    // Chromium 自带的 SUID 沙箱在无特权容器里起不来，不关反而无法启动
    const args = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--mute-audio', '--hide-scrollbars', '--disable-extensions']
    browser = await chromium.launch({ executablePath: executable ?? undefined, args, handleSIGHUP: false, handleSIGINT: false, handleSIGTERM: false })
    return browser
  }

  function scopedKey(scope: string | undefined, key: string): string {
    return scope === 'verify' ? `verify:${key}` : key
  }

  function errorText(err: unknown): string {
    const text = err instanceof Error ? err.message : String(err)
    return text.length > 200 ? text.slice(0, 200) : text
  }

  async function executeNow(target: VerifyRunnerTarget, signal?: AbortSignal): Promise<VerificationReport> {
    const bw = await ensureBrowser()
    const context = await bw.newContext({ viewport: { width: 1024, height: 768 } })
    let artifactHtml = ''
    // 内存路由：宿主页与产物从进程内回填，其余请求一律拒绝——网络隔离是结构性的，不靠配置
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'http://atoms.verify') {
        void route.abort()
        return
      }
      if (url.pathname === '/host.html') {
        void route.fulfill({ contentType: 'text/html; charset=utf-8', body: VERIFY_HOST_PAGE })
        return
      }
      if (url.pathname === '/artifact.html') {
        void route.fulfill({ contentType: 'text/html; charset=utf-8', body: artifactHtml })
        return
      }
      void route.abort()
    })
    const page = await context.newPage()

    const results: VerificationResult[] = []
    const collected = new Set<string>()
    const runWaiters = new Map<number, (outcome: { ok: boolean; error: string | null; errors: string[] }) => void>()
    let lastStorageAt = Date.now()
    let storageInFlight = 0

    await page.exposeFunction('__hostRpc', (payload: unknown) => {
      const msg = payload as { kind: string; msg: Record<string, unknown> }
      if (msg.kind === 'result') {
        const id = Number(msg.msg.id)
        const waiter = runWaiters.get(id)
        if (!waiter) return null
        runWaiters.delete(id)
        const errs = Array.isArray(msg.msg.errors) ? (msg.msg.errors as string[]) : []
        for (const e of errs) collected.add(e)
        waiter({ ok: msg.msg.ok === true, error: (msg.msg.error as string | null) ?? null, errors: errs })
        return null
      }
      // 存储桥：与客户端通道同一个前缀口径，写落在平台应用数据里，快照注入由产物组合完成
      const m = msg.msg as { atoms: 'get' | 'set' | 'del'; id: number; key: string; value?: string; scope?: string }
      const key = scopedKey(m.scope, m.key)
      storageInFlight += 1
      lastStorageAt = Date.now()
      const done = () => {
        storageInFlight -= 1
        lastStorageAt = Date.now()
      }
      if (m.atoms === 'get') {
        return deps
          .getAppData(target.projectId, key)
          .then((value) => {
            done()
            return { atoms: 'value', id: m.id, value }
          })
          .catch((err: unknown) => {
            done()
            return { atoms: 'value', id: m.id, value: null, error: errorText(err) }
          })
      }
      const op: Promise<void> = m.atoms === 'set' ? deps.setAppData(target.projectId, key, m.value ?? '') : deps.deleteAppData(target.projectId, { key })
      return op
        .then(() => {
          done()
          return { atoms: 'saved', id: m.id, ok: true }
        })
        .catch((err: unknown) => {
          done()
          return { atoms: 'saved', id: m.id, ok: false, error: errorText(err) }
        })
    })

    // 与客户端同值的安定窗口（ADR-0018/0029 的实测口径）：桥上无在途请求且静默 200ms 视为安定
    const SETTLE_IDLE_MS = 200
    const SETTLE_MAX_MS = 2000
    const SETTLE_MAX_BUSY_MS = 12000
    async function settleAfterReady(strict = false): Promise<void> {
      const start = Date.now()
      lastStorageAt = Date.now()
      for (;;) {
        if (signal?.aborted) throw new Error('已停止')
        const idleFor = Date.now() - lastStorageAt
        if (idleFor >= SETTLE_IDLE_MS && storageInFlight === 0) return
        const cap = strict && storageInFlight > 0 ? SETTLE_MAX_BUSY_MS : SETTLE_MAX_MS
        if (Date.now() - start >= cap) return
        await new Promise((resolve) => setTimeout(resolve, Math.min(100, Math.max(SETTLE_IDLE_MS - idleFor, 20))))
      }
    }

    async function loadUntilReady(): Promise<boolean> {
      if (signal?.aborted) throw new Error('已停止')
      const found = await deps.readArtifactHtml(target.projectId, target.artifactRef, 'verify')
      if (!found) throw new Error('产物不存在，无法装载验证')
      artifactHtml = found.html
      if (page.url() !== 'http://atoms.verify/host.html') await page.goto('http://atoms.verify/host.html')
      else await page.evaluate(() => (globalThis as unknown as { __atomsReload: () => void }).__atomsReload())
      try {
        await page.waitForFunction(() => (globalThis as unknown as { __atomsReady?: boolean }).__atomsReady === true, null, { timeout: opts.pageTimeoutMs })
      } catch {
        return false
      }
      await settleAfterReady()
      return true
    }

    function runSteps(steps: unknown[]): Promise<{ ok: boolean; error: string | null; errors: string[] }> {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('已停止'))
          return
        }
        void page
          .evaluate((s) => (globalThis as unknown as { __atomsRun: (steps: unknown[]) => number }).__atomsRun(s), steps)
          .then((id) => {
            const timer = setTimeout(() => {
              runWaiters.delete(Number(id))
              reject(new Error(`验证动作 ${Math.round(opts.runTimeoutMs / 1000)} 秒内没有返回结果`))
            }, opts.runTimeoutMs)
            runWaiters.set(Number(id), (outcome) => {
              clearTimeout(timer)
              resolve(outcome)
            })
          })
          .catch(reject)
      })
    }

    let rendered = true
    let abort: string | null = null
    try {
      rendered = await loadUntilReady()
      for (const check of target.plan.checks) {
        if (signal?.aborted) throw new Error('已停止')
        let passed = false
        let error = ''
        try {
          if (rendered) {
            await settleAfterReady()
            await deps.deleteAppData(target.projectId, { prefix: 'verify:' })
            rendered = await loadUntilReady()
          }
          if (!rendered) {
            error = '页面没有渲染出来，无法执行验证'
          } else {
            const first = await runSteps(check.steps)
            passed = first.ok
            error = first.error ?? ''
            if (passed && check.kind === 'persistence' && check.after && check.after.length > 0) {
              await settleAfterReady(true)
              const reloaded = await loadUntilReady()
              if (!reloaded) {
                passed = false
                error = '刷新后页面没有重新渲染，无法检查数据是否还在'
              } else {
                const second = await runSteps(check.after)
                if (!second.ok) {
                  passed = false
                  error = second.error ?? ''
                }
              }
            }
          }
        } catch (err) {
          abort = errorText(err)
          results.push({ criterion: check.criterion, kind: check.kind, passed: false, error: '' })
          break
        }
        results.push({ criterion: check.criterion, kind: check.kind, passed, error })
      }
      if (abort === null && rendered && target.plan.checks.length === 0) rendered = await loadUntilReady()
      await settleAfterReady()
      await deps.deleteAppData(target.projectId, { prefix: 'verify:' })
    } finally {
      await context.close().catch(() => undefined)
    }
    if (abort !== null) {
      for (const check of target.plan.checks.slice(results.length)) {
        results.push({ criterion: check.criterion, kind: check.kind, passed: false, error: `验证在服务端沙箱里没有执行完：${abort}` })
      }
    }
    return { runId: target.runId, rendered, errors: [...collected], results, host: 'server', ...(abort === null ? {} : { aborted: true }) }
  }

  return {
    available: () => executable !== null && !launchFailed,
    execute(target, signal) {
      // 串行化（并发 1）：后来的目标排队等前一个；等待超上限直接说明，不无限堆
      const task = chain.then(
        () => executeNow(target, signal),
        () => executeNow(target, signal),
      )
      chain = task.catch(() => undefined)
      const guard = new Promise<VerificationReport>((_, reject) => {
        const timer = setTimeout(() => reject(new RunnerUnavailableError(`排队超过 ${Math.round(MAX_QUEUE_WAIT_MS / 1000)} 秒，未开始执行`)), MAX_QUEUE_WAIT_MS)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(new Error('已停止'))
          },
          { once: true },
        )
        void task.finally(() => clearTimeout(timer))
      })
      return Promise.race([task, guard])
    },
    async dispose() {
      try {
        await browser?.close()
      } catch {
        /* 关不掉就随进程退出 */
      }
      browser = null
    },
  }
}
