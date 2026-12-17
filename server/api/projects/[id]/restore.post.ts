import { getRouterParam } from 'h3'
import { z } from 'zod'
import { api, parseBody } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

const bodySchema = z.object({
  versionId: z.string().min(1),
})

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await parseBody(event, bodySchema)
  const project = await getRuntime().platform.restoreVersion(id, body.versionId)
  return { ok: true, currentVersionId: project.currentVersionId }
})
