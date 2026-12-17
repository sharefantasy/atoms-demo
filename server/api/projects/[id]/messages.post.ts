import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, clientIp, parseBody } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

const bodySchema = z.object({ text: z.string().min(1) })

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  return getRuntime().platform.postMessage(id, body.text, clientIp(event))
})
