import { getRouterParam } from 'h3'
import { api } from '../../../../../platform/http'
import { getRuntime } from '../../../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const draftId = getRouterParam(event, 'draftId') ?? ''
  await getRuntime().platform.discardDraft(id, draftId)
  return { ok: true }
})
