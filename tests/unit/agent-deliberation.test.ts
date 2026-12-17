// 双层智能体的数据与大脑（ADR-0023）：简报与意见不重试、失败不致命；汇总可选、出错即置空；演示场景的研讨记录自洽。
import { describe, expect, it, vi } from 'vitest'
import { TEAM_NAMES } from '../../shared/team'
import type { ChatMessage, ModelGateway } from '../../server/agent/model/gateway'
import type { BriefInput, Perspective, PerspectiveInput, SpecInput } from '../../server/agent/brain'
import { BudgetError, ContentError, DemoLimitationError } from '../../server/agent/brain'
import { createDemoBrain } from '../../server/agent/brain-demo'
import { createModelBrain } from '../../server/agent/brain-model'
import { scenarios } from '../../server/agent/demo/scenarios'
import { briefMessages, perspectiveMessages, specMessages } from '../../server/agent/prompts'
import { testConfig } from './agent-testkit'

function gatewayWith(...replies: string[]) {
  const complete = vi.fn(async (): Promise<{ content: string; finishReason: 'stop' | 'length' | null; channel: 'primary' | 'backup' }> => {
    return { content: replies.shift() ?? '', finishReason: 'stop', channel: 'primary' }
  })
  const status = { status: 'demo' as const, reason: 'no-key' as const, checkedAt: null }
  const gateway: ModelGateway = { status: () => status, probe: async () => status, complete }
  return { gateway, complete }
}

const hooks = { onQueue: () => undefined, onRetry: () => undefined, onWait: () => undefined }
const io = (limit = 4) => ({ language: 'zh' as const, signal: new AbortController().signal, hooks, budget: { used: 0, limit } })
const lastCalls = (complete: ReturnType<typeof vi.fn>) => complete.mock.calls.map((c) => c[0] as ChatMessage[])

const specJson = {
  spec: { title: '待办清单', goal: '管理待办', points: ['添加'], criteria: ['能添加'], outOfScope: [] },
  verification: { checks: [{ criterion: '能添加', kind: 'interaction', steps: [{ type: 'click', selector: '[data-test=add]' }] }] },
}

const opinions: Perspective[] = [
  { role: 'product', point: '范围就定在三件事', note: '别顺手加功能' },
  { role: 'verifier', point: '刷新后还在要单独验', note: '只看添加成功是假通过' },
]

describe('模型大脑：简报', () => {
  const briefInput = (limit = 4): BriefInput => ({ ...io(limit), text: '做一个待办清单' })

  it('名单去重并按固定顺序；用对应的提示词文件', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ brief: '请两位一起看', roles: ['verifier', 'product', 'verifier'] }))
    const out = await createModelBrain(gateway, testConfig()).brief(briefInput())
    expect(out).toEqual({ brief: '请两位一起看', roles: ['product', 'verifier'] })
    const [system, user] = lastCalls(complete)[0]!
    expect(system!.content).toContain('只对话，不写代码')
    expect(user!.content).toBe('用户的需求：做一个待办清单')
  })

  it('可以一位都不请', async () => {
    const { gateway } = gatewayWith(JSON.stringify({ brief: '这句话很清楚', roles: [] }))
    const out = await createModelBrain(gateway, testConfig()).brief(briefInput())
    expect(out.roles).toEqual([])
  })

  it('回复不合法：不重试，直接抛内容错误；只计一次额度', async () => {
    const { gateway, complete } = gatewayWith('这不是 JSON')
    const input = briefInput(4)
    await expect(createModelBrain(gateway, testConfig()).brief(input)).rejects.toBeInstanceOf(ContentError)
    expect(complete).toHaveBeenCalledTimes(1)
    expect(input.budget.used).toBe(1)
  })

  it('名单里出现四个角色之外的值：同样不重试', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ brief: '看看', roles: ['researcher'] }))
    await expect(createModelBrain(gateway, testConfig()).brief(briefInput())).rejects.toThrow(/roles/)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('超过 240 个字符的简报截断，不因此判为不合法', async () => {
    const { gateway } = gatewayWith(JSON.stringify({ brief: '长'.repeat(300), roles: ['design'] }))
    const out = await createModelBrain(gateway, testConfig()).brief(briefInput())
    expect(out.brief).toHaveLength(240)
  })

  it('额度用尽：抛额度错误，不发请求', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ brief: 'x', roles: [] }))
    await expect(createModelBrain(gateway, testConfig()).brief(briefInput(0))).rejects.toBeInstanceOf(BudgetError)
    expect(complete).not.toHaveBeenCalled()
  })
})

describe('模型大脑：一位角色的一条意见', () => {
  const input = (limit = 4): PerspectiveInput => ({ ...io(limit), text: '做一个待办清单', brief: '请工程看看存储', role: 'engineer' })

  it('看到的是需求原话与简报；用那位角色自己的提示词文件；超长的意见与考虑截断', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ point: '只'.repeat(100), note: '虑'.repeat(200) }))
    const out = await createModelBrain(gateway, testConfig()).perspective(input())
    expect(out).toEqual({ point: '只'.repeat(80), note: '虑'.repeat(160) })
    const [system, user] = lastCalls(complete)[0]!
    expect(system!.content).toContain('工程师 Dave')
    expect(system!.content).not.toContain('产品经理 Bob')
    expect(user!.content).toBe('用户的需求：做一个待办清单\n主助手的简报：请工程看看存储')
  })

  it('回复不合法：不重试', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ point: '只有意见没有考虑' }))
    await expect(createModelBrain(gateway, testConfig()).perspective(input())).rejects.toBeInstanceOf(ContentError)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('消息用的是四位各自的文件：四份提示词互不相同', () => {
    const seen = new Set<string>()
    for (const role of ['product', 'design', 'engineer', 'verifier'] as const) {
      const [system] = perspectiveMessages('做一个待办清单', '简报', role, 'zh')
      seen.add(system!.content)
    }
    expect(seen.size).toBe(4)
  })
})

describe('模型大脑：汇总并写规格', () => {
  const withTeam = (limit = 4): SpecInput => ({ ...io(limit), text: '做一个待办清单', mode: 'build', brief: '请两位一起看', perspectives: opinions })

  it('有研讨时：消息里有简报与每条意见，系统消息带汇总的约定；汇总随规格一起交回', async () => {
    const reply = { ...specJson, assembly: { summary: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] } }
    const { gateway, complete } = gatewayWith(JSON.stringify(reply))
    const out = await createModelBrain(gateway, testConfig()).spec(withTeam())
    expect(out.assembly).toEqual({ summary: '两条都采纳了', dispositions: [{ role: 'product', verdict: 'adopted', reason: '成了目标', into: '目标' }] })
    expect(complete).toHaveBeenCalledTimes(1)
    const [system, user] = lastCalls(complete)[0]!
    expect(system!.content).toContain('"dispositions"')
    expect(user!.content).toContain('主助手的简报：请两位一起看')
    expect(user!.content).toContain('- product：范围就定在三件事（考虑：别顺手加功能）')
    expect(user!.content).toContain('- verifier：刷新后还在要单独验')
  })

  it('处置的规范化：没有提意见的角色丢弃、同一角色留第一条、into 缺省为 null、过长的截断', async () => {
    const reply = {
      ...specJson,
      assembly: {
        summary: '总'.repeat(200),
        dispositions: [
          { role: 'design', verdict: 'adopted', reason: '设计没提意见', into: '要点' },
          { role: 'verifier', verdict: 'partial', reason: '理'.repeat(200), into: '去'.repeat(60) },
          { role: 'verifier', verdict: 'rejected', reason: '第二条丢弃' },
          { role: 'product', verdict: 'outOfScope', reason: '写进不做什么' },
        ],
      },
    }
    const { gateway } = gatewayWith(JSON.stringify(reply))
    const out = await createModelBrain(gateway, testConfig()).spec(withTeam())
    expect(out.assembly?.summary).toHaveLength(160)
    expect(out.assembly?.dispositions).toEqual([
      { role: 'verifier', verdict: 'partial', reason: '理'.repeat(120), into: '去'.repeat(40) },
      { role: 'product', verdict: 'outOfScope', reason: '写进不做什么', into: null },
    ])
  })

  it('汇总段不合法：置空，规格照常产出，不占用规格那次重试', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify({ ...specJson, assembly: { summary: '汇总', dispositions: '不是数组' } }))
    const out = await createModelBrain(gateway, testConfig()).spec(withTeam())
    expect(out.assembly).toBeUndefined()
    expect(out.spec.title).toBe('待办清单')
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('模型没有给汇总：照常产出规格', async () => {
    const { gateway } = gatewayWith(JSON.stringify(specJson))
    const out = await createModelBrain(gateway, testConfig()).spec(withTeam())
    expect(out.assembly).toBeUndefined()
    expect(out.spec.title).toBe('待办清单')
  })

  it('没有研讨时：提示词与消息都不带研讨的内容', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify(specJson))
    const input: SpecInput = { ...io(4), text: '做一个待办清单', mode: 'build' }
    await createModelBrain(gateway, testConfig()).spec(input)
    const [system, user] = lastCalls(complete)[0]!
    expect(system!.content).not.toContain('assembly')
    expect(user!.content).toBe('用户的需求：做一个待办清单')
    // 两条路径给出的消息相同：流水线带不带空数组都一样
    const plain = specMessages('做一个待办清单', 'build', 'zh')
    const withEmpty = specMessages('做一个待办清单', 'build', 'zh', { brief: '', perspectives: [] })
    expect(withEmpty[1]!.content).toBe('用户的需求：做一个待办清单\n主助手的简报：')
    expect(plain[0]!.content).not.toContain('assembly')
    expect(withEmpty[0]!.content).toContain('没有收到任何意见时')
  })

  it('Plan 模式：问题与汇总可以同时出现', async () => {
    const reply = { ...specJson, assembly: { summary: '汇总', dispositions: [] }, question: { question: '放哪一端？', options: [{ id: 'a', label: '上' }, { id: 'b', label: '下' }] } }
    const { gateway } = gatewayWith(JSON.stringify(reply))
    const out = await createModelBrain(gateway, testConfig()).spec({ ...withTeam(), mode: 'plan' })
    expect(out.question?.question).toBe('放哪一端？')
    expect(out.assembly).toEqual({ summary: '汇总', dispositions: [] })
  })

  it('简报的消息只有需求原话；规格那段共用的规则仍然在', () => {
    const [briefSystem, briefUser] = briefMessages('做一个待办清单', 'en')
    expect(briefSystem!.content).toContain('All user-facing text must be in English.')
    expect(briefUser!.content).toBe('用户的需求：做一个待办清单')
    expect(specMessages('做一个待办清单', 'build', 'zh')[0]!.content).toContain('只输出一个 JSON 对象')
  })
})

describe('演示场景的研讨记录', () => {
  const LIMITS = { brief: 240, point: 80, note: 160, summary: 160, reason: 120, into: 40 }
  const brain = async () => {
    const b = await createDemoBrain()
    expect(b).not.toBeNull()
    return b!
  }

  it('三条场景分别请 4、3、3 位，让人看得出"按需"', () => {
    expect(scenarios.map((s) => s.team.zh.roles.length)).toEqual([4, 3, 3])
  })

  it('中英各一份：名单上每一位都有意见；处置只针对提了意见的角色；长度都在规则之内', () => {
    for (const scenario of scenarios) {
      for (const lang of ['zh', 'en'] as const) {
        const record = scenario.team[lang]
        const where = `${scenario.id}/${lang}`
        expect(new Set(record.roles).size, where).toBe(record.roles.length)
        for (const role of record.roles) {
          const opinion = record.perspectives[role]
          expect(opinion, `${where} 的 ${role}`).toBeDefined()
          expect(opinion!.point.length, where).toBeLessThanOrEqual(LIMITS.point)
          expect(opinion!.note.length, where).toBeLessThanOrEqual(LIMITS.note)
        }
        expect(Object.keys(record.perspectives).some((r) => !record.roles.includes(r as never)), `${where} 有意见却不在名单上`).toBe(false)
        expect(record.brief.length, where).toBeLessThanOrEqual(LIMITS.brief)
        expect(record.assembly.summary.length, where).toBeLessThanOrEqual(LIMITS.summary)
        expect(record.assembly.dispositions.map((d) => d.role), where).toEqual(record.roles)
        for (const d of record.assembly.dispositions) {
          expect(d.reason.length, where).toBeLessThanOrEqual(LIMITS.reason)
          expect((d.into ?? '').length, where).toBeLessThanOrEqual(LIMITS.into)
          if (d.verdict === 'adopted' || d.verdict === 'partial') expect(d.into, `${where} 的 ${d.role}`).toBeTruthy()
        }
      }
    }
  })

  it('处置里"采纳"的去处能在同一条场景的规格里找到', () => {
    const whereIs = (text: string, n: number) => (n >= 1 && n <= text ? `第 ${n} 项存在` : `第 ${n} 项不存在`)
    for (const scenario of scenarios) {
      for (const lang of ['zh', 'en'] as const) {
        const spec = scenario.spec[lang]
        for (const d of scenario.team[lang].assembly.dispositions) {
          if (d.verdict !== 'adopted' && d.verdict !== 'partial') continue
          const refs = d.into!.match(/(\d+)/g) ?? []
          for (const n of refs.map(Number)) {
            const inPoints = whereIs(spec.points.length, n)
            const inCriteria = whereIs(spec.criteria.length, n)
            expect(inPoints === '第 ' + n + ' 项存在' || inCriteria === '第 ' + n + ' 项存在', `${scenario.id}/${lang} 的 ${d.role}：${d.into}`).toBe(true)
          }
        }
      }
    }
  })

  it('演示大脑：简报、意见、汇总都读记录；没被请到的角色如实说明没有数据', async () => {
    const b = await brain()
    const todo = scenarios[0]!
    const brief = await b.brief({ ...io(4), text: todo.example.zh })
    expect(brief).toEqual({ brief: todo.team.zh.brief, roles: todo.team.zh.roles })
    const opinion = await b.perspective({ ...io(4), text: todo.example.zh, brief: brief.brief, role: 'engineer' })
    expect(opinion).toEqual(todo.team.zh.perspectives.engineer)
    const spec = await b.spec({ ...io(4), text: todo.example.zh, mode: 'build', brief: brief.brief, perspectives: opinions })
    expect(spec.assembly).toEqual(todo.team.zh.assembly)
    const english = await b.spec({ ...io(4), language: 'en', text: todo.example.en, mode: 'build', brief: 'x', perspectives: [] })
    expect(english.assembly).toEqual(todo.team.en.assembly)
    const plain = await b.spec({ ...io(4), text: todo.example.zh, mode: 'build' })
    expect(plain.assembly).toBeUndefined()
    const pomodoro = scenarios[1]!
    await expect(b.perspective({ ...io(4), text: pomodoro.example.zh, brief: '', role: 'design' })).rejects.toBeInstanceOf(DemoLimitationError)
  })

  it('五个角色各有一个常见的名字', () => {
    expect(Object.values(TEAM_NAMES).sort()).toEqual(['Alice', 'Bob', 'Carol', 'Dave', 'Eve'])
  })
})
