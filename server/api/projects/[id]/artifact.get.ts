import { getQuery, getRouterParam, setHeader } from 'h3'
import { ApiError } from '../../../platform/errors'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'
import { SANDBOX_PERMISSIONS } from '../../../../shared/sandbox'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const query = getQuery(event)
  const ref = typeof query.ref === 'string' ? query.ref : ''
  if (!ref) throw new ApiError(400, 'bad-request')
  const mode = query.verify === '1' ? 'verify' : 'preview'
  const found = await getRuntime().platform.readArtifactHtml(id, ref, mode)
  if (!found) throw new ApiError(404, 'not-found')
  setHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setHeader(event, 'Content-Security-Policy', `sandbox ${SANDBOX_PERMISSIONS}`)
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return found.html
})
