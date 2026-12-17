import { api } from '../../platform/http'
import { getRuntime } from '../../runtime'

export default api(async () => {
  return { projects: await getRuntime().platform.listProjects() }
})
