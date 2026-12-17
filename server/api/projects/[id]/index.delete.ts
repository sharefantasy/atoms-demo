// 删除项目（ADR-0026）：预置示例拒绝，运行中的拒绝；对话、版本、草稿、生成物与应用数据随项目一并删除。
import { getRouterParam } from 'h3'
import { api } from '../../../platform/http'
import { getRuntime } from '../../../runtime'

export default api(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  await getRuntime().platform.deleteProject(id)
  return { ok: true }
})
