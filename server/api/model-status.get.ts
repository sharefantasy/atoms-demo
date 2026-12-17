import { getRuntime } from '../runtime'
import { api } from '../platform/http'

export default api(async () => {
  return getRuntime().platform.modelStatus()
})
