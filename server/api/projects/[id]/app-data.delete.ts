import { getQuery, getRouterParam } from 'h3'
import { ApiError } from '../../../platform/errors'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const query = getQuery(event)
  const platform = getRuntime().platform
  if (typeof query.key === 'string') {
    await platform.deleteAppData(id, { key: query.key })
  } else if (typeof query.prefix === 'string') {
    await platform.deleteAppData(id, { prefix: query.prefix })
  } else {
    throw new ApiError(400, 'bad-request')
  }
  return { ok: true }
})
