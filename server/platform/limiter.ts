import { ApiError } from './errors'

// 每 IP 的生成频率上限：滑动窗口的内存计数（ADR-0013）。
export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly windowMs = 3600_000

  constructor(
    private readonly max: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 超出则抛 rate-limited，minutes 是距最早一条过期的分钟数（向上取整，至少 1）。 */
  check(ip: string): void {
    const nowMs = this.now()
    const arr = (this.hits.get(ip) ?? []).filter((t) => nowMs - t < this.windowMs)
    if (arr.length === 0) this.hits.delete(ip)
    else this.hits.set(ip, arr)
    const earliest = arr[0]
    if (arr.length >= this.max && earliest !== undefined) {
      const minutes = Math.max(1, Math.ceil((earliest + this.windowMs - nowMs) / 60_000))
      throw new ApiError(429, 'rate-limited', { minutes })
    }
  }

  record(ip: string): void {
    const arr = this.hits.get(ip) ?? []
    arr.push(this.now())
    this.hits.set(ip, arr)
  }
}

export function createLimiter(
  limits: { generationsPerHour: number },
  now?: () => number,
): RateLimiter {
  return new RateLimiter(limits.generationsPerHour, now)
}
