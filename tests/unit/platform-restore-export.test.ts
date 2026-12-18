// 版本恢复与导出的平台层行为：追加不改写、守卫、组装（version-restore / export PRD §3、技术设计 §7）。
import { serializeReactArtifact } from '../../server/agent/artifact-files'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelGateway } from '../../server/agent/model/gateway'
import type { Pipeline } from '../../server/agent/pipeline'
import type { Config } from '../../server/config'
import { ApiError } from '../../server/platform/errors'
import { createPlatform } from '../../server/platform/platform'
import { createStore, type Store } from '../../server/platform/store'
import type { NoticeCard, Project, RunState, VersionCard } from '../../shared/types/platform'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function makeConfig(dataDir: string): Config {
  return {
    dataDir,
    model: {
      name: 'test-model',
      baseUrl: 'http://127.0.0.1',
      apiKey: '',
      thinking: 'enabled',
      reasoningEffort: 'low',
      jsonMode: true,
      maxOutputTokens: 1024,
      backup: null,
    },
    limits: {
      callTimeoutSeconds: 10,
      runSeconds: 60,
      queueWaitSeconds: 10,
      platformConcurrency: 1,
      minIntervalMs: 0,
      retries: 0,
      callsFirst: 2,
      callsEdit: 1,
      callsPlan: 3,
      callsContinue: 2,
      messageChars: 50,
      queueLength: 2,
      draftsKept: 3,
      generationsPerHour: 100,
      artifactBytes: 100_000,
      storageBytes: 10_000_000,
      verifyStepWaitMs: 100,
      probeCacheSeconds: 1,
      probeTimeoutSeconds: 1,
    },
    demoCardDelayMs: [0, 0],
    presetsEnabled: false,
  }
}

const fakePipeline = { demoExamples: () => [] } as unknown as Pipeline
const fakeGateway: ModelGateway = {
  status: () => ({ status: 'demo', reason: 'no-key', checkedAt: null }),
  probe: async () => ({ status: 'demo', reason: 'no-key', checkedAt: null }),
  complete: async () => {
    throw new Error('测试里不应调用 complete')
  },
}

const busyRun: RunState = {
  id: 'runBusy',
  kind: 'first',
  mode: 'build',
  source: 'model',
  status: 'running',
  step: 3,
  activity: '正在写代码（第 3/8 步）',
  waitingFor: null,
  startedAt: '2026-01-01T00:00:00.000Z',
  deadline: '2026-01-01T00:01:00.000Z',
  messageCardId: 'uc1',
  fromDraftId: null,
  retry: null,
  modelWait: null,
  queuePosition: null,
  artifactRef: null,
  verificationPlan: null,
}

async function makeReady() {
  const dir = await mkdtemp(join(tmpdir(), 'atoms-restore-'))
  dirs.push(dir)
  const config = makeConfig(dir)
  const store = createStore(config)
  const platform = createPlatform({ store, config, gateway: fakeGateway, pipeline: fakePipeline })
  await platform.ready
  return { store, platform, dir }
}

/** 建一个带两个版本与两份生成物的项目（HTML 各带可区分标记）。 */
async function seedProject(store: Store): Promise<Project> {
  const p = await store.create({ name: 'demo-app', mode: 'build', language: 'zh', preset: false })
  // 先落版本记录再写生成物：writeArtifact 按 artifactRef 反查版本记录，记录不存在会 404
  await store.update(p.id, (proj) => {
    proj.versions.push(
      { id: 'vid1', number: 1, title: 'v1 标题', createdAt: '2026-01-01T00:00:01.000Z', source: 'demo', artifactRef: 'v:vid1', sizeBytes: 60 },
      { id: 'vid2', number: 2, title: 'v2 标题', createdAt: '2026-01-01T00:00:02.000Z', source: 'demo', artifactRef: 'v:vid2', sizeBytes: 60 },
    )
    proj.currentVersionId = 'vid2'
  })
  await store.writeArtifact('v:vid1', '<html><head><title>v1</title></head><body>MARKER-V1</body></html>')
  await store.writeArtifact('v:vid2', '<html><head><title>v2</title></head><body>MARKER-V2</body></html>')
  await store.setAppData(p.id, 'items', '["买咖啡豆"]')
  return (await store.get(p.id))!
}

async function errorCode(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise
    throw new Error('应当抛出 ApiError')
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError)
    return e as ApiError
  }
}

describe('restoreVersion', () => {
  it('恢复 Version 1：追加 Version 3、指针移动、历史逐字段不变（VR-1）', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    const before = JSON.parse(JSON.stringify(p.versions))

    const updated = await platform.restoreVersion(p.id, 'vid1')

    expect(updated.versions).toHaveLength(3)
    const v3 = updated.versions.at(-1)!
    expect(v3).toMatchObject({ number: 3, title: 'v1 标题', restoredFrom: 1 })
    expect(updated.currentVersionId).toBe(v3.id)
    expect(updated.versions.slice(0, 2)).toEqual(before)
    // 生成物复制到新引用，内容等于被恢复版（VR-2 的底）
    expect(await store.readArtifact(v3.artifactRef)).toContain('MARKER-V1')
  })

  it('恢复是平台操作：出通知与版本卡片，不建 RunState（VR-3）', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    const updated = await platform.restoreVersion(p.id, 'vid1')
    expect(updated.run).toBeNull()
    const texts = updated.cards.filter((c): c is NoticeCard => c.kind === 'notice').map((c) => c.text)
    expect(texts).toContain('已把 Version 1 的内容恢复为 Version 3。历史版本都保留。')
    expect(updated.cards.some((c): c is VersionCard => c.kind === 'version' && c.versionNumber === 3)).toBe(true)
  })

  it('运行中拒绝（restore-busy）且项目不变（VR-4）', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    await store.update(p.id, (proj) => {
      proj.run = busyRun
    })
    const err = await errorCode(platform.restoreVersion(p.id, 'vid1'))
    expect(err.status).toBe(409)
    expect(err.code).toBe('restore-busy')
    expect((await store.get(p.id))!.versions).toHaveLength(2)
  })

  it('恢复当前版本与不存在的版本分别拒绝', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    expect((await errorCode(platform.restoreVersion(p.id, 'vid2'))).code).toBe('conflict')
    expect((await errorCode(platform.restoreVersion(p.id, 'nope'))).status).toBe(404)
  })

  it('恢复后重开 store，状态一致（VR-5）', async () => {
    const { store, platform, dir } = await makeReady()
    const p = await seedProject(store)
    await platform.restoreVersion(p.id, 'vid1')
    const reopened = createStore(makeConfig(dir))
    await reopened.init()
    const again = await reopened.get(p.id)
    expect(again?.versions).toHaveLength(3)
    expect(again?.currentVersionId).toBe(again?.versions.at(-1)?.id)
  })
})

describe('exportVersion', () => {
  it('返回自包含单文件：原始生成物 + 数据快照 + 桥；只加通知卡片，版本不动（EX-1/EX-3）', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    const out = await platform.exportVersion(p.id, 'vid1')

    expect(out.filename).toBe('demo-app-version-1.html')
    expect(out.html).toContain('MARKER-V1')
    expect(out.html).toContain('window.atoms=')
    expect(out.html).toContain('买咖啡豆')
    const after = (await store.get(p.id))!
    expect(after.versions).toHaveLength(2)
    expect(after.currentVersionId).toBe('vid2')
    const texts = after.cards.filter((c): c is NoticeCard => c.kind === 'notice').map((c) => c.text)
    expect(texts).toContain('已导出 Version 1（含当前数据快照）。')
  })

  it('不存在的项目或版本返回 404', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    expect((await errorCode(platform.exportVersion(p.id, 'nope'))).status).toBe(404)
    expect((await errorCode(platform.exportVersion('ghost', 'vid1'))).status).toBe(404)
  })
})


describe('导出：react 工程 zip（ADR-0031）', () => {
  it('react 版本导出为 zip：文件名 .zip、内容含 package.json 与 src/main.jsx；单文件版本仍是 HTML', async () => {
    const { store, platform } = await makeReady()
    const p = await seedProject(store)
    await store.update(p.id, (proj) => {
      proj.versions.push({ id: 'ver3', number: 3, title: 'v3', createdAt: '2026-01-01T00:00:03.000Z', source: 'model', artifactRef: 'v:ver3', sizeBytes: 100 })
    })
    await store.writeArtifact('v:ver3', serializeReactArtifact({
      'index.html': '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      'src/main.jsx': "import React from 'react';import { createRoot } from 'react-dom/client';import App from './App';createRoot(document.getElementById('root')).render(<App />);",
      'src/App.jsx': "import React from 'react';export default function App(){ return <div data-test='app'>v</div> }",
    }))
    const htmlOut = await platform.exportVersion(p.id, 'vid1')
    expect('html' in htmlOut ? htmlOut.filename : '').toMatch(/\.html$/)
    const zipOut = await platform.exportVersion(p.id, 'ver3')
    expect('bytes' in zipOut ? zipOut.filename : '').toMatch(/\.zip$/)
    if ('bytes' in zipOut) {
      const text = new TextDecoder().decode(zipOut.bytes)
      expect(text).toContain('package.json')
      expect(text).toContain('src/main.jsx')
    }
  })
})
