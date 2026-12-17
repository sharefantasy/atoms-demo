import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Config } from '../../server/config'
import { ApiError } from '../../server/platform/errors'
import { createStore } from '../../server/platform/store'
import type { Card, ProjectEvent, Version } from '../../shared/types/platform'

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
      messageChars: 100,
      queueLength: 5,
      draftsKept: 10,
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

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function makeStore() {
  const dir = await mkdtemp(join(tmpdir(), 'atoms-store-'))
  dirs.push(dir)
  const store = createStore(makeConfig(dir), { now: () => 1_700_000_000_000 })
  await store.init()
  return { store, dir }
}

describe('store 创建与清单', () => {
  it('create 落盘项目文件与 index.json，list 返回推导的摘要', async () => {
    const { store, dir } = await makeStore()
    const p = await store.create({ name: '待办清单', mode: 'build', language: 'zh', preset: false })

    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      id: p.id,
      name: '待办清单',
      mode: 'build',
      preset: false,
      currentVersionNumber: null,
      versionCount: 0,
      demo: false,
    })

    const raw = JSON.parse(await readFile(join(dir, 'projects', `${p.id}.json`), 'utf8')) as {
      project: { id: string }
      blobs: Record<string, string>
      appData: Record<string, string>
    }
    expect(raw.project.id).toBe(p.id)
    expect(raw.blobs).toEqual({})
    expect(raw.appData).toEqual({})
    expect(JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'))).toHaveLength(1)
  })

  it('demo 标记来自版本或草稿的 source', async () => {
    const { store } = await makeStore()
    const p = await store.create({ name: 'x', mode: 'build', language: 'zh', preset: false })
    const version: Version = {
      id: 'ver1',
      number: 1,
      title: 'v1',
      createdAt: 't',
      source: 'demo',
      artifactRef: 'v:ver1',
      sizeBytes: 1,
    }
    await store.update(p.id, (proj) => {
      proj.versions.push(version)
      proj.currentVersionId = 'ver1'
    })
    const summary = (await store.list())[0]
    expect(summary.demo).toBe(true)
    expect(summary.currentVersionNumber).toBe(1)
    expect(summary.versionCount).toBe(1)
  })
})

describe('store 更新与事件', () => {
  it('update 先落盘后推事件', async () => {
    const { store, dir } = await makeStore()
    const p = await store.create({ name: '旧名', mode: 'build', language: 'zh', preset: false })

    const events: ProjectEvent[] = []
    store.subscribe(p.id, (e) => {
      events.push(e)
      if (e.type === 'project') {
        // 推 project 事件时，磁盘上必须已经是新内容
        const raw = readFileSync(join(dir, 'projects', `${p.id}.json`), 'utf8')
        expect((JSON.parse(raw) as { project: { name: string } }).project.name).toBe('新名')
      }
    })

    await store.update(p.id, (proj) => {
      proj.name = '新名'
    })

    expect(events[0]?.type).toBe('project')
    const after = await store.get(p.id)
    expect(after?.name).toBe('新名')
  })

  it('cards 事件只推新增或变化的卡片', async () => {
    const { store } = await makeStore()
    const p = await store.create({ name: 'x', mode: 'build', language: 'zh', preset: false })
    const card: Card = {
      id: 'uc1',
      kind: 'user',
      createdAt: 't',
      runId: null,
      text: '第一句',
      mode: 'build',
      state: 'accepted',
    }

    const cardEvents: ProjectEvent[] = []
    store.subscribe(p.id, (e) => {
      if (e.type === 'cards') cardEvents.push(e)
    })

    await store.update(p.id, (proj) => {
      proj.cards.push(card)
    })
    await store.update(p.id, (proj) => {
      const target = proj.cards.find((c) => c.id === 'uc1')
      if (target?.kind === 'user') target.state = 'removed'
    })

    expect(cardEvents).toHaveLength(2)
    expect(cardEvents[1].cards).toHaveLength(1)
    expect(cardEvents[1].cards[0]).toMatchObject({ id: 'uc1', state: 'removed' })
  })

  it('同一项目的 update 串行执行', async () => {
    const { store } = await makeStore()
    const p = await store.create({ name: 'x', mode: 'build', language: 'zh', preset: false })
    await Promise.all([
      store.update(p.id, (proj) => {
        proj.name = '第一次'
      }),
      store.update(p.id, (proj) => {
        proj.name = '第二次'
      }),
    ])
    expect((await store.get(p.id))?.name).toBe('第二次')
  })

  it('不存在的项目抛 not-found', async () => {
    const { store } = await makeStore()
    const err = await store.update('nope', () => 'x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(404)
    expect((err as ApiError).code).toBe('not-found')
  })
})

describe('store 生成物', () => {
  it('写、读、复制、删除', async () => {
    const { store } = await makeStore()
    const p = await store.create({ name: 'x', mode: 'build', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.versions.push({
        id: 'ver1',
        number: 1,
        title: 'v1',
        createdAt: 't',
        source: 'model',
        artifactRef: 'v:ver1',
        sizeBytes: 10,
      })
    })

    await store.writeArtifact('v:ver1', '<html>1</html>')
    expect(await store.readArtifact('v:ver1')).toBe('<html>1</html>')

    await store.copyArtifact('v:ver1', 'd:draft1')
    expect(await store.readArtifact('d:draft1')).toBe('<html>1</html>')

    await store.deleteArtifact('d:draft1')
    expect(await store.readArtifact('d:draft1')).toBeNull()
    expect(await store.readArtifact('v:missing')).toBeNull()
  })
})

describe('store appData', () => {
  it('读写、按前缀列出、按 key 与前缀删除', async () => {
    const { store } = await makeStore()
    const p = await store.create({ name: 'x', mode: 'build', language: 'zh', preset: false })

    expect(await store.getAppData(p.id, 'tasks')).toBeNull()
    await store.setAppData(p.id, 'tasks', '[]')
    await store.setAppData(p.id, 'pref:theme', 'dark')
    expect(await store.getAppData(p.id, 'tasks')).toBe('[]')
    expect(await store.listAppData(p.id, 'pref:')).toEqual({ 'pref:theme': 'dark' })

    await store.deleteAppData(p.id, { key: 'tasks' })
    expect(await store.getAppData(p.id, 'tasks')).toBeNull()

    await store.setAppData(p.id, 'a:1', '1')
    await store.setAppData(p.id, 'a:2', '2')
    await store.deleteAppData(p.id, { prefix: 'a:' })
    expect(await store.listAppData(p.id, '')).toEqual({ 'pref:theme': 'dark' })
  })
})

describe('store 重启恢复', () => {
  it('新建一个 store 指向同一目录后数据还在', async () => {
    const { store, dir } = await makeStore()
    const p = await store.create({ name: '持久', mode: 'plan', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.cards.push({
        id: 'uc1',
        kind: 'user',
        createdAt: 't',
        runId: null,
        text: '第一句',
        mode: 'plan',
        state: 'accepted',
      })
    })
    await store.setAppData(p.id, 'k', 'v')
    await store.update(p.id, (proj) => {
      proj.versions.push({
        id: 'ver1',
        number: 1,
        title: 'v1',
        createdAt: 't',
        source: 'model',
        artifactRef: 'v:ver1',
        sizeBytes: 1,
      })
    })
    await store.writeArtifact('v:ver1', '<html>占位</html>')

    const store2 = createStore(makeConfig(dir))
    await store2.init()
    const after = await store2.get(p.id)
    expect(after?.name).toBe('持久')
    expect(after?.cards).toHaveLength(1)
    expect(await store2.getAppData(p.id, 'k')).toBe('v')
    expect((await store2.list())).toHaveLength(1)
    expect(await store2.readArtifact('v:ver1')).toBe('<html>占位</html>')
  })
})
