import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, parseBody } from '../../../../../platform/http'
import { getRuntime } from '../../../../../runtime'

const bodySchema = z.object({ note: z.string().optional() })

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const draftId = getRouterParam(event, 'draftId') ?? ''
  const body = await parseBody(event, bodySchema)
  await getRuntime().platform.continueDraft(id, draftId, body.note)
  return { ok: true }
})
