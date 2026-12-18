import { getQuery, getRouterParam, setHeader } from 'h3'
import { ApiError } from '../../../platform/errors'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const query = getQuery(event)
  const versionId = typeof query.versionId === 'string' ? query.versionId : ''
  if (!versionId) throw new ApiError(400, 'bad-request')
  const out = await getRuntime().platform.exportVersion(id, versionId)
  setHeader(event, 'Content-Disposition', `attachment; filename="${out.filename}"`)
  setHeader(event, 'Cache-Control', 'no-store')
  if ('bytes' in out) {
    setHeader(event, 'Content-Type', 'application/zip')
    return out.bytes
  }
  setHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  return out.html
})
