import { getRouterParam } from 'h3'
import { api } from '../../../../platform/http'
import { getRuntime } from '../../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  await getRuntime().platform.dismissRace(id)
  return { ok: true }
})
