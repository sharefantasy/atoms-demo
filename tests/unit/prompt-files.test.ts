import { describe, expect, it } from 'vitest'
import { promptRule, renderPrompt } from '../../server/agent/prompt-files'
import { specMessages } from '../../server/agent/prompts'

const vars = {
  langRule: '所有面向用户的文字都用中文。',
  jsonRule: '只输出一个 JSON 对象，不要任何解释文字，不要用代码围栏包起来。',
  checkFormat: '- verification.checks 与 criteria 一一对应',
  selectorRule: '选择器只用固定的 data-test 名',
  questionRule: '',
  assemblyRule: '',
}

const FILES = ['main-brief', 'main-assemble', 'product', 'design', 'engineer-view', 'verifier'] as const

describe('提示词文件：每次调用一个文件（ADR-0023）', () => {
  it('六份文件都能用样例值渲染，渲染后不留花括号占位符', () => {
    for (const file of FILES) {
      const text = renderPrompt(file, vars)
      expect(text, file).not.toContain('{{')
      expect(text.length, file).toBeGreaterThan(80)
    }
  })

  it('四位角色各是一份独立的文件：署名不同、只提一条、输出同一种结构', () => {
    const roles = {
      product: ['产品经理 Bob', '什么最容易被做错'],
      design: ['设计师 Carol', '交互与界面'],
      'engineer-view': ['工程师 Dave', '自包含的单个 HTML 文件'],
      verifier: ['验证工程师 Eve', '怎样证明做成了'],
    } as const
    const seen = new Set<string>()
    for (const [file, parts] of Object.entries(roles) as [keyof typeof roles, readonly string[]][]) {
      const text = renderPrompt(file, vars)
      for (const part of parts) expect(text).toContain(part)
      expect(text).toContain('只提一条')
      expect(text).toContain('{"point": "...", "note": "..."}')
      seen.add(text)
    }
    expect(seen.size).toBe(4)
  })

  it('简报：可以一位都不请，最多四位，名单只有四个取值', () => {
    const text = renderPrompt('main-brief', vars)
    expect(text).toContain('{"brief": "...", "roles": ["product", "design", "engineer", "verifier"]}')
    expect(text).toContain('可以是空的数组 []')
    expect(text).toContain('最多四位')
  })

  it('汇总：有研讨时带上汇总的约定，没有时与不带研讨的规格提示词相同', () => {
    const plain = renderPrompt('main-assemble', vars)
    const withTeam = renderPrompt('main-assemble', { ...vars, assemblyRule: promptRule('assembly') })
    expect(plain).not.toContain('assembly')
    expect(withTeam).toContain('"dispositions"')
    for (const verdict of ['adopted', 'partial', 'outOfScope', 'rejected']) expect(withTeam).toContain(verdict)
    expect(withTeam.startsWith(plain.slice(0, plain.indexOf('{"checks": [...]}}')))).toBe(true)
    expect(withTeam.endsWith(plain.slice(plain.indexOf('{"checks": [...]}}') + '{"checks": [...]}}'.length))).toBe(true)
  })

  it('模板里有占位符却没有值，直接报错并点名占位符（不静默发送）', () => {
    expect(() => renderPrompt('main-brief', { jsonRule: 'x' })).toThrow(/main-brief.*\{\{langRule\}\}/)
    expect(() => renderPrompt('main-brief', { langRule: 'x' })).toThrow(/\{\{jsonRule\}\}/)
  })

  it('规格的提示词迁入文件之后内容不变：定位名契约、验证项格式、只输出 JSON', () => {
    const system = specMessages('做一个待办清单', 'build', 'zh')[0]!.content
    for (const part of [
      '你是开发平台的负责人，负责把用户的一句话写成规格与完成标准，先于任何代码出现（SDD）。',
      '输出 JSON：{"spec": {"title": "...", "goal": "...", "points": ["..."], "criteria": ["..."], "outOfScope": ["..."]}, "verification": {"checks": [...]}}\n要求：',
      '不要把具体数据写进选择器',
      '"criterion"',
      'persistence',
      '条数相同',
      '不是文字',
    ]) {
      expect(system).toContain(part)
    }
    expect(system.endsWith('不要用代码围栏包起来。')).toBe(true)
    expect(system).not.toContain('{{')
  })
})
