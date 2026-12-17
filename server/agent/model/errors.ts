// 模型错误的分类（architecture §5.3 的表）：先分类，再决定重不重试。
// 规则集中在 RULES 常量数组里；分不出来的按限流处理（猜错的代价只是多等几秒）。

export type ModelErrorCategory =
  | 'rate-limit'
  | 'quota'
  | 'key-invalid'
  | 'config'
  | 'transient'
  | 'queue-timeout'

export class ModelError extends Error {
  category: ModelErrorCategory
  status?: number
  retryAfterMs?: number

  constructor(category: ModelErrorCategory, message: string, opts: { status?: number; retryAfterMs?: number } = {}) {
    super(message)
    this.name = 'ModelError'
    this.category = category
    this.status = opts.status
    this.retryAfterMs = opts.retryAfterMs
  }
}

/** 调用被运行信号中止（停止）——不是模型错误，流水线按"已停止"处理。 */
export class CallAbortedError extends Error {
  constructor() {
    super('模型调用已被中止')
    this.name = 'CallAbortedError'
  }
}

/** 响应体里的额度类关键字：429 带上这些词时按"额度用尽"处理，不重试。 */
const QUOTA_BODY_KEYWORDS = ['quota', 'balance', 'arrears', 'insufficient', 'billing', '欠费', '余额不足', '额度']

interface ClassifyRule {
  /** 返回 true 时按 category 归类。 */
  when: (status: number, body: string) => boolean
  category: Exclude<ModelErrorCategory, 'queue-timeout'>
}

/** 顺序即优先级：额度类要先于普通限流判出。 */
const RULES: ClassifyRule[] = [
  { when: (s) => s === 402, category: 'quota' },
  {
    when: (s, b) => s === 429 && QUOTA_BODY_KEYWORDS.some((k) => b.toLowerCase().includes(k)),
    category: 'quota',
  },
  { when: (s) => s === 401 || s === 403, category: 'key-invalid' },
  { when: (s) => s === 404, category: 'config' },
  { when: (s) => s >= 500, category: 'transient' },
  { when: (s) => s === 429, category: 'rate-limit' },
]

/** HTTP 非 2xx 响应 → ModelError。 */
export function classifyHttpError(status: number, body: string, retryAfterMs?: number): ModelError {
  for (const rule of RULES) {
    if (rule.when(status, body)) {
      return new ModelError(rule.category, `模型接口返回 ${status}`, { status, retryAfterMs })
    }
  }
  // 分不出来的按限流处理
  return new ModelError('rate-limit', `模型接口返回 ${status}`, { status, retryAfterMs })
}

/** 网络/超时/流中断 → 瞬时错误。 */
export function transientError(message: string): ModelError {
  return new ModelError('transient', message)
}

export function isRetryable(category: ModelErrorCategory): boolean {
  return category === 'rate-limit' || category === 'transient'
}

/** 未知异常统一收口成 ModelError；中止错误原样保留。 */
export function toModelError(e: unknown): ModelError {
  if (e instanceof ModelError) return e
  return transientError(e instanceof Error ? e.message : String(e))
}
