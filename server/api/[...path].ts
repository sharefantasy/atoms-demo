import { ApiError } from '../platform/errors'
import { api } from '../platform/http'

// /api 下没有路由接住的请求：结构化的 404。
export default api(async () => {
  throw new ApiError(404, 'not-found')
})
