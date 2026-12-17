import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, parseBody } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

const bodySchema = z.object({
  cardId: z.string().min(1),
  optionId: z.string().min(1).nullable(),
})

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  await getRuntime().platform.answer(id, body.cardId, body.optionId)
  return { ok: true }
})
