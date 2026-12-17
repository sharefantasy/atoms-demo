import { getRouterParam } from 'h3'
import { ApiError } from '../../../platform/errors'
import { api } from '../../../platform/http'
import { streamProjectEvents } from '../../../platform/sse'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const platform = getRuntime().platform
  const project = await platform.getProject(id)
  if (!project) throw new ApiError(404, 'not-found')
  return streamProjectEvents(event, project, (listener) => platform.subscribe(id, listener))
})
