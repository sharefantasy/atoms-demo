import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelGateway } from '../../server/agent/model/gateway'
import type { Pipeline } from '../../server/agent/pipeline'
import type { Config } from '../../server/config'
import { ApiError } from '../../server/platform/errors'
import { appDataSnapshot, createPlatform } from '../../server/platform/platform'
import { serializeReactArtifact } from '../../server/agent/artifact-files'
import { createStore, type Store } from '../../server/platform/store'
import type { ProjectEvent, RunState } from '../../shared/types/platform'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function makeConfig(dataDir: string, opts?: { perHour?: number; presets?: boolean; storage?: number }): Config {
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
      generationsPerHour: opts?.perHour ?? 100,
      artifactBytes: 100_000,
      storageBytes: opts?.storage ?? 10_000_000,
      verifyStepWaitMs: 100,
      probeCacheSeconds: 1,
      probeTimeoutSeconds: 1,
    },
    demoCardDelayMs: [0, 0],
    presetsEnabled: opts?.presets ?? false,
  }
}

interface PipelineCalls {
  start: string[]
  stop: string[]
  answer: string[]
  decide: string[]
  verification: string[]
  selectLane: string[]
  confirmRace: string[]
  dismissRace: string[]
  seedPresets: number
}

function fakePipeline(): { pipeline: Pipeline; calls: PipelineCalls } {
  const calls: PipelineCalls = {
    start: [],
    stop: [],
    answer: [],
    decide: [],
    verification: [],
    selectLane: [],
    confirmRace: [],
    dismissRace: [],
    seedPresets: 0,
  }
  const pipeline: Pipeline = {
    start: async (id) => {
      calls.start.push(id)
    },
    stop: async (id) => {
      calls.stop.push(id)
    },
    answer: async (id) => {
      calls.answer.push(id)
    },
    decide: async (id) => {
      calls.decide.push(id)
    },
    submitVerification: async (id) => {
      calls.verification.push(id)
    },
    selectLane: async (id) => {
      calls.selectLane.push(id)
    },
    confirmRace: async (id) => {
      calls.confirmRace.push(id)
    },
    dismissRace: async (id) => {
      calls.dismissRace.push(id)
    },
    seedPresets: async () => {
      calls.seedPresets++
    },
    demoExamples: () => [],
  }
  return { pipeline, calls }
}

const fakeGateway: ModelGateway = {
  status: () => ({ status: 'demo', reason: 'no-key', checkedAt: null }),
  probe: async () => ({ status: 'demo', reason: 'no-key', checkedAt: null }),
  complete: async () => {
    throw new Error('测试里不应调用 complete')
  },
}

function makeRun(overrides: Partial<RunState>): RunState {
  return {
    id: 'runX',
    kind: 'first',
    mode: 'build',
    source: 'model',
    status: 'running',
    step: 1,
    activity: '正在理解你的想法（第 1/8 步）',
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
    ...overrides,
  }
}

async function makeStore(): Promise<{ store: Store; dir: string; config: Config }> {
  const dir = await mkdtemp(join(tmpdir(), 'atoms-platform-'))
  dirs.push(dir)
  const config = makeConfig(dir)
  const store = createStore(config, { now: () => 1_700_000_000_000 })
  await store.init()
  return { store, dir, config }
}

async function makePlatform(store: Store, config: Config) {
  const { pipeline, calls } = fakePipeline()
  const platform = createPlatform({ store, config, gateway: fakeGateway, pipeline })
  await platform.ready // 启动恢复完成后再开始测试
  return { platform, calls }
}

/** 独立目录 + 已就绪的平台，可调每小时的次数上限、存储上限与预置开关。 */
async function makeReadyPlatform(opts?: { perHour?: number; presets?: boolean; storage?: number }) {
  const dir = await mkdtemp(join(tmpdir(), 'atoms-platform-'))
  dirs.push(dir)
  const config = makeConfig(dir, opts)
  const store = createStore(config)
  const created = await makePlatform(store, config)
  return { ...created, store, config }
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

describe('createProject', () => {
  it('建项目、加用户卡片、建 RunState 并启动运行', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)

    const p = await platform.createProject({ text: '做一个待办清单，可以添加和删除任务', mode: 'build', ip: '1.2.3.4' })
    expect(calls.start).toContain(p.id)
    expect(p.name).toBe('做一个待办清单，可以添加和删除任务')
    expect(p.language).toBe('zh')
    expect(p.cards).toHaveLength(1)
    expect(p.cards[0]).toMatchObject({ kind: 'user', state: 'accepted', mode: 'build', text: '做一个待办清单，可以添加和删除任务' })
    expect(p.run).toMatchObject({ kind: 'first', status: 'running', messageCardId: p.cards[0].id })
    // deadline = startedAt + runSeconds（60 秒）
    expect(p.run && Date.parse(p.run.deadline) - Date.parse(p.run.startedAt)).toBe(60_000)
    expect(p.cards[0].runId).toBe(p.run?.id)
  })

  it('英文句子判定为 en，名字取前 20 个码点', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const text = 'Build me a pomodoro timer app that keeps working'
    const p = await platform.createProject({ text, mode: 'build', ip: 'ip' })
    expect(p.language).toBe('en')
    expect(p.name).toBe(Array.from(text).slice(0, 20).join(''))
  })

  it('超过长度上限抛 message-too-long', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const err = await errorCode(platform.createProject({ text: 'a'.repeat(51), mode: 'build', ip: 'ip' }))
    expect(err.code).toBe('message-too-long')
    expect(err.params.max).toBe(50)
  })

  it('超过每小时生成次数抛 rate-limited', async () => {
    const { platform } = await makeReadyPlatform({ perHour: 2 })

    await platform.createProject({ text: '一', mode: 'build', ip: 'ip' })
    await platform.createProject({ text: '二', mode: 'build', ip: 'ip' })
    const err = await errorCode(platform.createProject({ text: '三', mode: 'build', ip: 'ip' }))
    expect(err.status).toBe(429)
    expect(err.code).toBe('rate-limited')
    expect(err.params.minutes).toBeGreaterThanOrEqual(1)
  })

  it('存储超上限抛 storage-full', async () => {
    const { platform } = await makeReadyPlatform({ storage: 10 })

    await platform.createProject({ text: '第一个项目', mode: 'build', ip: 'ip' })
    const err = await errorCode(platform.createProject({ text: '第二个项目', mode: 'build', ip: 'ip' }))
    expect(err.code).toBe('storage-full')
  })

  it('最近的项目：预置示例垫底，自己的项目在前，组内按更新时间倒序', async () => {
    const { store } = await makeStore()
    await store.create({ name: '预置一', mode: 'build', language: 'zh', preset: true })
    await store.create({ name: '我的旧', mode: 'build', language: 'zh', preset: false })
    await new Promise((r) => setTimeout(r, 5)) // 时间戳是毫秒精度：隔开，避免并列
    await store.create({ name: '我的新', mode: 'build', language: 'zh', preset: false })
    const names = (await store.list()).map((p) => p.name)
    expect(names).toEqual(['我的新', '我的旧', '预置一'])
  })
})

describe('postMessage 与队列', () => {
  it('忙时入队并返回位置；队列满抛 queue-full', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    const r1 = await platform.postMessage(p.id, '第二条', 'ip')
    expect(r1).toEqual({ queued: true, position: 1 })
    const r2 = await platform.postMessage(p.id, '第三条', 'ip')
    expect(r2).toEqual({ queued: true, position: 2 })

    const err = await errorCode(platform.postMessage(p.id, '第四条', 'ip'))
    expect(err.code).toBe('queue-full')
    const after = await store.get(p.id)
    expect(after?.queue).toHaveLength(2)
    expect(after?.queue[0]).toMatchObject({ text: '第二条' })
    // 排队的用户卡片与队列项共用 id，state 为 queued
    const card = after?.cards.find((c) => c.id === after?.queue[0].id)
    expect(card?.kind === 'user' ? card.state : undefined).toBe('queued')
  })

  it('空闲时消息直接开始一次 edit 运行', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    // 结束第一次运行
    await store.update(p.id, (proj) => {
      proj.run = null
    })
    const r = await platform.postMessage(p.id, '改一下颜色', 'ip')
    expect(r).toEqual({ queued: false })
    const after = await store.get(p.id)
    expect(after?.run).toMatchObject({ kind: 'edit', messageCardId: after?.cards.at(-1)?.id })
    expect(calls.start.filter((id) => id === p.id)).toHaveLength(2)
  })

  it('settle 出队下一条：卡片 accepted、建 edit 运行并启动', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    await platform.postMessage(p.id, '排队的消息', 'ip')
    await store.update(p.id, (proj) => {
      proj.run = null
    })

    await platform.settle(p.id)

    const after = await store.get(p.id)
    expect(after?.queue).toHaveLength(0)
    const card = after?.cards.find((c) => c.kind === 'user' && c.text === '排队的消息')
    expect(card?.kind === 'user' ? card.state : undefined).toBe('accepted')
    expect(after?.run).toMatchObject({ kind: 'edit' })
    expect(calls.start.filter((id) => id === p.id)).toHaveLength(2)
  })

  it('removeFromQueue 删队列项并把用户卡片标 removed', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    const r = await platform.postMessage(p.id, '要删的一条', 'ip')
    expect(r.queued).toBe(true)
    const itemId = (await store.get(p.id))?.queue[0].id ?? ''

    await platform.removeFromQueue(p.id, itemId)

    const after = await store.get(p.id)
    expect(after?.queue).toHaveLength(0)
    const card = after?.cards.find((c) => c.id === itemId)
    expect(card?.kind === 'user' ? card.state : undefined).toBe('removed')

    const err = await errorCode(platform.removeFromQueue(p.id, itemId))
    expect(err.code).toBe('not-found')
  })
})

describe('stop / answer / decide / race / verification', () => {
  it('没有在跑的抛 conflict；在跑的委托 pipeline', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    await platform.stop(p.id)
    expect(calls.stop).toContain(p.id)

    await store.update(p.id, (proj) => {
      proj.run = null
    })
    const err = await errorCode(platform.stop(p.id))
    expect(err.code).toBe('conflict')
  })

  it('answer 与 decide 校验 waitingFor 后委托', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'plan', ip: 'ip' })

    const errEarly = await errorCode(platform.answer(p.id, 'q1', 'opt1'))
    expect(errEarly.code).toBe('conflict')

    await store.update(p.id, (proj) => {
      proj.run = makeRun({ id: 'run1', status: 'waiting', waitingFor: 'question' })
    })
    await platform.answer(p.id, 'q1', 'opt1')
    expect(calls.answer).toContain(p.id)

    await store.update(p.id, (proj) => {
      proj.run = makeRun({ id: 'run1', status: 'waiting', waitingFor: 'approval' })
    })
    const errWrong = await errorCode(platform.answer(p.id, 'q1', 'opt1'))
    expect(errWrong.code).toBe('conflict')

    await platform.decide(p.id, 'p1', 'approve')
    expect(calls.decide).toContain(p.id)
  })

  it('赛马三个动作校验 race 状态后委托', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'race', ip: 'ip' })

    const errNoRace = await errorCode(platform.selectLane(p.id, 'lane1'))
    expect(errNoRace.code).toBe('conflict')

    await store.update(p.id, (proj) => {
      proj.race = {
        status: 'choosing',
        startedAt: 't',
        messageCardId: 'uc1',
        specCardId: 'sc1',
        lanes: [],
        selectedLaneId: 'lane1',
      }
    })
    await platform.selectLane(p.id, 'lane1')
    await platform.confirmRace(p.id)
    expect(calls.selectLane).toContain(p.id)
    expect(calls.confirmRace).toContain(p.id)

    await store.update(p.id, (proj) => {
      if (!proj.race) throw new Error('race 应当存在')
      proj.race.status = 'nonePassed'
      proj.race.selectedLaneId = null
    })
    await platform.dismissRace(p.id)
    expect(calls.dismissRace).toContain(p.id)
  })

  it('verification：结构不对抛 bad-request；运行对不上抛 conflict；对得上则委托', async () => {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    const errBad = await errorCode(
      platform.submitVerification(p.id, { runId: 'run1' } as never),
    )
    expect(errBad.code).toBe('bad-request')

    await store.update(p.id, (proj) => {
      proj.run = makeRun({ id: 'run1', status: 'waiting', waitingFor: 'verification' })
    })
    const errWrongRun = await errorCode(
      platform.submitVerification(p.id, {
        runId: 'other',
        rendered: true,
        errors: [],
        results: [{ criterion: 'c', kind: 'interaction', passed: true, error: '' }],
      }),
    )
    expect(errWrongRun.code).toBe('conflict')

    await platform.submitVerification(p.id, {
      runId: 'run1',
      rendered: true,
      errors: [],
      results: [{ criterion: 'c', kind: 'interaction', passed: true, error: '' }],
    })
    expect(calls.verification).toContain(p.id)

    // 赛马：主运行已被赛马状态取代，等待验证的是一路
    await store.update(p.id, (proj) => {
      proj.run = null
      proj.race = {
        status: 'racing',
        startedAt: new Date().toISOString(),
        messageCardId: '',
        specCardId: '',
        selectedLaneId: null,
        lanes: [
          {
            id: 'lane1',
            index: 0,
            source: 'model',
            status: 'waiting',
            step: 6,
            activity: '',
            retry: null,
            modelWait: null,
            queuePosition: null,
            failedCount: 0,
            best: false,
            title: '第一路',
            artifactRef: 'r:lane1',
            verificationPlan: { checks: [] },
            report: null,
            draftId: null,
          },
        ],
      }
    })
    const errLaneNotWaiting = await errorCode(
      platform.submitVerification(p.id, { runId: 'lane-other', rendered: true, errors: [], results: [] }),
    )
    expect(errLaneNotWaiting.code).toBe('conflict')
    await platform.submitVerification(p.id, { runId: 'lane1', rendered: true, errors: [], results: [] })
    expect(calls.verification).toHaveLength(2)
  })
})

describe('草稿', () => {
  async function withDraft(stoppedAtStep = 4) {
    const { store, config } = await makeStore()
    const { platform, calls } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    await store.update(p.id, (proj) => {
      proj.drafts.push({
        id: 'dr1',
        reason: 'stopped',
        stoppedAtStep,
        failedItems: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        source: 'model',
        kind: 'edit',
        title: '未完成的草稿',
        artifactRef: 'd:dr1',
        continuable: true,
        status: 'open',
        spec: null,
        plan: null,
        verificationPlan: null,
        baseVersionNumber: null,
        messageText: '第一句',
      })
      proj.cards.push({
        id: 'dc1',
        kind: 'draft',
        createdAt: '2026-01-01T00:00:00.000Z',
        runId: null,
        source: 'model',
        status: 'continuable',
        draftId: 'dr1',
        reason: 'stopped',
        stoppedAtStep: 4,
        failedItems: [],
        title: '未完成的草稿',
      })
    })
    await store.writeArtifact('d:dr1', '<html>草稿预览</html>')
    return { store, config, platform, calls, p }
  }

  it('忙时 continueDraft 抛 conflict', async () => {
    const { platform, p } = await withDraft()
    const err = await errorCode(platform.continueDraft(p.id, 'dr1'))
    expect(err.code).toBe('conflict')
  })

  it('空闲时从草稿继续：草稿 continued、run kind continue、停在构建步就从构建步开始', async () => {
    const { store, platform, calls, p } = await withDraft()
    await store.update(p.id, (proj) => {
      proj.run = null
    })
    await platform.continueDraft(p.id, 'dr1', '再改改')
    const after = await store.get(p.id)
    expect(after?.drafts.find((d) => d.id === 'dr1')?.status).toBe('continued')
    const draftCard = after?.cards.find((c) => c.kind === 'draft' && c.draftId === 'dr1')
    expect(draftCard?.kind === 'draft' ? draftCard.status : undefined).toBe('continued')
    expect(after?.run).toMatchObject({ kind: 'continue', fromDraftId: 'dr1', step: 4 })
    const userCard = after?.cards.at(-1)
    expect(userCard?.kind === 'user' ? userCard.text : undefined).toBe('再改改')
    expect(calls.start.filter((id) => id === p.id)).toHaveLength(2)
  })

  it('停在规格或计划的草稿从那一步接着做；停在检查、验证、验收的草稿也从构建步开始（实测 2026-12-17：停在验证步的草稿从验证步接着跑，拿到的生成物是空的）', async () => {
    for (const [stoppedAtStep, expected] of [
      [2, 2],
      [3, 3],
      [5, 4],
      [6, 4],
      [7, 4],
    ]) {
      const { store, platform, p } = await withDraft(stoppedAtStep)
      await store.update(p.id, (proj) => {
        proj.run = null
      })
      await platform.continueDraft(p.id, 'dr1', '再改改')
      const after = await store.get(p.id)
      expect(after?.run?.step, `草稿停在第 ${stoppedAtStep} 步`).toBe(expected)
    }
  })

  it('discardDraft：草稿与卡片标 discarded、生成物删除', async () => {
    const { store, platform, p } = await withDraft()
    await store.update(p.id, (proj) => {
      proj.run = null
    })
    await platform.discardDraft(p.id, 'dr1')
    const after = await store.get(p.id)
    expect(after?.drafts.find((d) => d.id === 'dr1')?.status).toBe('discarded')
    const draftCard = after?.cards.find((c) => c.kind === 'draft' && c.draftId === 'dr1')
    expect(draftCard?.kind === 'draft' ? draftCard.status : undefined).toBe('discarded')
    expect(await store.readArtifact('d:dr1')).toBeNull()
    const err = await errorCode(platform.discardDraft(p.id, 'missing'))
    expect(err.code).toBe('not-found')
  })
})

describe('启动恢复', () => {
  it('running 的运行按 restarted 存草稿，run 清空，生成物保留', async () => {
    const { store, config } = await makeStore()
    const p = await store.create({ name: '恢复一', mode: 'build', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.cards.push({
        id: 'uc1',
        kind: 'user',
        createdAt: 't',
        runId: null,
        text: '做一个番茄钟',
        mode: 'build',
        state: 'accepted',
      })
      proj.run = makeRun({ id: 'run1', step: 4, messageCardId: 'uc1', artifactRef: 'r:run1' })
    })
    await store.writeArtifact('r:run1', '<html>候选</html>')

    const { platform, calls } = await makePlatform(store, config)
    await platform.ready

    const after = await store.get(p.id)
    expect(after?.run).toBeNull()
    const draft = after?.drafts.find((d) => d.reason === 'restarted')
    expect(draft).toMatchObject({
      stoppedAtStep: 4,
      artifactRef: 'r:run1',
      continuable: true,
      status: 'open',
      messageText: '做一个番茄钟',
    })
    expect(
      after?.cards.some((c) => c.kind === 'draft' && c.draftId === draft?.id && c.status === 'continuable'),
    ).toBe(true)
    expect(await store.readArtifact('r:run1')).toBe('<html>候选</html>')
    // 恢复不重新启动运行
    expect(calls.start).not.toContain(p.id)
  })

  it('等待用户的运行原样保留并重新挂上', async () => {
    const { store, config } = await makeStore()
    const p = await store.create({ name: '恢复二', mode: 'plan', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.run = makeRun({ id: 'run1', status: 'waiting', waitingFor: 'approval', step: 3 })
    })

    const { platform, calls } = await makePlatform(store, config)
    await platform.ready

    const after = await store.get(p.id)
    expect(after?.run).toMatchObject({ status: 'waiting', waitingFor: 'approval', id: 'run1' })
    expect(after?.drafts).toHaveLength(0)
    expect(calls.start).toContain(p.id)
  })

  it('等待行为验证的运行也按 restarted 存草稿', async () => {
    const { store, config } = await makeStore()
    const p = await store.create({ name: '恢复三', mode: 'build', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.run = makeRun({
        id: 'run1',
        status: 'waiting',
        waitingFor: 'verification',
        artifactRef: 'r:run1',
        verificationPlan: { checks: [] },
      })
    })
    await store.writeArtifact('r:run1', '<html>候选</html>')

    const { platform } = await makePlatform(store, config)
    await platform.ready

    const after = await store.get(p.id)
    expect(after?.run).toBeNull()
    expect(after?.drafts[0]).toMatchObject({ reason: 'restarted', verificationPlan: { checks: [] } })
  })

  it('赛马 racing 恢复：未结束的路存草稿，race 清空', async () => {
    const { store, config } = await makeStore()
    const p = await store.create({ name: '恢复四', mode: 'race', language: 'zh', preset: false })
    await store.update(p.id, (proj) => {
      proj.race = {
        status: 'racing',
        startedAt: 't',
        messageCardId: 'uc1',
        specCardId: 'sc1',
        lanes: [
          {
            id: 'lane1',
            index: 0,
            source: 'model',
            status: 'running',
            step: 4,
            activity: 'a',
            retry: null,
            modelWait: null,
            queuePosition: null,
            failedCount: 0,
            best: false,
            title: '第一路',
            artifactRef: 'r:lane1',
            verificationPlan: null,
            report: null,
            draftId: null,
          },
          {
            id: 'lane2',
            index: 1,
            source: 'model',
            status: 'passed',
            step: 8,
            activity: 'a',
            retry: null,
            modelWait: null,
            queuePosition: null,
            failedCount: 0,
            best: true,
            title: '第二路',
            artifactRef: 'r:lane2',
            verificationPlan: null,
            report: null,
            draftId: null,
          },
        ],
        selectedLaneId: null,
      }
    })

    const { platform } = await makePlatform(store, config)
    await platform.ready

    const after = await store.get(p.id)
    expect(after?.race).toBeNull()
    expect(after?.drafts).toHaveLength(1)
    expect(after?.drafts[0]).toMatchObject({ reason: 'restarted', stoppedAtStep: 4, kind: 'first' })
    expect(after?.drafts[0].artifactRef).toBe('r:lane1')
  })

  it('清单为空且开启预置时调用 seedPresets', async () => {
    const { platform, calls } = await makeReadyPlatform() // presetsEnabled false
    expect(calls.seedPresets).toBe(0)

    const withPresets = await makeReadyPlatform({ presets: true })
    expect(withPresets.calls.seedPresets).toBe(1)
  })
})

describe('readArtifactHtml 与 appData', () => {
  it('注入运行时后返回；不存在的 ref 返回 null', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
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
    await store.writeArtifact('v:ver1', '<html><head></head><body>hi</body></html>')

    const found = await platform.readArtifactHtml(p.id, 'v:ver1', 'preview')
    expect(found?.html).toContain('window.atoms')
    expect(found?.html).toContain('<body>hi</body>')
    expect(await platform.readArtifactHtml(p.id, 'v:missing', 'preview')).toBeNull()
  })

  it('appData：单条超 64KB 抛 bad-request，转发存取', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    await platform.setAppData(p.id, 'tasks', JSON.stringify(['买牛奶']))
    expect(await platform.getAppData(p.id, 'tasks')).toBe(JSON.stringify(['买牛奶']))
    expect(await platform.listAppData(p.id, '')).toEqual({ tasks: JSON.stringify(['买牛奶']) })

    const err = await errorCode(platform.setAppData(p.id, 'big', 'x'.repeat(64 * 1024 + 1)))
    expect(err.code).toBe('bad-request')

    await platform.deleteAppData(p.id, { key: 'tasks' })
    expect(await platform.getAppData(p.id, 'tasks')).toBeNull()
  })

  it('appDataSnapshot（ADR-0030）：preview 取无前缀键、verify 取 verify: 键并去前缀；超 256KB 退化为空', () => {
    const all = {
      'todo.tasks': '[1]',
      'theme': 'dark',
      'verify:todo.tasks': '[2]',
      'verify:count': '3',
    }
    expect(appDataSnapshot(all, 'preview')).toEqual({ 'todo.tasks': '[1]', theme: 'dark' })
    expect(appDataSnapshot(all, 'verify')).toEqual({ 'todo.tasks': '[2]', count: '3' })

    const big: Record<string, string> = { k: 'x'.repeat(256 * 1024) }
    expect(appDataSnapshot(big, 'preview')).toEqual({})
  })

  it('readArtifactHtml 注入的快照随模式走（ADR-0030）', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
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
    await store.writeArtifact('v:ver1', '<html><head></head><body>hi</body></html>')
    await platform.setAppData(p.id, 'todo.tasks', '["preview-only"]')
    await platform.setAppData(p.id, 'verify:todo.tasks', '["verify-only"]')

    const preview = await platform.readArtifactHtml(p.id, 'v:ver1', 'preview')
    const verify = await platform.readArtifactHtml(p.id, 'v:ver1', 'verify')
    expect(preview?.html).toContain('window.__ATOMS_DATA__={"todo.tasks":"[\\"preview-only\\"]"}')
    expect(preview?.html).not.toContain('verify-only')
    expect(verify?.html).toContain('window.__ATOMS_DATA__={"todo.tasks":"[\\"verify-only\\"]"}')
    expect(verify?.html).not.toContain('preview-only')
  })

  it('react 多文件产物：readArtifactHtml 装配出带注册表与 vendored React 的页面，运行时照常注入（ADR-0031）', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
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
    await store.writeArtifact(
      'v:ver1',
      serializeReactArtifact({
        'index.html': '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
        'src/main.jsx': "import { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')).render(<App />);",
        'src/App.jsx': "import React from 'react';\nexport default function App(){ return <button data-test='inc'>0</button> }",
      }),
    )
    const found = await platform.readArtifactHtml(p.id, 'v:ver1', 'preview')
    expect(found?.html).toContain('__atomsDefine("src/main.jsx"')
    expect(found?.html).toContain('window.ReactDOM')
    expect(found?.html).toContain('window.__ATOMS_BOOT__')
    expect(found?.html).toContain('data-test')
  })
})

describe('事件订阅', () => {
  it('update 之后订阅者收到事件', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    const events: ProjectEvent[] = []
    const unsubscribe = platform.subscribe(p.id, (e) => events.push(e))
    await store.update(p.id, (proj) => {
      proj.name = '改名'
    })
    unsubscribe()
    await store.update(p.id, (proj) => {
      proj.name = '再改名'
    })

    expect(events.length).toBe(1)
    expect(events[0].type).toBe('project')
  })
})

describe('删除与归档（ADR-0026）', () => {
  it('归档往返：archived 写进项目与列表摘要；取消归档恢复', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    const archived = await platform.setProjectArchived(p.id, true)
    expect(archived.archived).toBe(true)
    expect((await store.get(p.id))?.archived).toBe(true)
    expect((await store.list()).find((s) => s.id === p.id)?.archived).toBe(true)

    const restored = await platform.setProjectArchived(p.id, false)
    expect(restored.archived).toBe(false)
    expect((await store.list()).find((s) => s.id === p.id)?.archived).toBe(false)
  })

  it('删除：项目从缓存与列表消失', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    await store.update(p.id, (proj) => {
      proj.run = null
    })

    await platform.deleteProject(p.id)

    expect(await store.get(p.id)).toBeNull()
    expect((await store.list()).find((s) => s.id === p.id)).toBeUndefined()
    const err = await errorCode(platform.deleteProject(p.id))
    expect(err.code).toBe('not-found')
  })

  it('预置示例不可删（preset-locked）；有运行在跑不可删（busy）', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)

    const preset = await store.create({ name: '示例', mode: 'build', language: 'zh', preset: true })
    const errPreset = await errorCode(platform.deleteProject(preset.id))
    expect(errPreset.code).toBe('preset-locked')

    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    const errBusy = await errorCode(platform.deleteProject(p.id))
    expect(errBusy.code).toBe('busy')
  })
})

describe('每轮组合（ADR-0028）', () => {
  it('创建项目带 plan-race：运行与用户卡片都是本轮值', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '做一个待办清单', mode: 'plan-race', ip: 'ip' })
    expect(p.run?.mode).toBe('plan-race')
    expect(p.cards[0]?.kind === 'user' ? p.cards[0].mode : undefined).toBe('plan-race')
    expect(p.mode).toBe('plan-race')
  })

  it('跟进消息带 mode：运行、卡片与项目的展示口径都换成本轮值；不带则沿用', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })
    await store.update(p.id, (proj) => {
      proj.run = null
    })

    await platform.postMessage(p.id, '改一下', 'ip', 'race')
    let after = await store.get(p.id)
    expect(after?.run?.mode).toBe('race')
    expect(after?.mode).toBe('race')
    const card = after?.cards.at(-1)
    expect(card?.kind === 'user' ? card.mode : undefined).toBe('race')

    await store.update(p.id, (proj) => {
      proj.run = null
    })
    await platform.postMessage(p.id, '再改一下', 'ip')
    after = await store.get(p.id)
    // 不带 mode 的消息沿用项目当前值（与旧行为一致）
    expect(after?.run?.mode).toBe('race')
  })

  it('排队消息带 mode：出队后的运行用排队时的值', async () => {
    const { store, config } = await makeStore()
    const { platform } = await makePlatform(store, config)
    const p = await platform.createProject({ text: '第一句', mode: 'build', ip: 'ip' })

    await platform.postMessage(p.id, '排队的这句用赛马', 'ip', 'race')
    await store.update(p.id, (proj) => {
      proj.run = null
    })
    await platform.settle(p.id)

    const after = await store.get(p.id)
    expect(after?.run?.mode).toBe('race')
    expect(after?.mode).toBe('race')
  })
})
