import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, parseBody } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

const bodySchema = z.object({ key: z.string().min(1), value: z.string() })

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  await getRuntime().platform.setAppData(id, body.key, body.value)
  return { ok: true }
})
