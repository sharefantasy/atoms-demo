import { getQuery, getRouterParam } from 'h3'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const query = getQuery(event)
  const platform = getRuntime().platform
  if (typeof query.key === 'string') {
    return { value: await platform.getAppData(id, query.key) }
  }
  const prefix = typeof query.prefix === 'string' ? query.prefix : ''
  return { data: await platform.listAppData(id, prefix) }
})
