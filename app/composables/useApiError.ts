// 接口调用与错误归一：服务端出错时返回 { error: { code, params } }，这里把它包成 ApiError；
// 文案按代码查中英表（架构设计 §3），服务端不拼界面语言。
import type { ApiErrorBody } from '#shared/types/platform'
import { withBase } from '../utils/withBase'
import { useI18n } from './useI18n'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly params: Record<string, string | number>

  constructor(status: number, code: string, params: Record<string, string | number> = {}) {
    super(code)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.params = params
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** $fetch 的薄封装：把服务端的结构化错误与网络错误统一包成 ApiError。 */
export async function apiFetch<T>(url: string, opts?: Parameters<typeof $fetch>[1]): Promise<T> {
  try {
    return await $fetch<T>(withBase(url), opts)
  } catch (err) {
    // FetchError：拿响应体里的结构化错误；拿不到就当网络错误
    const cause = (err as { data?: unknown; response?: { _data?: unknown } })?.data
      ?? (err as { response?: { _data?: unknown } })?.response?._data
    if (isRecord(cause) && isRecord(cause.error)) {
      const body = cause as unknown as ApiErrorBody
      throw new ApiError((err as { statusCode?: number }).statusCode ?? 500, body.error.code, body.error.params ?? {})
    }
    throw new ApiError(0, 'network')
  }
}

/** 按错误代码查文案；未知代码按服务端出错兜底。 */
export function apiErrorText(err: unknown, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'rate-limited':
        return t('shell.error.rateLimited', { minutes: Number(err.params.minutes ?? 1) })
      case 'message-too-long':
        return t('shell.error.messageTooLong', { max: Number(err.params.max ?? 2000) })
      case 'queue-full':
        return t('shell.error.queueFull')
      case 'storage-full':
        return t('shell.error.storageFull')
      case 'not-found':
        return t('shell.error.notFound')
      case 'bad-request':
        return t('shell.error.badRequest')
      case 'restore-busy':
        return t('shell.error.restoreBusy')
      case 'conflict':
        return t('shell.error.conflict')
      case 'network':
        return t('shell.error.network')
      default:
        return t('shell.error.internal')
    }
  }
  return t('shell.error.internal')
}

export function useApiError(): {
  text: (err: unknown) => string
} {
  const { t } = useI18n()
  return { text: (err: unknown) => apiErrorText(err, t) }
}
