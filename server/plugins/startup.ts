import { defineNitroPlugin } from 'nitropack/runtime'
import { getRuntime } from '../runtime'

// Nitro 启动钩子：装配运行时并等待启动恢复完成；失败只打一行日志，不让进程退出。
export default defineNitroPlugin(async () => {
  try {
    const { platform } = getRuntime()
    await platform.ready
  } catch (err) {
    console.error('[startup] 平台启动失败：', err)
  }
})
