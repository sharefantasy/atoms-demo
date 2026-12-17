// 落库：一个项目一个 JSON 文件加一份清单，先写临时文件再改名替换，磁盘上永远是一份完整的快照。
// 对应决策：ADR-0005（单个服务进程、数据落在本地持久目录）、ADR-0017（文件存储）。
// 与 Atoms 的取舍：Atoms 的状态在它的云（数据库、文件存储）里；这里是一个目录里的文件，复制目录就是备份，没有需要运维的组件。

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  Language,
  Mode,
  Project,
  ProjectEvent,
  ProjectSummary,
} from '../../shared/types/platform'
import type { Config } from '../config'
import { ApiError } from './errors'

// 存储层：一个项目一个 JSON 文件，先写临时文件再改名，项目内修改串行，落盘之后才推事件（ADR-0005、ADR-0011）。
// 取舍：与 Atoms 的托管容器与云端存储不同，这里只落本地文件——单进程演示够用，且可以走查。

/** 项目 id、卡片 id 等的生成规则：UUID 去横线取前 12 位。 */
export function shortId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12)
}

interface ProjectFile {
  project: Project
  blobs: Record<string, string>
  appData: Record<string, string>
}

export interface Store {
  init(): Promise<void>
  list(): Promise<ProjectSummary[]>
  create(input: { name: string; mode: Mode; language: Language; preset: boolean }): Promise<Project>
  get(id: string): Promise<Project | null>
  update<T>(id: string, fn: (p: Project) => T): Promise<{ project: Project; result: T }>
  readArtifact(ref: string): Promise<string | null>
  writeArtifact(ref: string, html: string): Promise<void>
  copyArtifact(fromRef: string, toRef: string): Promise<void>
  /** 删除一个生成物（丢弃草稿时用）；契约之外补充的方法。 */
  deleteArtifact(ref: string): Promise<void>
  /** 删除整个项目：对话、版本、草稿、生成物与应用数据随项目文件一并删除（ADR-0026）；契约之外补充的方法。 */
  delete(id: string): Promise<void>
  getAppData(id: string, key: string): Promise<string | null>
  listAppData(id: string, prefix: string): Promise<Record<string, string>>
  setAppData(id: string, key: string, value: string): Promise<void>
  deleteAppData(id: string, target: { key: string } | { prefix: string }): Promise<void>
  subscribe(id: string, listener: (event: ProjectEvent) => void): () => void
  bytesUsed(): Promise<number>
}

export function createStore(config: Config, opts?: { now?: () => number }): Store {
  const now = opts?.now ?? Date.now
  const iso = () => new Date(now()).toISOString()
  const dir = config.dataDir
  const projectsDir = join(dir, 'projects')

  const cache = new Map<string, ProjectFile>()
  const locks = new Map<string, Promise<unknown>>()
  const listeners = new Map<string, Set<(event: ProjectEvent) => void>>()

  function projectPath(id: string): string {
    return join(projectsDir, `${id}.json`)
  }

  function summaryOf(file: ProjectFile): ProjectSummary {
    const p = file.project
    const current = p.currentVersionId
      ? (p.versions.find((v) => v.id === p.currentVersionId) ?? null)
      : null
    return {
      id: p.id,
      name: p.name,
      mode: p.mode,
      preset: p.preset,
      archived: p.archived === true,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      currentVersionNumber: current?.number ?? null,
      versionCount: p.versions.length,
      demo:
        p.versions.some((v) => v.source === 'demo') || p.drafts.some((d) => d.source === 'demo'),
    }
  }

  function listSummaries(): ProjectSummary[] {
    return [...cache.values()]
      .map(summaryOf)
      // 自己的项目在前、预置示例垫底（示例不该挤占"最近的项目"）；两组内部都按更新时间倒序
      .sort((a, b) => {
        if (a.preset !== b.preset) return a.preset ? 1 : -1
        return a.updatedAt < b.updatedAt ? 1 : -1
      })
  }

  async function writeFileAtomic(path: string, content: string): Promise<void> {
    const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, path)
  }

  async function persist(file: ProjectFile): Promise<void> {
    await writeFileAtomic(projectPath(file.project.id), JSON.stringify(file))
    await writeFileAtomic(join(dir, 'index.json'), JSON.stringify(listSummaries()))
  }

  /** 同一项目的修改串行；锁链不吞异常（排队者各自拿到自己的结果）。 */
  function withLock<R>(id: string, fn: () => Promise<R>): Promise<R> {
    const prev = locks.get(id) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    locks.set(
      id,
      run.catch(() => undefined),
    )
    return run
  }

  function emit(id: string, event: ProjectEvent): void {
    const set = listeners.get(id)
    if (!set) return
    for (const listener of set) {
      try {
        listener(event)
      } catch {
        // 订阅者的错误不影响落库与其它订阅者
      }
    }
  }

  /** 项目除 cards 外的快照，用于判断 Project 本身是否变化。 */
  function snapshot(p: Project): string {
    return JSON.stringify(p, (key, value) => (key === 'cards' ? undefined : value))
  }

  /** 按结构归属解析 ref 属于哪个项目；解析不到再按已有 blob 兜底。 */
  function resolveRefOwner(ref: string): ProjectFile | null {
    const id = ref.slice(2)
    for (const file of cache.values()) {
      const p = file.project
      if (p.versions.some((v) => v.id === id) || p.drafts.some((d) => d.id === id)) return file
      if (p.run?.id === id) return file
      if (p.race?.lanes.some((l) => l.id === id)) return file
    }
    for (const file of cache.values()) {
      if (ref in file.blobs) return file
    }
    return null
  }

  const store: Store = {
    async init() {
      await mkdir(projectsDir, { recursive: true })
      cache.clear()
      const entries = await readdir(projectsDir)
      for (const name of entries) {
        if (!name.endsWith('.json')) continue
        try {
          const raw = await readFile(join(projectsDir, name), 'utf8')
          const file = JSON.parse(raw) as ProjectFile
          if (file?.project?.id) cache.set(file.project.id, file)
        } catch {
          console.error(`[store] 项目文件无法读取，已跳过：${name}`)
        }
      }
      // 清单从项目文件重建（项目文件是唯一事实来源），index.json 只是落一份给人看
      await writeFileAtomic(join(dir, 'index.json'), JSON.stringify(listSummaries()))
      for (const name of entries) {
        if (name.endsWith('.tmp')) await rm(join(projectsDir, name), { force: true })
      }
    },

    async list() {
      return listSummaries()
    },

    async create(input) {
      const id = shortId()
      const nowIso = iso()
      const project: Project = {
        id,
        name: input.name,
        mode: input.mode,
        preset: input.preset,
        language: input.language,
        createdAt: nowIso,
        updatedAt: nowIso,
        currentVersionId: null,
        versions: [],
        drafts: [],
        queue: [],
        run: null,
        race: null,
        cards: [],
      }
      const file: ProjectFile = { project, blobs: {}, appData: {} }
      await withLock(id, async () => {
        cache.set(id, file)
        await persist(file)
      })
      emit(id, { type: 'project', project })
      return project
    },

    async get(id) {
      return cache.get(id)?.project ?? null
    },

    async update(id, fn) {
      return withLock(id, async () => {
        const file = cache.get(id)
        if (!file) throw new ApiError(404, 'not-found')
        const before = JSON.parse(JSON.stringify(file.project)) as Project
        const result = fn(file.project)
        file.project.updatedAt = iso()
        await persist(file)
        // 先落盘，后推事件；前后按内容对比决定推什么（宁可多推）
        if (snapshot(file.project) !== snapshot(before)) {
          emit(id, { type: 'project', project: file.project })
        }
        const beforeCards = new Map(before.cards.map((c) => [c.id, JSON.stringify(c)]))
        const changedCards = file.project.cards.filter(
          (c) => beforeCards.get(c.id) !== JSON.stringify(c),
        )
        if (changedCards.length > 0) emit(id, { type: 'cards', cards: changedCards })
        return { project: file.project, result }
      })
    },

    async readArtifact(ref) {
      const owner = resolveRefOwner(ref)
      if (!owner) return null
      return owner.blobs[ref] ?? null
    },

    async writeArtifact(ref, html) {
      const owner = resolveRefOwner(ref)
      if (!owner) throw new ApiError(404, 'not-found')
      await withLock(owner.project.id, async () => {
        owner.blobs[ref] = html
        await persist(owner)
      })
    },

    async copyArtifact(fromRef, toRef) {
      const source = resolveRefOwner(fromRef)
      const html = source?.blobs[fromRef]
      if (html === undefined) throw new ApiError(404, 'not-found')
      const owner = resolveRefOwner(toRef) ?? source
      if (!owner) throw new ApiError(404, 'not-found')
      await withLock(owner.project.id, async () => {
        owner.blobs[toRef] = html
        await persist(owner)
      })
    },

    async deleteArtifact(ref) {
      const owner = resolveRefOwner(ref)
      if (!owner || !(ref in owner.blobs)) return
      await withLock(owner.project.id, async () => {
        delete owner.blobs[ref]
        await persist(owner)
      })
    },

    async delete(id) {
      cache.delete(id)
      await rm(projectPath(id), { force: true })
      await writeFileAtomic(join(dir, 'index.json'), JSON.stringify(listSummaries()))
    },

    async getAppData(id, key) {
      return cache.get(id)?.appData[key] ?? null
    },

    async listAppData(id, prefix) {
      const data = cache.get(id)?.appData ?? {}
      return Object.fromEntries(Object.entries(data).filter(([k]) => k.startsWith(prefix)))
    },

    async setAppData(id, key, value) {
      await withLock(id, async () => {
        const file = cache.get(id)
        if (!file) throw new ApiError(404, 'not-found')
        file.appData[key] = value
        await persist(file)
      })
    },

    async deleteAppData(id, target) {
      await withLock(id, async () => {
        const file = cache.get(id)
        if (!file) return
        for (const k of Object.keys(file.appData)) {
          if ('key' in target ? k === target.key : k.startsWith(target.prefix)) {
            delete file.appData[k]
          }
        }
        await persist(file)
      })
    },

    subscribe(id, listener) {
      let set = listeners.get(id)
      if (!set) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      return () => {
        const current = listeners.get(id)
        if (!current) return
        current.delete(listener)
        if (current.size === 0) listeners.delete(id)
      }
    },

    async bytesUsed() {
      let total = 0
      for (const id of cache.keys()) {
        try {
          const s = await stat(projectPath(id))
          total += s.size
        } catch {
          // 文件缺失按 0 计
        }
      }
      return total
    },
  }

  return store
}
