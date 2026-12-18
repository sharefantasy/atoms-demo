import { describe, expect, it } from 'vitest'
import { promptRule, renderPrompt } from '../../server/agent/prompt-files'
import type { PromptFile, RuleFile } from '../../server/agent/prompt-files'
import { specMessages } from '../../server/agent/prompts'

/** 每份文件真正由代码给的数据：语言规则，加上这份文件自己的那一段（没有研讨、没有提问、用户跳过了提问）。共用的规则片段由 {{rules/…}} 自己带出来。 */
const SAMPLES: Record<PromptFile, Record<string, string>> = {
  'main-brief': {},
  'main-assemble': { questionRule: '', assemblyRule: '' },
  'main-plan': { answerRule: '用户跳过了之前的问题，按你的判断来。' },
  'main-edit-decide': {},
  'engineer-view': {},
  'engineer-code': {},
  'engineer-patch': {},
  'engineer-repair-patch': { reminder: '' },
  'engineer-repair-full': { reminder: '' },
  product: {},
  design: {},
  verifier: {},
}
const LANG = '所有面向用户的文字都用中文。'
const sample = (file: PromptFile): Record<string, string> => ({ langRule: LANG, ...SAMPLES[file] })
const FILES = Object.keys(SAMPLES) as PromptFile[]
const RULES: RuleFile[] = ['assembly', 'artifact', 'check-format', 'json', 'selector']

describe('提示词文件：每次调用一个文件（ADR-0023）', () => {
  it('十二份文件都能用样例值渲染，渲染后不留花括号占位符', () => {
    expect(FILES).toHaveLength(12)
    for (const file of FILES) {
      const text = renderPrompt(file, sample(file))
      expect(text, file).not.toContain('{{')
      expect(text.length, file).toBeGreaterThan(80)
      expect(text.startsWith('你是'), file).toBe(true)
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
      const text = renderPrompt(file, sample(file))
      for (const part of parts) expect(text).toContain(part)
      expect(text).toContain('只提一条')
      expect(text).toContain('{"point": "...", "note": "..."}')
      seen.add(text)
    }
    expect(seen.size).toBe(4)
  })

  it('简报：可以一位都不请，最多四位，名单只有四个取值', () => {
    const text = renderPrompt('main-brief', sample('main-brief'))
    expect(text).toContain('{"brief": "...", "roles": ["product", "design", "engineer", "verifier"]}')
    expect(text).toContain('可以是空的数组 []')
    expect(text).toContain('最多四位')
  })

  it('汇总：有研讨时带上汇总的约定，没有时与不带研讨的规格提示词相同', () => {
    const plain = renderPrompt('main-assemble', sample('main-assemble'))
    const withTeam = renderPrompt('main-assemble', { ...sample('main-assemble'), assemblyRule: promptRule('assembly') })
    expect(plain).not.toContain('assembly')
    expect(withTeam).toContain('"dispositions"')
    for (const verdict of ['adopted', 'partial', 'outOfScope', 'rejected']) expect(withTeam).toContain(verdict)
    expect(withTeam.startsWith(plain.slice(0, plain.indexOf('{"checks": [...]}}')))).toBe(true)
    expect(withTeam.endsWith(plain.slice(plain.indexOf('{"checks": [...]}}') + '{"checks": [...]}}'.length))).toBe(true)
  })

  it('模板里有占位符却没有值，直接报错并点名占位符（不静默发送）', () => {
    expect(() => renderPrompt('main-brief', {})).toThrow(/main-brief.*\{\{langRule\}\}/)
    expect(() => renderPrompt('main-plan', { langRule: 'x' })).toThrow(/main-plan.*\{\{answerRule\}\}/)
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

  it('共用的规则片段：同一段文字只写一处，每份文件带上自己要的输出规则', () => {
    for (const rule of RULES) {
      expect(promptRule(rule).length, rule).toBeGreaterThan(10)
      expect(promptRule(rule), rule).not.toContain('{{')
      expect(promptRule(rule), rule).toBe(promptRule(rule).trim())
    }
    // 要 JSON 的调用都带 JSON 规则；写整份产物的两份不带它，带产物的规则
    const json = promptRule('json')
    const wantsJson: PromptFile[] = ['main-brief', 'main-assemble', 'main-plan', 'main-edit-decide', 'engineer-patch', 'engineer-repair-patch', 'product', 'design', 'engineer-view', 'verifier']
    for (const file of wantsJson) expect(renderPrompt(file, sample(file)), file).toContain(json)
    // 首次生成与整份兜底改为 React 文件清单输出（ADR-0031）：带产物规则，输出一段 JSON 文件清单
    for (const file of ['engineer-code', 'engineer-repair-full'] as const) {
      const text = renderPrompt(file, sample(file))
      expect(text, file).toContain(promptRule('artifact'))
      expect(text, file).toContain('"files"')
      expect(text, file).toContain('src/main.jsx')
    }
    // 规格与修改判定两处用同一段验证项格式与选择器规则
    for (const file of ['main-assemble', 'main-edit-decide'] as const) {
      const text = renderPrompt(file, sample(file))
      for (const rule of ['check-format', 'selector'] as const) expect(text, `${file} ${rule}`).toContain(promptRule(rule))
    }
  })

  it('修改判定：修改与提问两种输出都写明，验证项的格式在这份文件里写全', () => {
    const text = renderPrompt('main-edit-decide', sample('main-edit-decide'))
    expect(text).toContain('{"kind":"change"')
    expect(text).toContain('{"kind":"question"')
    expect(text).toContain('"criterion"')
    expect(text).toContain('persistence')
  })
})
