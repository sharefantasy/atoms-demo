import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, clientIp, parseBody } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

// mode 可选：本轮的组合（ADR-0028）；不传沿用项目当前值
const bodySchema = z.object({ text: z.string().min(1), mode: z.enum(['build', 'plan', 'race', 'plan-race']).optional() })

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  return getRuntime().platform.postMessage(id, body.text, clientIp(event), body.mode)
})
