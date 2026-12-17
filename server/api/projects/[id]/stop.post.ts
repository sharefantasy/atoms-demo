import { getRouterParam } from 'h3'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  await getRuntime().platform.stop(id)
  return { ok: true }
})
