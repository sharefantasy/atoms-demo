import { describe, expect, it } from 'vitest'
import { ApiError } from '../../server/platform/errors'
import { createLimiter } from '../../server/platform/limiter'

describe('limiter 每 IP 每小时生成次数', () => {
  it('到上限抛 rate-limited，minutes 至少为 1', () => {
    let nowMs = 0
    const limiter = createLimiter({ generationsPerHour: 2 }, () => nowMs)

    limiter.check('1.2.3.4')
    limiter.record('1.2.3.4')
    limiter.check('1.2.3.4')
    limiter.record('1.2.3.4')

    const err = (() => {
      try {
        limiter.check('1.2.3.4')
        return null
      } catch (e) {
        return e
      }
    })()
    expect(err).toBeInstanceOf(ApiError)
    const apiErr = err as ApiError
    expect(apiErr.status).toBe(429)
    expect(apiErr.code).toBe('rate-limited')
    expect(apiErr.params.minutes).toBeGreaterThanOrEqual(1)
  })

  it('minutes 反映距最早一条过期的分钟数', () => {
    let nowMs = 0
    const limiter = createLimiter({ generationsPerHour: 1 }, () => nowMs)
    limiter.record('ip')
    nowMs = 30 * 60_000 // 30 分钟后：还有 30 分钟过期
    try {
      limiter.check('ip')
      throw new Error('应当抛出')
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).params.minutes).toBe(30)
    }
  })

  it('不同 IP 互不影响；窗口过期后恢复', () => {
    let nowMs = 0
    const limiter = createLimiter({ generationsPerHour: 1 }, () => nowMs)
    limiter.record('a')
    limiter.check('b') // 另一个 IP 不受限

    expect(() => limiter.check('a')).toThrow(ApiError)
    nowMs = 3601_000 // 一小时+ 过期
    limiter.check('a')
    limiter.record('a')
    expect(() => limiter.check('a')).toThrow(ApiError)
  })
})
