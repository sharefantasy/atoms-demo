// 模型可用状态：首页与工作区共享一份；浏览器只知道三态与原因，不知道 Key（不变量 1）。
import { ref, type Ref } from 'vue'
import type { ModelStatus } from '#shared/types/platform'
import { apiFetch } from './useApiError'

// 全局共享：多组件同时读，一次请求生效。
const status: Ref<ModelStatus> = ref({ status: 'checking', reason: null, checkedAt: null })
let fetched = false

export function useModelStatus(): {
  status: Ref<ModelStatus>
  refresh: () => Promise<void>
} {
  async function refresh(): Promise<void> {
    const next = await apiFetch<ModelStatus>('/api/model-status')
    status.value = next
  }

  if (!fetched) {
    fetched = true
    // 页面打开就检测；失败时停在"正在检测"会误导，如实显示为演示模式
    refresh().catch(() => {
      status.value = { status: 'demo', reason: 'upstream', checkedAt: null }
    })
  }

  return { status, refresh }
}
