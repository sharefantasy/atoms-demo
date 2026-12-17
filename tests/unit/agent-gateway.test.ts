import { describe, expect, it, vi } from 'vitest'
import type { ThinkingState } from '../../shared/types/platform'
import { createGateway } from '../../server/agent/model/gateway'
import { CallAbortedError, ModelError } from '../../server/agent/model/errors'
import { testConfig } from './agent-testkit'

const noopHooks = { onQueue: () => undefined, onRetry: () => undefined, onWait: () => undefined }

/** 一段流式回复：正文在 delta 里，思考流在 reasoning_content（alias 用来试另一个字段名 reasoning）。 */
function sse(parts: { delta?: string; reasoning?: string; alias?: string; finish?: string | null }[]): ReadableStream<Uint8Array> {
  const lines =
    parts
      .map((p) => {
        const delta = {
          ...(p.delta === undefined ? {} : { content: p.delta }),
          ...(p.reasoning === undefined ? {} : { reasoning_content: p.reasoning }),
          ...(p.alias === undefined ? {} : { reasoning: p.alias }),
        }
        return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: p.finish ?? null }] })}\n\n`
      })
      .join('') + 'data: [DONE]\n\n'
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines))
      controller.close()
    },
  })
}

function sseResponse(
  parts: { delta?: string; reasoning?: string; alias?: string; finish?: string | null }[] = [{ delta: 'ok', finish: 'stop' }],
  headers: Record<string, string> = {},
): Response {
  return new Response(sse(parts), { status: 200, headers })
}

function errorResponse(status: number, body = '', headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers })
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>

function fakeFetch(handler: Handler): typeof fetch & { calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(String(input), init ?? {})
  }) as typeof fetch & { calls: { url: string; init: RequestInit }[] }
  fn.calls = calls
  return fn
}

describe('模型通道 gateway', () => {
  it('正常调用：发流式请求，拼出正文与结束原因', async () => {
    const fetchFn = fakeFetch(() =>
      sseResponse([
        { delta: '你', finish: null },
        { delta: '好', finish: 'stop' },
      ]),
    )
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    const result = await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    expect(result).toEqual({ content: '你好', finishReason: 'stop', channel: 'primary' })
    const init = fetchFn.calls[0].init
    expect(fetchFn.calls[0].url).toBe('https://model.example/api/chat/completions')
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body.stream).toBe(true)
    expect(body.model).toBe('test-model')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key')
  })

  it('配置为 enabled 时带 thinking 字段与 reasoning_effort（档位来自环境变量，默认 low）', async () => {
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(undefined, { thinking: 'enabled', reasoningEffort: 'low' }), { fetch: fetchFn })
    await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    const body = JSON.parse(fetchFn.calls[0].init.body as string) as Record<string, unknown>
    expect(body.thinking).toEqual({ type: 'enabled' })
    // 不传就是模型的默认档 max：实测同一份规格思考约 200 秒
    expect(body.reasoning_effort).toBe('low')
  })

  it('思考关闭时不带 reasoning_effort', async () => {
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    const body = JSON.parse(fetchFn.calls[0].init.body as string) as Record<string, unknown>
    expect('thinking' in body).toBe(false)
    expect('reasoning_effort' in body).toBe(false)
  })

  it('JSON 类调用带 response_format: json_object；要 HTML 的调用不带', async () => {
    // 实测（2026-12-17）：同一条修改判定的提示词，普通调用 6 次里 3 次 JSON 不合法（字符串里的引号没转义），JSON 模式 6 次全合法
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(undefined, { jsonMode: true }), { fetch: fetchFn })
    const signal = new AbortController().signal
    await gw.complete([{ role: 'user', content: '要 JSON' }], { signal, hooks: noopHooks, json: true })
    await gw.complete([{ role: 'user', content: '要 HTML' }], { signal, hooks: noopHooks })
    const bodies = fetchFn.calls.map((c) => JSON.parse(c.init.body as string) as Record<string, unknown>)
    expect(bodies[0]?.response_format).toEqual({ type: 'json_object' })
    expect('response_format' in (bodies[1] ?? {})).toBe(false)
  })

  it('JSON 模式关掉时不带 response_format（留给不支持它的兼容服务）', async () => {
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(undefined, { jsonMode: false }), { fetch: fetchFn })
    await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks, json: true })
    const body = JSON.parse(fetchFn.calls[0]!.init.body as string) as Record<string, unknown>
    expect('response_format' in body).toBe(false)
  })

  it('超时按空闲算：一直有新内容的流不会因为总时长超过上限被中止', async () => {
    // 每 20 毫秒来一段、总共约 160 毫秒，而上限是 50 毫秒：按整次时长算会被误杀，按空闲算正常读完
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < 8; i += 1) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'a' }, finish_reason: null }] })}\n\n`))
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    const fetchFn = fakeFetch(() => new Response(stream, { status: 200 }))
    const gw = createGateway(testConfig({ callTimeoutSeconds: 0.05, retries: 0 }), { fetch: fetchFn })
    const result = await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    expect(result.content).toBe('aaaaaaaa')
  })

  it('流停下来超过上限才中止，错误说明里带等待的秒数', async () => {
    const encoder = new TextEncoder()
    const fetchFn = fakeFetch(
      (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"开"},"finish_reason":null}]}\n\n'))
              // 连接停住：只有被中止时才让读取失败
              init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true })
            },
          }),
          { status: 200 },
        ),
    )
    const gw = createGateway(testConfig({ callTimeoutSeconds: 0.05, retries: 0 }), { fetch: fetchFn })
    const started = Date.now()
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'transient',
      message: '模型调用超时：0.05 秒内没有收到新的内容',
    })
    // 第一段之后重新计时：从发出请求到中止，至少等满了上限
    expect(Date.now() - started).toBeGreaterThanOrEqual(40)
  })

  it('限流 429：按 1s/2s/4s 加抖动重试，onRetry/onWait 报告', async () => {
    const delays: number[] = []
    const retryCalls: [number, string][] = []
    const fetchFn = fakeFetch(() => errorResponse(429, 'too many requests'))
    const gw = createGateway(testConfig({ retries: 2, queueWaitSeconds: 0.001 }), {
      fetch: fetchFn,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    const promise = gw.complete([{ role: 'user', content: 'hi' }], {
      signal: new AbortController().signal,
      hooks: { onQueue: noopHooks.onQueue, onRetry: (a, n) => retryCalls.push([a, n]), onWait: noopHooks.onWait },
    })
    await expect(promise).rejects.toMatchObject({ category: 'rate-limit' })
    expect(fetchFn.calls.length).toBe(3) // 初始 + 2 次重试
    const backoffs = delays.filter((ms) => ms > 100) // 排除排队计时器的 1ms
    expect(backoffs.length).toBe(2)
    expect(backoffs[0]).toBeGreaterThanOrEqual(800)
    expect(backoffs[0]).toBeLessThanOrEqual(1200)
    expect(backoffs[1]).toBeGreaterThanOrEqual(1600)
    expect(backoffs[1]).toBeLessThanOrEqual(2400)
    expect(retryCalls.map((r) => r[0])).toEqual([1, 2])
  })

  it('Retry-After 头优先于退避', async () => {
    const delays: number[] = []
    const fetchFn = fakeFetch(() => errorResponse(429, '', { 'Retry-After': '3' }))
    const gw = createGateway(testConfig({ retries: 1, queueWaitSeconds: 0.001 }), {
      fetch: fetchFn,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'rate-limit',
    })
    expect(delays.filter((ms) => ms > 100)).toEqual([3000])
  })

  it('Key 类错误不重试：401 直接走备用通道', async () => {
    const fetchFn = fakeFetch((url) => {
      if (url.includes('backup')) return sseResponse([{ delta: 'bk', finish: 'stop' }])
      return errorResponse(401, 'bad key')
    })
    const gw = createGateway(
      testConfig(undefined, { backup: { name: 'b', baseUrl: 'https://backup.example/api', apiKey: 'bk' } }),
      { fetch: fetchFn },
    )
    const result = await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    expect(result.channel).toBe('backup')
    expect(result.content).toBe('bk')
    expect(fetchFn.calls.length).toBe(2) // 主通道一次（不重试）+ 备用一次
  })

  it('额度用尽（429 带额度关键字）归为 quota，不重试', async () => {
    const fetchFn = fakeFetch(() => errorResponse(429, '{"error":{"code":"1113","message":"quota exceeded"}}'))
    const gw = createGateway(testConfig({ retries: 3 }), { fetch: fetchFn })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'quota',
    })
    expect(fetchFn.calls.length).toBe(1)
  })

  it('HTTP 402 归为 quota', async () => {
    const fetchFn = fakeFetch(() => errorResponse(402, 'payment required'))
    const gw = createGateway(testConfig({ retries: 3 }), { fetch: fetchFn })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'quota',
    })
  })

  it('404 归为 config', async () => {
    const fetchFn = fakeFetch(() => errorResponse(404, 'model not found'))
    const gw = createGateway(testConfig({ retries: 3 }), { fetch: fetchFn })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'config',
    })
    expect(fetchFn.calls.length).toBe(1)
  })

  it('瞬时错误（5xx）重试耗尽后走备用通道，备用再失败抛最后的错误', async () => {
    const fetchFn = fakeFetch(() => errorResponse(500, 'boom'))
    const gw = createGateway(
      testConfig({ retries: 1 }, { backup: { name: 'b', baseUrl: 'https://backup.example/api', apiKey: 'bk' } }),
      { fetch: fetchFn, sleep: async () => undefined },
    )
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'transient',
    })
    expect(fetchFn.calls.length).toBe(4) // 主通道 2 次 + 备用 2 次
  })

  it('单次调用超时归为瞬时错误', async () => {
    const fetchFn = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
    )
    const gw = createGateway(testConfig({ callTimeoutSeconds: 0.05, retries: 0 }), { fetch: fetchFn })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'transient',
    })
  })

  it('运行信号中止时抛 CallAbortedError，不再按瞬时错误处理', async () => {
    const controller = new AbortController()
    const fetchFn = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
    )
    const gw = createGateway(testConfig({ callTimeoutSeconds: 30, retries: 3 }), { fetch: fetchFn })
    const promise = gw.complete([{ role: 'user', content: 'hi' }], { signal: controller.signal, hooks: noopHooks })
    setTimeout(() => controller.abort(), 10)
    await expect(promise).rejects.toBeInstanceOf(CallAbortedError)
  })

  it('finishReason length 正确透传', async () => {
    const fetchFn = fakeFetch(() => sseResponse([{ delta: 'abc', finish: 'length' }]))
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    const result = await gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })
    expect(result.finishReason).toBe('length')
  })

  it('实时思路：思考阶段报最近的一小段，收到正文后换成"写出"并报字数；思考流不拼进正文；请求结束报 null', async () => {
    const fetchFn = fakeFetch(() =>
      sseResponse([{ reasoning: '先想一下' }, { reasoning: '需求' }, { delta: '你' }, { delta: '好', finish: 'stop' }]),
    )
    // 时钟每读一次走 600 毫秒：每一次上报都过了节流间隔
    let clock = 0
    const seen: (ThinkingState | null)[] = []
    const gw = createGateway(testConfig(), {
      fetch: fetchFn,
      now: () => (clock += 600),
    })
    const result = await gw.complete([{ role: 'user', content: 'hi' }], {
      signal: new AbortController().signal,
      hooks: { ...noopHooks, onThought: (state) => seen.push(state) },
    })
    expect(result.content).toBe('你好')
    expect(seen).toEqual([
      { phase: 'reasoning', tail: '先想一下', chars: 0 },
      { phase: 'reasoning', tail: '先想一下需求', chars: 0 },
      { phase: 'writing', tail: '先想一下需求', chars: 1 },
      { phase: 'writing', tail: '先想一下需求', chars: 2 },
      null,
    ])
  })

  it('实时思路：500 毫秒内最多报一次，只留最近 120 个字符', async () => {
    const long = '想'.repeat(80)
    const fetchFn = fakeFetch(() => sseResponse([{ reasoning: long }, { reasoning: long }, { delta: '好', finish: 'stop' }]))
    const seen: (ThinkingState | null)[] = []
    const gw = createGateway(testConfig(), { fetch: fetchFn, now: () => 0 })
    const result = await gw.complete([{ role: 'user', content: 'hi' }], {
      signal: new AbortController().signal,
      hooks: { ...noopHooks, onThought: (state) => seen.push(state) },
    })
    expect(result.content).toBe('好')
    // 第二段思考被节流掉；第一段正文到了就立刻报一次，不等节流
    expect(seen).toEqual([
      { phase: 'reasoning', tail: long, chars: 0 },
      { phase: 'writing', tail: '想'.repeat(120), chars: 1 },
      null,
    ])
  })

  it('实时思路：思考流在 reasoning 字段里也读得到；不传钩子就不采集，正文相同', async () => {
    const parts = [{ alias: '换个字段名' }, { delta: '好', finish: 'stop' }] as const
    const withHook: (ThinkingState | null)[] = []
    const run = (onThought?: (state: ThinkingState | null) => void) =>
      createGateway(testConfig(), { fetch: fakeFetch(() => sseResponse([...parts])) }).complete([{ role: 'user', content: 'hi' }], {
        signal: new AbortController().signal,
        hooks: { ...noopHooks, onThought },
      })
    const a = await run((state) => withHook.push(state))
    const b = await run()
    expect(a.content).toBe('好')
    expect(b).toEqual(a)
    expect(withHook).toEqual([
      { phase: 'reasoning', tail: '换个字段名', chars: 0 },
      { phase: 'writing', tail: '换个字段名', chars: 1 },
      null,
    ])
  })

  it('实时思路只来自思考流：只有正文、没有思考片段时不报思路原文，直接是"写出"', async () => {
    const fetchFn = fakeFetch(() => sseResponse([{ delta: '你' }, { delta: '好', finish: 'stop' }]))
    const seen: (ThinkingState | null)[] = []
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    await gw.complete([{ role: 'user', content: 'hi' }], {
      signal: new AbortController().signal,
      hooks: { ...noopHooks, onThought: (state) => seen.push(state) },
    })
    // 第二段正文紧跟在第一段后面，被节流掉（500 毫秒内最多报一次）
    expect(seen).toEqual([{ phase: 'writing', tail: '', chars: 1 }, null])
  })

  it('请求中止时也报一次 null：卡片上不留过期的思路', async () => {
    const encoder = new TextEncoder()
    const fetchFn = fakeFetch(
      (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\n'))
              // 连接停住：只有被中止时才让读取失败
              init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true })
            },
          }),
          { status: 200 },
        ),
    )
    const controller = new AbortController()
    const seen: (ThinkingState | null)[] = []
    const gw = createGateway(testConfig({ callTimeoutSeconds: 30 }), { fetch: fetchFn })
    const pending = gw.complete([{ role: 'user', content: 'hi' }], {
      signal: controller.signal,
      hooks: { ...noopHooks, onThought: (state) => seen.push(state) },
    })
    await vi.waitFor(() => expect(seen.length).toBe(1))
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(CallAbortedError)
    expect(seen).toEqual([
      { phase: 'reasoning', tail: '想', chars: 0 },
      null,
    ])
  })

  it('并发上限与排队位置：第二个调用先报位置，腾出名额后报 null', async () => {
    let calls = 0
    let release!: (r: Response) => void
    const first = new Promise<Response>((resolve) => {
      release = resolve
    })
    const fetchFn = fakeFetch(async () => {
      calls += 1
      if (calls === 1) return first
      return sseResponse()
    })
    const gw = createGateway(testConfig({ platformConcurrency: 1, minIntervalMs: 0 }), { fetch: fetchFn })
    const signal = new AbortController().signal
    const p1 = gw.complete([{ role: 'user', content: '1' }], { signal, hooks: noopHooks })
    await vi.waitFor(() => expect(calls).toBe(1))
    const positions: (number | null)[] = []
    const p2 = gw.complete([{ role: 'user', content: '2' }], {
      signal,
      hooks: { onQueue: (pos) => positions.push(pos), onRetry: noopHooks.onRetry, onWait: noopHooks.onWait },
    })
    await vi.waitFor(() => expect(positions.length).toBeGreaterThanOrEqual(1))
    expect(positions[0]).toBe(0)
    release(sseResponse())
    await Promise.all([p1, p2])
    expect(positions[positions.length - 1]).toBeNull()
  })

  it('排队超时抛 queue-timeout', async () => {
    let calls = 0
    const fetchFn = fakeFetch(
      async (_url, init) =>
        new Promise<Response>((_, reject) => {
          calls += 1
          void calls
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
    )
    const gw = createGateway(testConfig({ platformConcurrency: 1, queueWaitSeconds: 0.02, minIntervalMs: 0 }), { fetch: fetchFn })
    const controller = new AbortController()
    const p1 = gw.complete([{ role: 'user', content: '1' }], { signal: controller.signal, hooks: noopHooks })
    await vi.waitFor(() => expect(calls).toBe(1))
    await expect(gw.complete([{ role: 'user', content: '2' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'queue-timeout',
    })
    controller.abort()
    await expect(p1).rejects.toBeInstanceOf(CallAbortedError)
  })

  it('最小间隔：第二次请求开始距第一次不小于 minIntervalMs', async () => {
    let fakeNow = 1000
    const sleeps: number[] = []
    const starts: number[] = []
    const fetchFn = fakeFetch(() => {
      starts.push(fakeNow)
      return sseResponse()
    })
    const gw = createGateway(testConfig({ minIntervalMs: 500, queueWaitSeconds: 0.001 }), {
      fetch: fetchFn,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleeps.push(ms)
        fakeNow += ms
      },
    })
    const signal = new AbortController().signal
    await gw.complete([{ role: 'user', content: '1' }], { signal, hooks: noopHooks })
    await gw.complete([{ role: 'user', content: '2' }], { signal, hooks: noopHooks })
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(500)
    expect(sleeps.some((ms) => ms > 400 && ms < 600)).toBe(true) // 间隔等待确实发生了
  })

  it('probe：成功 → ready', async () => {
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    expect(await gw.probe()).toMatchObject({ status: 'ready', reason: null })
    expect(gw.status()).toMatchObject({ status: 'ready', reason: null })
  })

  it('probe：Key 无效 → demo + key-invalid，缓存期内 complete 直接抛', async () => {
    const fetchFn = fakeFetch(() => errorResponse(401, 'bad key'))
    const gw = createGateway(testConfig({ probeTimeoutSeconds: 0.05 }), { fetch: fetchFn })
    expect(await gw.probe()).toMatchObject({ status: 'demo', reason: 'key-invalid' })
    expect(gw.status()).toMatchObject({ status: 'demo', reason: 'key-invalid' })
    const count = fetchFn.calls.length
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toMatchObject({
      category: 'key-invalid',
    })
    expect(fetchFn.calls.length).toBe(count) // 没有再打接口
  })

  it('probe：额度用尽 → demo + quota', async () => {
    const fetchFn = fakeFetch(() => errorResponse(429, 'arrears: 欠费'))
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    expect(await gw.probe()).toMatchObject({ status: 'demo', reason: 'quota' })
  })

  it('probe：其它失败 → demo + upstream', async () => {
    const fetchFn = fakeFetch(() => errorResponse(500, 'boom'))
    const gw = createGateway(testConfig(), { fetch: fetchFn })
    expect(await gw.probe()).toMatchObject({ status: 'demo', reason: 'upstream' })
  })

  it('probe：没有配置 Key → demo + no-key，且不发请求', async () => {
    const fetchFn = fakeFetch(() => sseResponse())
    const gw = createGateway(testConfig(undefined, { apiKey: '' }), { fetch: fetchFn })
    expect(gw.status()).toMatchObject({ status: 'demo', reason: 'no-key' })
    expect(await gw.probe()).toMatchObject({ status: 'demo', reason: 'no-key' })
    expect(fetchFn.calls.length).toBe(0)
  })

  it('key-invalid 的结论缓存过期后，下一次 complete 再探', async () => {
    let fakeNow = 0
    const fetchFn = fakeFetch(() => errorResponse(401, 'bad key'))
    const gw = createGateway(testConfig({ probeCacheSeconds: 60 }), {
      fetch: fetchFn,
      now: () => fakeNow,
      sleep: async () => undefined,
    })
    await gw.probe()
    const afterProbe = fetchFn.calls.length
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toBeInstanceOf(
      ModelError,
    )
    expect(fetchFn.calls.length).toBe(afterProbe) // 缓存期内直接降级
    fakeNow += 61_000
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toBeInstanceOf(
      ModelError,
    )
    expect(fetchFn.calls.length).toBe(afterProbe + 1) // 过期后再撞一次
  })

  it('任何日志里都不出现 Key', async () => {
    const logged: string[] = []
    const originals = ['log', 'error', 'warn', 'info', 'debug'] as const
    const spies = originals.map((m) =>
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      }),
    )
    const fetchFn = fakeFetch(() => errorResponse(500, 'boom'))
    const gw = createGateway(testConfig({ retries: 0 }, { backup: { name: 'b', baseUrl: 'https://backup.example/api', apiKey: 'super-secret-backup' } }), {
      fetch: fetchFn,
    })
    await expect(gw.complete([{ role: 'user', content: 'hi' }], { signal: new AbortController().signal, hooks: noopHooks })).rejects.toBeInstanceOf(
      ModelError,
    )
    for (const spy of spies) spy.mockRestore()
    expect(logged.join('\n')).not.toContain('test-key')
    expect(logged.join('\n')).not.toContain('super-secret-backup')
    expect(logged.join('\n')).not.toContain('Authorization')
  })
})
