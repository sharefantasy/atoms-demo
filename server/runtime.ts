import { createGateway } from './agent/model/gateway'
import { createPipeline, type Pipeline } from './agent/pipeline'
import { loadConfig, type Config } from './config'
import { createPlatform, type Platform } from './platform/platform'
import { createStore, type Store } from './platform/store'

// 启动装配：配置、存储、模型通道、流水线与平台层在这里接起来；依赖只有一个方向（architecture.md §1）。
export interface Runtime {
  config: Config
  store: Store
  platform: Platform
  pipeline: Pipeline
}

let singleton: Runtime | null = null

export function getRuntime(): Runtime {
  if (singleton) return singleton
  const config = loadConfig()
  const store = createStore(config)
  const gateway = createGateway(config)
  // 平台与流水线互相需要（onSettled → platform.settle）：用惰性取用打破先后顺序，不用 any
  const holder: { pipeline?: Pipeline } = {}
  const platform = createPlatform({
    store,
    config,
    gateway,
    pipeline: () => {
      if (!holder.pipeline) throw new Error('流水线尚未装配')
      return holder.pipeline
    },
  })
  const pipeline = createPipeline({
    store,
    config,
    gateway,
    onSettled: (id) => platform.settle(id),
  })
  holder.pipeline = pipeline
  singleton = { config, store, platform, pipeline }
  return singleton
}
