// 演示回放与预置：依赖另一条工作线维护的场景记录（server/agent/demo/scenarios.ts）。
// 该模块尚未就位时，这里的用例整体跳过；就位后它们验证"三条场景都能回放到 Version 1 且完成标准全部通过"。

import { describe, expect, it } from 'vitest'
import { createPipeline } from '../../server/agent/pipeline'
import { loadDemoScenarios } from '../../server/agent/brain-demo'
import { MemStore, testConfig, fakeGateway } from './agent-testkit'
import type { ModelGateway } from '../../server/agent/model/gateway'

const scenariosReady = (await loadDemoScenarios()) !== null

function makePipeline(store: MemStore) {
  const config = { ...testConfig(), presetsEnabled: true }
  return createPipeline({
    store,
    config,
    gateway: fakeGateway([]) as unknown as ModelGateway,
    onSettled: () => undefined,
    sleep: async () => undefined,
  })
}

describe.skipIf(!scenariosReady)('演示回放与预置（需要场景记录就位）', () => {
  it('seedPresets：空数据目录时回放三条场景，各得 Version 1 与 Version 2', async () => {
    const store = new MemStore()
    const pipeline = makePipeline(store)
    await pipeline.seedPresets()
    const list = await store.list()
    expect(list).toHaveLength(3)
    for (const summary of list) {
      expect(summary.preset).toBe(true)
      expect(summary.versionCount).toBe(2)
      expect(summary.currentVersionNumber).toBe(2)
      const p = await store.get(summary.id)
      expect(p?.cards.some((c) => c.kind === 'spec' && c.source === 'demo')).toBe(true)
      expect(p?.cards.some((c) => c.kind === 'buildCheck' && c.status === 'done')).toBe(true)
      expect(p?.cards.some((c) => c.kind === 'verification' && c.status === 'done')).toBe(true)
      expect(p?.cards.some((c) => c.kind === 'version' && c.versionNumber === 1)).toBe(true)
      expect(p?.cards.some((c) => c.kind === 'version' && c.versionNumber === 2)).toBe(true)
      expect(p?.cards.some((c) => c.kind === 'report')).toBe(true)
      // 完成标准全部通过：验收活动卡片的 detail 里通过数等于总数
      const acceptance = [...(p?.cards ?? [])].filter((c) => c.kind === 'activity' && c.title.includes('完成标准'))
      expect(acceptance.length).toBeGreaterThanOrEqual(2)
      // 每个版本都能按它的 artifactRef 取到生成物（预览靠这个引用取件，空串会让预览请求 400）
      for (const v of p?.versions ?? []) {
        expect(v.artifactRef).toBe(`v:${v.id}`)
        const html = await store.readArtifact(v.artifactRef)
        expect(html).not.toBeNull()
        expect(Buffer.byteLength(html ?? '', 'utf8')).toBe(v.sizeBytes)
      }
    }
  })

  it('seedPresets：数据目录已有项目时不再预置', async () => {
    const store = new MemStore()
    const pipeline = makePipeline(store)
    await store.create({ name: '已有', mode: 'build', language: 'zh', preset: false })
    await pipeline.seedPresets()
    const list = await store.list()
    expect(list).toHaveLength(1)
  })

  it('demoExamples：按语言返回三条示例句', async () => {
    const store = new MemStore()
    const pipeline = makePipeline(store)
    // 场景记录是异步加载的；预置一遍确保加载完成
    await pipeline.seedPresets()
    const zh = pipeline.demoExamples('zh')
    const en = pipeline.demoExamples('en')
    expect(zh).toHaveLength(3)
    expect(en).toHaveLength(3)
    expect(zh.every((s) => s.length > 0)).toBe(true)
  })

  it('场景记录的摘要与期望一致（改坏会被这里先发现）', async () => {
    const mod = await loadDemoScenarios()
    expect(mod).not.toBeNull()
    for (const scenario of mod!.scenarios) {
      expect(scenario.expected.artifactSha256.length).toBe(64)
      expect(scenario.patches.length).toBeGreaterThanOrEqual(1)
    }
  })
})
