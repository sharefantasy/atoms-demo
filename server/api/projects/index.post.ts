import { z } from 'zod'
import { api, clientIp, parseBody } from '../../platform/http'
import { getRuntime } from '../../runtime'

const bodySchema = z.object({
  text: z.string().min(1),
  mode: z.enum(['build', 'plan', 'race', 'plan-race']),
})

export default api(async (event) => {
  const body = await parseBody(event, bodySchema)
  const platform = getRuntime().platform
  return {
    project: await platform.createProject({ text: body.text, mode: body.mode, ip: clientIp(event) }),
  }
})
