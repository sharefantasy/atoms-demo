import { getRouterParam, readBody, type H3Event } from 'h3'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'
import type { VerificationReport } from '../../../../shared/types/platform'

// body 就是浏览器交回的 VerificationReport；结构校验在 platform.submitVerification 里做。
export default api(async (event: H3Event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const report = (await readBody(event)) as VerificationReport
  await getRuntime().platform.submitVerification(id, report)
  return { ok: true }
})
