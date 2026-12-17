import { defineEventHandler, getRequestIP, readBody, setResponseStatus, type H3Event } from 'h3'
import { z } from 'zod'
import { ApiError } from './errors'

// 接口层的公共件：异常兜底、IP、入参校验。路由只写"校验、调用、返回"。
export function clientIp(event: H3Event): string {
  return getRequestIP(event, { xForwardedFor: true }) ?? 'local'
}

export function parseBody<T>(event: H3Event, schema: z.ZodType<T>): Promise<T> {
  return readBody(event)
    .then((raw) => parse(schema, raw === '' || raw === null || raw === undefined ? {} : raw))
    .catch((err) => {
      if (err instanceof ApiError) throw err
      throw new ApiError(400, 'bad-request')
    })
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(400, 'bad-request')
  return result.data
}

/** 包住每个路由：所有异常兜成结构化错误，堆栈不返回给浏览器。 */
export function api(handler: (event: H3Event) => Promise<unknown>) {
  return defineEventHandler(async (event: H3Event) => {
    try {
      return await handler(event)
    } catch (err) {
      if (err instanceof ApiError) {
        setResponseStatus(event, err.status)
        return { error: { code: err.code, params: err.params } }
      }
      // 流水线说"状态对不上"（例如同一份验证结果交了两次）：是冲突，不是内部错误
      if (err instanceof Error && err.name === 'PipelineConflictError') {
        setResponseStatus(event, 409)
        return { error: { code: 'conflict', params: {} } }
      }
      console.error('[api] 内部错误：', err)
      setResponseStatus(event, 500)
      return { error: { code: 'internal', params: {} } }
    }
  })
}
