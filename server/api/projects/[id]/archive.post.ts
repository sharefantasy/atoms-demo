// 归档 / 取消归档（ADR-0026）：只改标记，数据不动；归档的不再出现在"最近的项目"。
import { getRouterParam, readBody } from 'h3'
import { ApiError } from '../../../platform/errors'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body: unknown = await readBody(event)
  const archived = (body as { archived?: unknown } | null | undefined)?.archived
  if (typeof archived !== 'boolean') throw new ApiError(400, 'bad-request')
  await getRuntime().platform.setProjectArchived(id, archived)
  return { ok: true }
})
