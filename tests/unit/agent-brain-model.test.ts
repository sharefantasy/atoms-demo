// 模型大脑的单元测试：从回复里提取内容的规则——HTML 文档前后的解释文字、代码围栏、JSON 不合法时附错误重试一次。
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ModelGateway } from '../../server/agent/model/gateway'
import type { CodeInput, SpecInput } from '../../server/agent/brain'
import { ContentError } from '../../server/agent/brain'
import { createModelBrain } from '../../server/agent/brain-model'
import { testConfig } from './agent-testkit'

function gatewayWith(...replies: string[]) {
  const complete = vi.fn(async (): Promise<{ content: string; finishReason: 'stop' | 'length' | null; channel: 'primary' | 'backup' }> => {
    const content = replies.shift()
    return { content: content ?? '', finishReason: 'stop', channel: 'primary' }
  })
  const status = { status: 'demo' as const, reason: 'no-key' as const, checkedAt: null }
  const gateway: ModelGateway = { status: () => status, probe: async () => status, complete }
  return { gateway, complete }
}

const hooks = { onQueue: () => undefined, onRetry: () => undefined, onWait: () => undefined }
const io = (limit = 4) => ({ language: 'zh' as const, signal: new AbortController().signal, hooks, budget: { used: 0, limit } })
const spec: CodeInput['spec'] = { title: '待办清单', goal: '管理待办', points: [], criteria: [], outOfScope: [] }
const DOC = '<!doctype html>\n<html lang="zh-CN"><body><p>你好</p></body></html>'

function codeInput(limit = 4): CodeInput {
  return { ...io(limit), text: '做一个待办清单', spec, verification: { checks: [] }, plan: null }
}

describe('模型大脑：代码的提取', () => {
  it('回复在文档前后带解释文字时，只取 HTML 文档，不算截断', async () => {
    // 实测（2026-12-17，max 档）：模型在 </html> 之后又写了一段设计说明
    const { gateway } = gatewayWith(`好的，下面是完整文件：\n${DOC}\n\n说明：数据经本地存储保存，刷新后仍在。`)
    const out = await createModelBrain(gateway, testConfig()).code(codeInput())
    expect(out).toEqual({ html: DOC, truncated: false })
  })

  it('模型用代码围栏包起来也取得到文档', async () => {
    const { gateway } = gatewayWith('```html\n' + DOC + '\n```')
    const out = await createModelBrain(gateway, testConfig()).code(codeInput())
    expect(out).toEqual({ html: DOC, truncated: false })
  })

  it('没有闭合的 </html> 才算被截断', async () => {
    const { gateway } = gatewayWith('<!doctype html>\n<html><body><p>写到一半')
    const out = await createModelBrain(gateway, testConfig()).code(codeInput())
    expect(out.truncated).toBe(true)
  })
})

describe('模型大脑：JSON 的提取与重试', () => {
  const good = {
    spec: { title: '待办清单', goal: '管理待办', points: ['添加'], criteria: ['能添加'], outOfScope: [] },
    verification: { checks: [{ criterion: '能添加', kind: 'interaction', steps: [{ type: 'click', selector: '[data-test=add]' }] }] },
  }

  it('第一次不是 JSON：把错误附回去重试一次，重试也计额度', async () => {
    const { gateway, complete } = gatewayWith('这不是 JSON', JSON.stringify(good))
    const input: SpecInput = { ...io(4), text: '做一个待办清单', mode: 'build' }
    const out = await createModelBrain(gateway, testConfig()).spec(input)
    expect(out.spec.title).toBe('待办清单')
    expect(input.budget.used).toBe(2)
    expect(complete).toHaveBeenCalledTimes(2)
    const second = complete.mock.calls[1]?.[0] as ChatMessage[] | undefined
    expect(second?.at(-2)?.role).toBe('assistant')
    expect(second?.at(-1)?.content).toContain('上面的输出不合法')
  })

  it('第二次还不合法就抛 ContentError，不再重试', async () => {
    const { gateway, complete } = gatewayWith('这不是 JSON', '还是不是 JSON')
    const input: SpecInput = { ...io(4), text: '做一个待办清单', mode: 'build' }
    await expect(createModelBrain(gateway, testConfig()).spec(input)).rejects.toBeInstanceOf(ContentError)
    expect(complete).toHaveBeenCalledTimes(2)
    expect(input.budget.used).toBe(2)
  })

  it('结构不符合要求（验证项少了 steps）同样走一次重试', async () => {
    const broken = JSON.stringify({ ...good, verification: { checks: [{ criterion: '能添加', kind: 'interaction' }] } })
    const { gateway, complete } = gatewayWith(broken, JSON.stringify(good))
    const input: SpecInput = { ...io(), text: '做一个待办清单', mode: 'build' }
    const out = await createModelBrain(gateway, testConfig()).spec(input)
    expect(out.verification.checks).toHaveLength(1)
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('验证项比完成标准少：按结构不合法重试，附回的原因写明条数', async () => {
    // 实测（2026-12-17，JSON 模式）：修改判定给出 1 条完成标准、0 条验证项；验收只按验证项对照，这条标准会没有任何验证就通过
    const fewer = JSON.stringify({ ...good, verification: { checks: [] } })
    const { gateway, complete } = gatewayWith(fewer, JSON.stringify(good))
    const input: SpecInput = { ...io(), text: '做一个待办清单', mode: 'build' }
    const out = await createModelBrain(gateway, testConfig()).spec(input)
    expect(out.verification.checks).toHaveLength(1)
    const second = complete.mock.calls[1]?.[0] as ChatMessage[] | undefined
    expect(second?.at(-1)?.content).toContain('criteria 有 1 条，checks 有 0 条')
  })

  it('校验不过时把具体位置附回去，不是一句"不合法"', async () => {
    // 实测（2026-12-17）：修改判定写出的验证项漏了 criterion（4 次里 3 次）；只附回 "Invalid input" 时第二次照旧写错
    const decision = { kind: 'change', summary: '加筛选', changes: ['加一组筛选按钮'], criteria: ['点击"未完成"后只显示未完成的待办'] }
    const steps = [{ type: 'click', selector: '[data-test=filter-open]' }]
    const noCriterion = { ...decision, verification: { checks: [{ kind: 'interaction', steps }] } }
    const fine = { ...decision, verification: { checks: [{ criterion: decision.criteria[0], kind: 'interaction', steps }] } }
    const patch = JSON.stringify({ patch: [{ find: '<body>', replace: '<body data-view="all">' }] })
    const { gateway, complete } = gatewayWith(JSON.stringify(noCriterion), JSON.stringify(fine), patch)
    const out = await createModelBrain(gateway, testConfig()).edit({ ...io(4), text: '加一个筛选：全部、未完成、已完成', currentHtml: DOC, spec })
    expect(out.kind).toBe('change')
    expect(complete).toHaveBeenCalledTimes(3)
    const second = complete.mock.calls[1]?.[0] as ChatMessage[] | undefined
    expect(second?.at(-1)?.content).toContain('verification.checks[0].criterion：')
    // 提问那一支的报错与这次输出无关，不附回去
    expect(second?.at(-1)?.content).not.toContain('expected "question"')
  })

  it('验证项里的选择器方括号嵌套：按不合法重试，附回的位置指到那一步', async () => {
    // 实测（2026-12-17）：这样的选择器到浏览器里才报"选择器无效"，那时补丁已经打完，这一轮只能进草稿
    const nested = { ...good, verification: { checks: [{ criterion: '能添加', kind: 'interaction', steps: [{ type: 'click', selector: '[data-test=list [data-test=item]:nth-child(2)]' }] }] } }
    const { gateway, complete } = gatewayWith(JSON.stringify(nested), JSON.stringify(good))
    const input: SpecInput = { ...io(), text: '做一个待办清单', mode: 'build' }
    const out = await createModelBrain(gateway, testConfig()).spec(input)
    expect(out.verification.checks[0]?.steps[0]).toEqual(good.verification.checks[0]?.steps[0])
    const second = complete.mock.calls[1]?.[0] as ChatMessage[] | undefined
    expect(second?.at(-1)?.content).toContain('verification.checks[0].steps[0].selector：选择器无效')
  })

  it('JSON 类调用要接口的 JSON 模式；写代码不要', async () => {
    const { gateway, complete } = gatewayWith(JSON.stringify(good), DOC)
    const brain = createModelBrain(gateway, testConfig())
    await brain.spec({ ...io(), text: '做一个待办清单', mode: 'build' })
    await brain.code(codeInput())
    expect(complete.mock.calls[0]?.[1]?.json).toBe(true)
    expect(complete.mock.calls[1]?.[1]?.json).toBe(false)
  })
})
