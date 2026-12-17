// 模型通道：所有模型调用的唯一入口，上面有并发、最小间隔、超时、重试、备用通道几层上限（ADR-0013）。
// 职责：把 OpenAI 兼容的流式对话接口包成一个 complete()；错误先分类再决定重不重试；绝不打印 Key 或 Authorization 头。
// 与 Atoms 的取舍：Atoms 的重试与降级由人工介入；这里全部自动——重试 → 备用通道 → 由流水线切演示模式。

import type { ModelStatus, ThinkingState } from '../../../shared/types/platform'
import type { Config } from '../../config'
import { CallAbortedError, ModelError, classifyHttpError, isRetryable, toModelError } from './errors'

// 合同约定从 gateway 取 ModelError；分类规则本体在 ./errors
export { ModelError, CallAbortedError } from './errors'

/** 实时思路的上报间隔与保留长度：等待期间每 500 毫秒最多写一次卡片，卡片上只留最近的一小段。 */
const THOUGHT_INTERVAL_MS = 500
const THOUGHT_TAIL_CHARS = 120

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface CompletionResult {
  content: string
  finishReason: 'stop' | 'length' | null
  channel: 'primary' | 'backup'
}

export interface CallHooks {
  /** 平台队列里前面还有几个；开始执行后报 null。 */
  onQueue(position: number | null): void
  /** 重试：第几次、下次在什么时候（ISO）。 */
  onRetry(attempt: number, nextAt: string): void
  /** 正在等模型（重试退避）：开始等时报开始时间，结束报 null。 */
  onWait(startedAt: string | null): void
  /** 模型输出时的实时情况；每次请求结束时报 null。可选：不传就不采集。 */
  onThought?(state: ThinkingState | null): void
}

export interface CallOptions {
  signal: AbortSignal
  hooks: CallHooks
  /** 这一次调用要的是 JSON：带上接口的 JSON 模式，模型不会在字符串里漏转义引号（实测 6 次里 3 次不合法 → 6 次全合法）。 */
  json?: boolean
}

export interface ModelGateway {
  status(): ModelStatus
  probe(): Promise<ModelStatus>
  complete(messages: ChatMessage[], opts: CallOptions): Promise<CompletionResult>
}

interface Waiter {
  hooks: CallHooks
  cancelled: boolean
  wake: () => void
}

interface ChannelCfg {
  name: string
  baseUrl: string
  apiKey: string
}

export interface GatewayOpts {
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
}

export function createGateway(config: Config, opts: GatewayOpts = {}): ModelGateway {
  const fetchFn = opts.fetch ?? fetch
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? defaultSleep
  const random = opts.random ?? Math.random

  const limits = config.limits
  const waiters: Waiter[] = []
  let active = 0
  let lastRequestAt = 0
  /** 探测或运行中归为 Key 失效/额度用尽的结论：缓存期内新的生成不再拿失效的 Key 去撞。 */
  let verdict: { reason: 'key-invalid' | 'quota'; at: number } | null = null
  let probing: Promise<ModelStatus> | null = null
  let cachedStatus: ModelStatus | null = null

  function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(), ms)
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t)
          reject(new CallAbortedError())
        },
        { once: true },
      )
    })
  }

  const iso = (at: number) => new Date(at).toISOString()
  const hasKey = () => config.model.apiKey.trim() !== ''
  const verdictFresh = () => verdict !== null && now() - verdict.at < limits.probeCacheSeconds * 1000

  function reindexQueue(): void {
    let position = 0
    for (const w of waiters) {
      if (w.cancelled) continue
      w.hooks.onQueue(position)
      position += 1
    }
  }

  /** 占一个并发名额；名额满时排队（先进先出），排队超时由调用方通过 sleep 实现。 */
  function acquire(hooks: CallHooks): Promise<void> {
    if (active < limits.platformConcurrency && waiters.every((w) => w.cancelled)) {
      // 把排在前面但已被取消的项清掉
      for (;;) {
        const head = waiters[0]
        if (head === undefined || !head.cancelled) break
        waiters.shift()
      }
      active += 1
      hooks.onQueue(null)
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const waiter: Waiter = { hooks, cancelled: false, wake: resolve }
      waiters.push(waiter)
      hooks.onQueue(waiters.length - 1)
    })
  }

  function releaseSlot(): void {
    active -= 1
    const idx = waiters.findIndex((w) => !w.cancelled)
    if (idx < 0) return
    const next = waiters.splice(idx, 1)[0]
    if (!next) return
    active += 1
    next.wake()
    next.hooks.onQueue(null)
    reindexQueue()
  }

  function cancelQueued(hooks: CallHooks): void {
    const idx = waiters.findIndex((w) => w.hooks === hooks && !w.cancelled)
    if (idx < 0) return
    waiters.splice(idx, 1)
    reindexQueue()
  }

  /** 任意两次请求开始之间至少 minIntervalMs。 */
  async function respectInterval(signal: AbortSignal): Promise<void> {
    const gap = limits.minIntervalMs - (now() - lastRequestAt)
    if (gap > 0) await sleep(gap, signal)
    lastRequestAt = now()
  }

  function parseRetryAfter(value: string | null): number | undefined {
    if (!value) return undefined
    const seconds = Number(value)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
    const at = Date.parse(value)
    if (Number.isFinite(at)) return Math.max(0, at - now())
    return undefined
  }

  /**
   * 一次 HTTP 请求：流式读取 SSE，拼出正文与结束原因。调用中止与调用超时都通过 controller 落地。
   * 超时按"多久没有收到新内容"算，不是整次调用的时长：这个模型的思考段也是流式输出的，每来一段就重新计时，
   * 所以只在连接真的停住时才中止，正常的长输出（思考加正文可能要好几分钟）不会被误杀；整次调用的时长由运行的总时限兜底。
   */
  async function requestOnce(
    channel: ChannelCfg,
    messages: ChatMessage[],
    signal: AbortSignal,
    timeoutSeconds: number,
    json = false,
    onThought?: CallHooks['onThought'],
  ): Promise<{ content: string; finishReason: 'stop' | 'length' | null }> {
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000)
    }
    arm()
    try {
      const body: Record<string, unknown> = {
        model: channel.name,
        messages,
        stream: true,
        max_tokens: config.model.maxOutputTokens,
      }
      if (config.model.thinking === 'enabled') {
        body.thinking = { type: 'enabled' }
        // 不传就是模型的默认档（max，深度推理）：实测同一份规格思考了约 200 秒；档位由环境变量定（ADR-0003）
        body.reasoning_effort = config.model.reasoningEffort
      }
      if (json && config.model.jsonMode) body.response_format = { type: 'json_object' }
      const res = await fetchFn(`${channel.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channel.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw classifyHttpError(res.status, text, parseRetryAfter(res.headers.get('Retry-After')))
      }
      if (!res.body) throw new ModelError('transient', '模型响应没有正文')
      return await readSse(res.body, arm, onThought)
    } catch (e) {
      if (signal.aborted) throw new CallAbortedError()
      if (e instanceof ModelError) throw e
      if (e instanceof Error && e.name === 'AbortError') throw new ModelError('transient', `模型调用超时：${timeoutSeconds} 秒内没有收到新的内容`)
      throw toModelError(e)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      // 这一次请求结束了（成功、失败、重试、中止都算）：卡片上不留过期的思路
      onThought?.(null)
    }
  }

  async function readSse(
    stream: ReadableStream<Uint8Array>,
    onChunk: () => void,
    onThought?: CallHooks['onThought'],
  ): Promise<{ content: string; finishReason: 'stop' | 'length' | null }> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let finish: 'stop' | 'length' | null = null
    // 实时思路：思考流只用于上报，不拼进正文——回复与不采集时逐字相同；到钩子最多每 500 毫秒报一次
    let phase: ThinkingState['phase'] = 'reasoning'
    let tail = ''
    let lastReportAt = -Infinity
    const report = (force = false) => {
      if (!onThought || (!force && now() - lastReportAt < THOUGHT_INTERVAL_MS)) return
      lastReportAt = now()
      onThought({ phase, tail, chars: content.length })
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      onChunk()
      buffer += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') continue
        try {
          const chunk = JSON.parse(payload) as {
            choices?: {
              delta?: { content?: string; reasoning_content?: string; reasoning?: string }
              finish_reason?: string
            }[]
          }
          const choice = chunk.choices?.[0]
          const delta = choice?.delta
          if (typeof delta?.content === 'string' && delta.content) {
            content += delta.content
            // 收到第一段正文就从"思考"换到"写出"，并且立刻报一次，不等节流
            const first = phase === 'reasoning'
            phase = 'writing'
            report(first)
          }
          const thought = delta?.reasoning_content ?? delta?.reasoning
          if (typeof thought === 'string' && thought) {
            tail = (tail + thought).slice(-THOUGHT_TAIL_CHARS)
            report()
          }
          if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'length') {
            finish = choice.finish_reason
          }
        } catch {
          // 单行解析失败就跳过；正文是否完整由构建层检查兜底
        }
      }
    }
    return { content, finishReason: finish }
  }

  function backoffMs(attempt: number): number {
    const base = 1000 * 2 ** attempt
    return Math.round(base * (0.8 + random() * 0.4))
  }

  /** 单个通道上的完整流程：限流与瞬时错误按 1s/2s/4s 加抖动重试；Key 类错误不重试。 */
  async function runChannel(
    which: 'primary' | 'backup',
    channel: ChannelCfg,
    messages: ChatMessage[],
    signal: AbortSignal,
    hooks: CallHooks,
    timeoutSeconds: number = limits.callTimeoutSeconds,
    json = false,
  ): Promise<CompletionResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        await respectInterval(signal)
        const { content, finishReason } = await requestOnce(channel, messages, signal, timeoutSeconds, json, hooks.onThought)
        return { content, finishReason, channel: which }
      } catch (e) {
        if (signal.aborted) throw e
        const err = toModelError(e)
        if (!isRetryable(err.category) || attempt >= limits.retries) throw err
        const delay = err.retryAfterMs ?? backoffMs(attempt)
        hooks.onRetry(attempt + 1, iso(now() + delay))
        hooks.onWait(iso(now()))
        await sleep(delay, signal)
        hooks.onWait(null)
      }
    }
  }

  function noteFailure(err: ModelError): void {
    if (err.category === 'key-invalid' || err.category === 'quota') {
      verdict = { reason: err.category, at: now() }
    }
  }

  async function complete(
    messages: ChatMessage[],
    opts: CallOptions,
  ): Promise<CompletionResult> {
    const { signal, hooks, json = false } = opts
    if (!hasKey()) throw new ModelError('config', '没有配置模型 Key')
    const v = verdict
    if (v !== null && now() - v.at < limits.probeCacheSeconds * 1000) {
      throw new ModelError(v.reason, `模型不可用（${v.reason}），结论仍在缓存期内`)
    }

    const acquired = acquire(hooks)
    const queueTimeout = sleep(limits.queueWaitSeconds * 1000, signal).then(() => {
      cancelQueued(hooks)
      throw new ModelError('queue-timeout', '排队等待超时，还没有开始调用')
    })
    try {
      await Promise.race([acquired, queueTimeout])
    } catch (e) {
      cancelQueued(hooks)
      throw e
    }

    try {
      try {
        return await runChannel('primary', config.model, messages, signal, hooks, undefined, json)
      } catch (e) {
        if (signal.aborted) throw e
        const err = toModelError(e)
        if (err.category === 'queue-timeout') throw err
        noteFailure(err)
        const backup = config.model.backup
        if (!backup) throw err
        return await runChannel(
          'backup',
          { name: backup.name, baseUrl: backup.baseUrl, apiKey: backup.apiKey },
          messages,
          signal,
          hooks,
          undefined,
          json,
        )
      }
    } catch (e) {
      if (!signal.aborted) noteFailure(toModelError(e))
      throw e
    } finally {
      releaseSlot()
    }
  }

  async function probe(): Promise<ModelStatus> {
    if (!hasKey()) {
      cachedStatus = { status: 'demo', reason: 'no-key', checkedAt: iso(now()) }
      return cachedStatus
    }
    if (probing) return probing
    probing = (async () => {
      const controller = new AbortController()
      try {
        await requestOnce(config.model, [{ role: 'user', content: '回复 ok' }], controller.signal, limits.probeTimeoutSeconds)
        verdict = null
        cachedStatus = { status: 'ready', reason: null, checkedAt: iso(now()) }
      } catch (e) {
        const err = toModelError(e)
        if (err.category === 'key-invalid' || err.category === 'quota') {
          verdict = { reason: err.category, at: now() }
          cachedStatus = { status: 'demo', reason: err.category, checkedAt: iso(now()) }
        } else {
          cachedStatus = { status: 'demo', reason: 'upstream', checkedAt: iso(now()) }
        }
      } finally {
        probing = null
      }
      return cachedStatus ?? { status: 'demo', reason: 'upstream', checkedAt: iso(now()) }
    })()
    return probing
  }

  function status(): ModelStatus {
    if (!hasKey()) return { status: 'demo', reason: 'no-key', checkedAt: cachedStatus?.checkedAt ?? null }
    if (probing) return { status: 'checking', reason: null, checkedAt: null }
    if (cachedStatus) return cachedStatus
    return { status: 'checking', reason: null, checkedAt: null }
  }

  return { status, probe, complete }
}
