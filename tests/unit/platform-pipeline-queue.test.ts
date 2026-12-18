// 平台层 × 流水线的接缝：两层都用真实实现装配起来（方式同 server/runtime.ts）。
// 两层各自的单元测试里对方都是假对象，"上一轮收尾时取出排队的下一条"这条路径只有接起来才走得到。
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPipeline, type Pipeline } from '../../server/agent/pipeline'
import { createPlatform } from '../../server/platform/platform'
import { createStore } from '../../server/platform/store'
import { EDIT_CHANGE_JSON, EDIT_QUESTION_JSON, GOOD_FILES_JSON, PATCH_JSON, PLAN_JSON, SPEC_JSON, fakeGatewayByPrompt, testConfig } from './agent-testkit'

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('aborted'))
      },
      { once: true },
    )
  })

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('平台层 × 流水线：队列的衔接', () => {
  it('上一轮收尾时取出的排队消息会被接着执行：两条排队的消息一条改出 Version 2，一条只得到回答', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'atoms-seam-'))
    dirs.push(dir)
    const config = { ...testConfig({ queueWaitSeconds: 30, runSeconds: 30 }), dataDir: dir, presetsEnabled: false }
    const store = createStore(config)
    const gateway = fakeGatewayByPrompt({
      spec: SPEC_JSON,
      plan: PLAN_JSON,
      code: GOOD_FILES_JSON,
      editDecide: (nth) => (nth === 0 ? EDIT_CHANGE_JSON : EDIT_QUESTION_JSON),
      patch: PATCH_JSON,
    })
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
    holder.pipeline = createPipeline({
      store,
      config,
      gateway,
      onSettled: (id) => platform.settle(id),
      sleep: abortableSleep,
    })
    await platform.ready

    const project = await platform.createProject({ text: '做一个待办清单', mode: 'build', ip: 'ip' })
    const id = project.id
    const first = await platform.postMessage(id, '加一个筛选', 'ip')
    const second = await platform.postMessage(id, '这里为什么用蓝色？', 'ip')
    expect(first.queued && second.queued).toBe(true)
    expect((await store.get(id))?.queue).toHaveLength(2)

    // 扮演浏览器：谁在等验证，就交一份全部通过的结果
    const deadline = Date.now() + 20_000
    for (;;) {
      const p = await store.get(id)
      if (!p) throw new Error('项目不见了')
      const run = p.run
      if (!run && p.queue.length === 0 && p.versions.length >= 2) break
      if (run?.status === 'waiting' && run.waitingFor === 'verification') {
        await platform.submitVerification(id, {
          runId: run.id,
          rendered: true,
          errors: [],
          results: (run.verificationPlan?.checks ?? []).map((c) => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' })),
        })
      }
      if (Date.now() > deadline) throw new Error(`队列没有跑完：run=${JSON.stringify(run && { status: run.status, step: run.step, waitingFor: run.waitingFor })} queue=${p.queue.length} versions=${p.versions.length}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    const p = await store.get(id)
    expect(p?.run).toBeNull()
    expect(p?.queue).toHaveLength(0)
    expect(p?.versions.map((v) => v.number)).toEqual([1, 2])
    expect(p?.drafts).toHaveLength(0)
    const answer = [...(p?.cards ?? [])].reverse().find((c) => c.kind === 'answer')
    expect(answer && answer.kind === 'answer' && answer.text).toBe('这是回答。')
    const states = (p?.cards ?? []).filter((c) => c.kind === 'user').map((c) => (c.kind === 'user' ? c.state : ''))
    expect(states).toEqual(['accepted', 'accepted', 'accepted'])
  })
})
