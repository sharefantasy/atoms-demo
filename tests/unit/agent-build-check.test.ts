import { describe, expect, it } from 'vitest'
import { allPassed, runBuildCheck } from '../../server/agent/build-check'
import { dataTestNames } from '../../server/agent/selectors'
import type { VerificationPlan } from '../../shared/types/platform'

function check(html: string, opts: { truncated?: boolean; isPatch?: boolean; patchErrors?: string[]; requiredDataTests?: string[] } = {}) {
  return runBuildCheck({
    html,
    truncated: opts.truncated ?? false,
    isPatch: opts.isPatch ?? false,
    patchErrors: opts.patchErrors ?? [],
    artifactBytes: Buffer.byteLength(html, 'utf8'),
    requiredDataTests: opts.requiredDataTests,
  })
}

const GOOD =
  '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><div>ok</div><script>const a = 1;\nfunction f() { return a; }</script></body></html>'

/** 一份验证项：输入框、列表、用脚本创建的勾选框各定位一次，外加一条刷新后的期望。 */
const PLAN: VerificationPlan = {
  checks: [
    {
      criterion: '添加后列表里出现这一条',
      kind: 'persistence',
      steps: [
        { type: 'type', selector: '[data-test=todo-input]', value: '买牛奶' },
        { type: 'click', selector: '[data-test="add-button"]' },
        { type: 'wait', ms: 100 },
        { type: 'expect', selector: '[data-test=todo-list] [data-test=todo-item]', count: 1 },
      ],
      after: [{ type: 'expect', selector: '[data-test=todo-item]', text: '买牛奶', count: 1 }],
    },
  ],
}
const TODO_HTML = GOOD.replace(
  '<div>ok</div>',
  '<input data-test="todo-input"><button data-test=\'add-button\'>add</button><ul data-test="todo-list"></ul>',
).replace(
  'const a = 1;',
  'const a = 1; function render() { const li = document.createElement("li"); li.dataset.test = "todo-item"; }',
)

describe('runBuildCheck（八项构建层检查）', () => {
  it('正常文件八项全过，patch 项标"首次生成，不需要"，selectors 项标验证项没有用 data-test', () => {
    const items = check(GOOD)
    expect(items.map((i) => i.id)).toEqual(['size', 'complete', 'html', 'scripts', 'selfContained', 'storage', 'selectors', 'patch'])
    expect(allPassed(items)).toBe(true)
    const patchItem = items.find((i) => i.id === 'patch')
    expect(patchItem?.passed).toBe(true)
    expect(patchItem?.detail).toContain('首次生成')
    expect(items.find((i) => i.id === 'selectors')?.detail).toContain('没有用 data-test')
  })

  it('验证项要用的定位名都在代码里（HTML 属性与脚本里的字符串都算）：selectors 项通过，detail 写明个数', () => {
    const required = dataTestNames(PLAN)
    expect(required).toEqual(['todo-input', 'add-button', 'todo-list', 'todo-item'])
    const items = check(TODO_HTML, { requiredDataTests: required })
    const selectors = items.find((i) => i.id === 'selectors')
    expect(selectors?.passed).toBe(true)
    expect(selectors?.detail).toContain('4 个')
    expect(allPassed(items)).toBe(true)
  })

  it('验证项要用的定位名代码里没有：selectors 项不通过，原因里列出缺的名字', () => {
    // 实测（2026-12-17）：规格写了 todo-item、todo-checkbox，代码只给表单元素加了 data-test
    const items = check(TODO_HTML, { requiredDataTests: [...dataTestNames(PLAN), 'todo-checkbox'] })
    const selectors = items.find((i) => i.id === 'selectors')
    expect(selectors?.passed).toBe(false)
    expect(selectors?.detail).toContain('todo-checkbox')
    expect(selectors?.detail).not.toContain('todo-input')
    expect(allPassed(items)).toBe(false)
  })

  it('拼接出来的定位名认不出来，按没有处理', () => {
    const html = TODO_HTML.replace('li.dataset.test = "todo-item"', 'li.dataset.test = "todo-" + kind')
    const items = check(html, { requiredDataTests: dataTestNames(PLAN) })
    expect(items.find((i) => i.id === 'selectors')?.passed).toBe(false)
  })

  it('用 localStorage 持久化（ADR-0030 翻转）：storage 项通过——沙箱里由平台垫实现，这是新的持久化契约', () => {
    const items = check(GOOD.replace('const a = 1;', "const a = JSON.parse(localStorage.getItem('k') || '[]');"))
    const storage = items.find((i) => i.id === 'storage')
    expect(storage?.passed).toBe(true)
    expect(allPassed(items)).toBe(true)
  })

  it('sessionStorage 没有垫实现：storage 项不通过，原因里指明改用 localStorage', () => {
    const items = check(GOOD.replace('const a = 1;', "const a = sessionStorage.getItem('k');"))
    const storage = items.find((i) => i.id === 'storage')
    expect(storage?.passed).toBe(false)
    expect(storage?.detail).toContain('localStorage')
    expect(allPassed(items)).toBe(false)
  })

  it('同时用了 localStorage 与存储桥：不在这里拦，交给行为层验证', () => {
    const items = check(GOOD.replace('const a = 1;', "let a = []; try { a = JSON.parse(localStorage.getItem('k')) } catch (e) { a = await window.atoms.get('k') }"))
    expect(items.find((i) => i.id === 'storage')?.passed).toBe(true)
  })

  it('数据经 window.atoms 存取：storage 项通过', () => {
    const items = check(GOOD.replace('const a = 1;', "const a = await window.atoms.get('k');"))
    expect(items.find((i) => i.id === 'storage')?.passed).toBe(true)
  })

  it('存储桥上调了不存在的方法（实测 2026-12-17：模型写了 window.atoms.setItem / getItem，数据存不进去）：storage 项不通过，原因里列出方法名与正确的调用', () => {
    const html = GOOD.replace(
      'const a = 1;',
      "function save(p){ window.atoms.setItem(KEY, p); } function load(){ return window.atoms.getItem(KEY); } const a = load();",
    )
    const items = check(html)
    const storage = items.find((i) => i.id === 'storage')
    expect(storage?.passed).toBe(false)
    expect(storage?.detail).toContain('setItem、getItem')
    expect(storage?.detail).toContain('await window.atoms.get(key)')
    expect(storage?.detail).toContain('await window.atoms.set(key, value)')
    expect(allPassed(items)).toBe(false)
  })

  it('读存储桥没有 await 就赋值或直接解析（实测 2026-12-17：raw = window.atoms.get(KEY) 之后 JSON.parse(raw)，读到的永远是空的）：storage 项不通过，原因里写明要 await', () => {
    for (const code of [
      'function load(){ var raw; raw = window.atoms.get(KEY); return JSON.parse(raw); } const a = load();',
      "const a = JSON.parse(window.atoms.get('k') ?? '[]');",
    ]) {
      const items = check(GOOD.replace('const a = 1;', code))
      const storage = items.find((i) => i.id === 'storage')
      expect(storage?.passed, code).toBe(false)
      expect(storage?.detail).toContain('await window.atoms.get(key)')
      expect(allPassed(items)).toBe(false)
    }
  })

  it('存储桥的正确调用（含可选链、空白、括号、.then）与方括号写法不算问题', () => {
    for (const code of [
      "const a = await window.atoms?.get('k'); await window.atoms.set('k', 'v'); await window.atoms.remove('k');",
      'const b = await window . atoms . get(\'k\');',
      "const c = JSON.parse((await window.atoms.get('k')) ?? '[]'); let raw = await window.atoms.get('k') ?? '[]';",
      "function load(){ return window.atoms.get('k'); } window.atoms.get('k').then((v) => { const d = v; });",
      "window.atoms[KEY] = 'v'; const e = window.atomsAdapter.load(); const f = atoms.read();",
    ]) {
      const items = check(GOOD.replace('const a = 1;', code))
      expect(items.find((i) => i.id === 'storage')?.passed, code).toBe(true)
    }
  })

  it('大小超限使 size 项不通过', () => {
    const big = GOOD + '<!-- '.repeat(60 * 1024) + ' -->'
    const items = check(big)
    const size = items.find((i) => i.id === 'size')
    expect(size?.passed).toBe(false)
    expect(allPassed(items)).toBe(false)
  })

  it('截断使 complete 项不通过', () => {
    const items = check(GOOD.slice(0, GOOD.length - 20), { truncated: true })
    expect(items.find((i) => i.id === 'complete')?.passed).toBe(false)
  })

  it('没有 </html> 结尾也判输出不完整', () => {
    const items = check(GOOD.replace('</html>', ''))
    expect(items.find((i) => i.id === 'complete')?.passed).toBe(false)
  })

  it('https:// 的外部引用使 selfContained 项不通过', () => {
    const items = check(GOOD.replace('<div>ok</div>', '<img src="https://example.com/a.png">'))
    const item = items.find((i) => i.id === 'selfContained')
    expect(item?.passed).toBe(false)
    expect(item?.detail).toContain('外部')
  })

  it('协议相对地址 //cdn 使 selfContained 项不通过', () => {
    const items = check(GOOD.replace('<div>ok</div>', '<script src="//cdn.example.com/x.js"></script>'))
    expect(items.find((i) => i.id === 'selfContained')?.passed).toBe(false)
  })

  it('<script src= 使 selfContained 项不通过', () => {
    const items = check(GOOD.replace('<div>ok</div>', '<script src="local.js"></script>'))
    expect(items.find((i) => i.id === 'selfContained')?.passed).toBe(false)
  })

  it('<link href= 使 selfContained 项不通过', () => {
    const items = check(GOOD.replace('</head>', '<link href="a.css" rel="stylesheet"></head>'))
    expect(items.find((i) => i.id === 'selfContained')?.passed).toBe(false)
  })

  it('脚本语法错误使 scripts 项不通过', () => {
    const items = check(GOOD.replace('const a = 1;', 'const a = ;'))
    const scripts = items.find((i) => i.id === 'scripts')
    expect(scripts?.passed).toBe(false)
    expect(scripts?.detail.length).toBeGreaterThan(0)
  })

  it('缺 body 结构使 html 项不通过', () => {
    const items = check('<!doctype html><html><head></head></html>')
    expect(items.find((i) => i.id === 'html')?.passed).toBe(false)
  })

  it('补丁错误使 patch 项不通过，detail 带原因', () => {
    const items = runBuildCheck({
      html: GOOD,
      truncated: false,
      isPatch: true,
      patchErrors: ['第 1 条补丁命中了 0 次（需要恰好一次）'],
      artifactBytes: Buffer.byteLength(GOOD, 'utf8'),
    })
    const patch = items.find((i) => i.id === 'patch')
    expect(patch?.passed).toBe(false)
    expect(patch?.detail).toContain('第 1 条')
  })

  it('补丁全部命中时 patch 项通过', () => {
    const items = runBuildCheck({
      html: GOOD,
      truncated: false,
      isPatch: true,
      patchErrors: [],
      artifactBytes: Buffer.byteLength(GOOD, 'utf8'),
    })
    expect(items.find((i) => i.id === 'patch')?.passed).toBe(true)
  })
})
