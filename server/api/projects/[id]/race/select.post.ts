import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, parseBody } from '../../../../platform/http'
import { getRuntime } from '../../../../runtime'

const bodySchema = z.object({ laneId: z.string().min(1) })

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  await getRuntime().platform.selectLane(id, body.laneId)
  return { ok: true }
})
