import { getRouterParam } from 'h3'
import { api } from '../../../../platform/http'
import { getRuntime } from '../../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const itemId = getRouterParam(event, 'itemId') ?? ''
  await getRuntime().platform.removeFromQueue(id, itemId)
  return { ok: true }
})
