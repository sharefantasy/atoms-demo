import { getRouterParam } from 'h3'
import { ApiError } from '../../platform/errors'
import { api } from '../../platform/http'
import { getRuntime } from '../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const project = await getRuntime().platform.getProject(id)
  if (!project) throw new ApiError(404, 'not-found')
  return { project }
})
