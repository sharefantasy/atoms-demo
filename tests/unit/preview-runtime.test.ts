// 预览运行时的单元测试：注入位置与原文不变，以及用假 window/document 在 Node 的 vm 里跑 RUNTIME_SOURCE。
import { afterEach, describe, expect, it, vi } from 'vitest'
import vm from 'node:vm'
import { injectRuntime, RUNTIME_SOURCE } from '../../server/preview/runtime'

// ---------- 注入位置 ----------

function bootOpts(mode: 'preview' | 'verify' = 'preview') {
  return { projectId: 'p1', ref: 'v:1', mode }
}

describe('injectRuntime', () => {
  it('插在 </head> 之前，其余内容一字不变，且在生成物自己的脚本之前', () => {
    const html =
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>t</title></head><body><h1>你好</h1><script>var a = 1;</script></body></html>'
    const out = injectRuntime(html, bootOpts())
    const headClose = html.indexOf('</head>')
    const prefix = html.slice(0, headClose)
    const suffix = html.slice(headClose)
    const block = out.slice(prefix.length, out.length - suffix.length)
    expect(block.startsWith('<script>')).toBe(true)
    expect(block.endsWith('</script>')).toBe(true)
    // 注入点之外与原文完全一致
    expect(out).toBe(prefix + block + suffix)
    // 运行时先于生成物自己的脚本执行
    expect(out.indexOf(block)).toBeLessThan(out.indexOf('var a = 1;'))
    // 注入块里恰好一个闭合标签
    expect((block.match(/<\/script>/g) ?? []).length).toBe(1)
  })

  it('没有 </head> 时插在 <html> 开始标签之后', () => {
    const html = '<html lang="zh-CN"><body><p>x</p></body></html>'
    const out = injectRuntime(html, bootOpts())
    const openTag = '<html lang="zh-CN">'
    const block = out.slice(openTag.length, out.length - '<body><p>x</p></body></html>'.length)
    expect(block.startsWith('<script>')).toBe(true)
    expect(block.endsWith('</script>')).toBe(true)
    expect(out).toBe(openTag + block + '<body><p>x</p></body></html>')
  })

  it('连 <html> 都没有时放在最前面', () => {
    const html = '<p>只有一段</p>'
    const out = injectRuntime(html, bootOpts())
    expect(out.startsWith('<script>')).toBe(true)
    expect(out.endsWith(html)).toBe(true)
    const block = out.slice(0, out.length - html.length)
    expect(block.endsWith('</script>')).toBe(true)
  })

  it('RUNTIME_SOURCE 与注入块里都不出现 </script> 字面量', () => {
    expect(RUNTIME_SOURCE.includes('</script>')).toBe(false)
    const out = injectRuntime('<head></head>', bootOpts())
    const block = out.slice(0, out.indexOf('</head>'))
    expect((block.match(/<\/script>/g) ?? []).length).toBe(1)
  })

  it('projectId 里的尖括号被转义，不会提前闭合脚本', () => {
    const out = injectRuntime('<head></head>', { projectId: '</script><i>', ref: 'r:1', mode: 'preview' })
    const block = out.slice(0, out.indexOf('</head>'))
    expect(block.includes('</script><i>')).toBe(false)
    expect(block.includes('\\u003c')).toBe(true)
  })
})

// ---------- 在 vm 里执行 RUNTIME_SOURCE ----------

class FakeEvent {
  type: string
  bubbles: boolean
  constructor(type: string, init?: { bubbles?: boolean }) {
    this.type = type
    this.bubbles = init?.bubbles ?? false
  }
}

type Listener = (ev: { data?: unknown; source?: unknown }) => void

interface EnvInit {
  mode?: 'preview' | 'verify'
  standalone?: boolean
  elements?: { textContent?: string }[]
  /** 把"期望"的等待上限改短：要验"等不到就报错"的用例不必真的等 5 秒 */
  expectWaitMs?: number
  /** 把"动作之前等元素出现"的上限改短 */
  elementWaitMs?: number
  /** document.querySelector 的返回值；不给就是找不到任何元素 */
  querySelector?: (selector: string) => unknown
  /** localStorage 垫片的启动快照（__ATOMS_DATA__，ADR-0030） */
  snapshot?: Record<string, string>
  /** 额外放进沙箱的全局（比如假的 HTMLInputElement） */
  globals?: Record<string, unknown>
}

interface FakeAtoms {
  mode: string
  get(key: string): Promise<unknown>
  set(key: string, value: string): Promise<unknown>
  remove(key: string): Promise<unknown>
}

/** 从 injectRuntime 的真实输出里取出 <script> 正文（含引导行），保证测的就是注入产物。 */
function scriptBodyOf(mode: 'preview' | 'verify' = 'preview', snapshot?: Record<string, string>): string {
  const html = '<!DOCTYPE html><html><head></head><body></body></html>'
  const out = injectRuntime(html, { ...bootOpts(mode), snapshot })
  const start = out.indexOf('<script>')
  const end = out.indexOf('</script>', start)
  return out.slice(start + '<script>'.length, end)
}

function makeEnv(init: EnvInit = {}) {
  const sent: Array<Record<string, unknown>> = []
  const listeners = new Map<string, Listener[]>()
  const addListener = (type: string, fn: Listener) => {
    const list = listeners.get(type) ?? []
    list.push(fn)
    listeners.set(type, list)
  }
  const parent = { postMessage: (msg: unknown) => { sent.push(msg as Record<string, unknown>) } }
  const win: Record<string, unknown> = { addEventListener: addListener, postMessage: () => {} }
  win.parent = init.standalone ? win : parent
  const doc = {
    readyState: 'complete',
    addEventListener: addListener,
    querySelector: (selector: string) => (init.querySelector ? init.querySelector(selector) : null),
    querySelectorAll: () => (init.elements ?? []) as ArrayLike<{ textContent?: string }>,
    body: { dispatchEvent: () => {} },
    documentElement: {},
  }
  const sandbox = {
    window: win,
    document: doc,
    Event: FakeEvent,
    KeyboardEvent: FakeEvent,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    console,
    ...init.globals,
  }
  vm.createContext(sandbox)
  let body = scriptBodyOf(init.mode, init.snapshot)
  if (init.expectWaitMs) body = body.replace('var EXPECT_WAIT_MS = 5000;', `var EXPECT_WAIT_MS = ${String(init.expectWaitMs)};`)
  if (init.elementWaitMs) body = body.replace('var ELEMENT_WAIT_MS = 3000;', `var ELEMENT_WAIT_MS = ${String(init.elementWaitMs)};`)
  vm.runInContext(body, sandbox)

  const dispatch = (data: unknown, source?: unknown) => {
    for (const fn of listeners.get('message') ?? []) fn({ data, source: source ?? win.parent })
  }
  const fireWindowEvent = (type: string, ev: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(ev as { data?: unknown; source?: unknown })
  }
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  const atoms = win.atoms as FakeAtoms
  return { sent, win, atoms, dispatch, fireWindowEvent, flush }
}

function findSent(env: ReturnType<typeof makeEnv>, kind: string): Record<string, unknown> {
  const msg = env.sent.find((m) => m['atoms'] === kind)
  expect(msg).toBeDefined()
  return msg as Record<string, unknown>
}

afterEach(() => {
  vi.useRealTimers()
})

describe('RUNTIME_SOURCE（vm 里的假环境）', () => {
  it('readyState 已完成时立即向父页面发 ready', () => {
    const env = makeEnv()
    expect(env.sent).toContainEqual({ atoms: 'ready' })
  })

  it('run 收到未知步骤类型立即回复失败', async () => {
    const env = makeEnv()
    env.dispatch({ atoms: 'run', id: 7, steps: [{ type: 'hover', selector: 'x' }] })
    await env.flush()
    const result = findSent(env, 'result')
    expect(result).toMatchObject({ atoms: 'result', id: 7, ok: false })
    expect(String(result['error'])).toContain('未知的步骤类型')
    expect(Array.isArray(result['errors'])).toBe(true)
  })

  it('expect：元素在但没有目标文字时，报"里没有找到文字"', async () => {
    const env = makeEnv({ elements: [{ textContent: '买酱油' }], expectWaitMs: 300 })
    env.dispatch({ atoms: 'run', id: 1, steps: [{ type: 'expect', selector: '[data-test=task]', text: '买牛奶' }] })
    // 轮询到上限（这里改成 300 毫秒）还没等到才报错
    await new Promise((resolve) => setTimeout(resolve, 600))
    const result = findSent(env, 'result')
    expect(result).toMatchObject({ atoms: 'result', id: 1, ok: false, error: '[data-test=task] 里没有找到文字"买牛奶"' })
  })

  it('expect：数量不符时报"期望 N 个 …，实际 M 个"', async () => {
    const env = makeEnv({ expectWaitMs: 300 })
    env.dispatch({ atoms: 'run', id: 2, steps: [{ type: 'expect', selector: '[data-test=task]', count: 1 }] })
    await new Promise((resolve) => setTimeout(resolve, 600))
    const result = findSent(env, 'result')
    expect(result).toMatchObject({ atoms: 'result', id: 2, ok: false, error: '期望 1 个 [data-test=task]，实际 0 个' })
  })

  it('expect：text 与 count 同时给时，count 数的是包含这段文字的元素（模型写"出现 0 次"表达不显示）', async () => {
    // 实测（2026-12-17）：筛选的验证项写成 {"text":"任务B","count":0}，意思是"任务B 不显示"；按元素总数去数，这一条永远不通过
    const elements = [{ textContent: '任务A' }, { textContent: '任务C' }]
    const run = async (step: Record<string, unknown>) => {
      const env = makeEnv({ elements, expectWaitMs: 200 })
      env.dispatch({ atoms: 'run', id: 3, steps: [{ type: 'expect', selector: '[data-test=todo-item]', ...step }] })
      await vi.waitFor(() => expect(env.sent.some((m) => m['atoms'] === 'result')).toBe(true))
      return env.sent.find((m) => m['atoms'] === 'result')
    }
    expect(await run({ text: '任务A', count: 1 })).toMatchObject({ ok: true })
    expect(await run({ text: '任务B', count: 0 })).toMatchObject({ ok: true })
    expect(await run({ text: '任务B', minCount: 1 })).toMatchObject({ ok: false, error: '期望至少 1 个包含"任务B"的 [data-test=todo-item]，实际 0 个' })
    expect(await run({ text: '任务C', count: 2 })).toMatchObject({ ok: false, error: '期望 2 个包含"任务C"的 [data-test=todo-item]，实际 1 个' })
    // 不给 text 时数的是元素总数
    expect(await run({ count: 2 })).toMatchObject({ ok: true })
    expect(await run({ count: 1 })).toMatchObject({ ok: false, error: '期望 1 个 [data-test=todo-item]，实际 2 个' })
  })

  it('期望的等待上限是 5 秒：应用恢复数据要经接口往返，2 秒会在慢网络或高负载下误判', () => {
    expect(RUNTIME_SOURCE).toContain('var EXPECT_WAIT_MS = 5000;')
  })

  it('click：元素稍后才出现（应用先读数据再渲染）时等它出现再点', async () => {
    // 实测（2026-12-17）：生成的应用常在 await window.atoms.get(...) 之后才渲染出控件
    let clicks = 0
    let lookups = 0
    const env = makeEnv({
      querySelector: (selector) => {
        lookups += 1
        return selector === '[data-test=add-button]' && lookups > 3 ? { click: () => { clicks += 1 } } : null
      },
    })
    env.dispatch({ atoms: 'run', id: 8, steps: [{ type: 'click', selector: '[data-test=add-button]' }] })
    await new Promise((resolve) => setTimeout(resolve, 700))
    const result = env.sent.filter((m) => m['atoms'] === 'result')[0]
    expect(result).toMatchObject({ atoms: 'result', id: 8, ok: true })
    expect(clicks).toBe(1)
  })

  it('click：等满上限还没有元素，报"找不到元素"', async () => {
    const env = makeEnv({ elementWaitMs: 300 })
    env.dispatch({ atoms: 'run', id: 9, steps: [{ type: 'click', selector: '[data-test=late]' }] })
    await new Promise((resolve) => setTimeout(resolve, 700))
    const result = env.sent.filter((m) => m['atoms'] === 'result')[0]
    expect(result).toMatchObject({ atoms: 'result', id: 9, ok: false, error: '找不到元素 [data-test=late]' })
  })

  it('动作之前等元素的上限是 3 秒', () => {
    expect(RUNTIME_SOURCE).toContain('var ELEMENT_WAIT_MS = 3000;')
  })

  // 2026-12-18 实测（本机部署的 React 待办重放）：验证步骤背靠背执行，三连"输入+添加"只落地
  // 一条——type 触发的 onChange 只把状态排进队列，框架的提交晚一拍；紧接着的 click 读到的是
  // 提交前的旧闭包（空文本），添加被吞，持久化验证项因此误报"刷新后不在"。
  it('type 之后等界面的提交再执行下一步：受控输入晚一拍更新状态时，紧跟着的 click 仍读到新值', async () => {
    class FakeInput {
      _v = ''
      dispatchEvent(ev: { type: string }) {
        if (ev.type === 'input') {
          const typed = this._v
          // 框架的提交：10 毫秒后才把闭包状态与显示值更新成刚输入的内容
          setTimeout(() => {
            committedText = typed
            input._v = typed
          }, 10)
        }
        return true
      }
    }
    Object.defineProperty(FakeInput.prototype, 'value', {
      get() {
        return this._v
      },
      set(v: string) {
        this._v = v
      },
    })
    let committedText = ''
    const items: { textContent: string }[] = []
    const input = new FakeInput()
    const button = {
      // 生成物常见写法：点击处理函数读的是闭包里的状态，不是输入框的当前值
      click() {
        const t = committedText.trim()
        if (!t) return
        items.push({ textContent: t })
        committedText = ''
        setTimeout(() => {
          input._v = ''
        }, 10)
      },
    }
    const env = makeEnv({
      elements: items,
      querySelector: (selector) =>
        selector.includes('new-todo-input') ? input : selector.includes('add-todo-button') ? button : null,
      globals: { HTMLInputElement: FakeInput },
      expectWaitMs: 200,
    })
    env.dispatch({
      atoms: 'run',
      id: 11,
      steps: [
        { type: 'type', selector: '[data-test=new-todo-input]', value: '任务A' },
        { type: 'click', selector: '[data-test=add-todo-button]' },
        { type: 'type', selector: '[data-test=new-todo-input]', value: '任务B' },
        { type: 'click', selector: '[data-test=add-todo-button]' },
        { type: 'type', selector: '[data-test=new-todo-input]', value: '任务C' },
        { type: 'click', selector: '[data-test=add-todo-button]' },
        { type: 'expect', selector: '[data-test=todo-item]', count: 3 },
      ],
    })
    await new Promise((resolve) => setTimeout(resolve, 700))
    const result = findSent(env, 'result')
    expect(result).toMatchObject({ atoms: 'result', id: 11, ok: true })
    expect(items.map((i) => i.textContent)).toEqual(['任务A', '任务B', '任务C'])
  })

  it('捕获 window 的 error 事件，随下一轮 result 回报并清空', async () => {
    const env = makeEnv()
    env.fireWindowEvent('error', { message: 'boom', filename: 'app.html', lineno: 12 })
    env.dispatch({ atoms: 'run', id: 3, steps: [{ type: 'wait', ms: 1 }] })
    // 步骤之间有 50 毫秒的提交等待（STEP_SETTLE_MS），结果要等它过了才回
    await new Promise((resolve) => setTimeout(resolve, 120))
    const result = findSent(env, 'result')
    expect(result).toMatchObject({ atoms: 'result', id: 3, ok: true, error: null })
    expect(result['errors']).toEqual(['boom (app.html:12)'])
    // 回复后清空：第二轮的 errors 为空
    env.dispatch({ atoms: 'run', id: 4, steps: [] })
    await env.flush()
    const second = env.sent.filter((m) => m['atoms'] === 'result')[1]
    expect(second).toMatchObject({ atoms: 'result', id: 4, ok: true, errors: [] })
  })

  it('run 消息来自非父页面时被忽略', async () => {
    const env = makeEnv()
    env.dispatch({ atoms: 'run', id: 5, steps: [{ type: 'bogus' }] }, { strange: true })
    await env.flush()
    expect(env.sent.some((m) => m['atoms'] === 'result')).toBe(false)
  })

  it('set：发出带 scope 的请求，saved.ok 后兑现；失败时带错误文字拒绝', async () => {
    const env = makeEnv()
    const p1 = env.atoms.set('tasks', '[]')
    const msg = findSent(env, 'set')
    expect(msg).toMatchObject({ atoms: 'set', key: 'tasks', value: '[]', scope: 'app' })
    env.dispatch({ atoms: 'saved', id: msg['id'] as number, ok: true })
    await expect(p1).resolves.toBe(true)

    const p2 = env.atoms.set('tasks', '[]')
    const second = env.sent.filter((m) => m['atoms'] === 'set')[1]
    expect(second).toBeDefined()
    env.dispatch({ atoms: 'saved', id: second!['id'] as number, ok: false, error: '存储已满' })
    await expect(p2).rejects.toThrow('存储已满')
  })

  it('get：收到 value 后兑现为字符串；verify 模式下 scope 是 verify', async () => {
    const env = makeEnv({ mode: 'verify' })
    expect(env.atoms.mode).toBe('verify')
    const p = env.atoms.get('draft')
    const msg = findSent(env, 'get')
    expect(msg).toMatchObject({ atoms: 'get', key: 'draft', scope: 'verify' })
    env.dispatch({ atoms: 'value', id: msg['id'] as number, value: 'hello' })
    await expect(p).resolves.toBe('hello')
  })

  it('不在 iframe 里：get 直接得到 null，set 直接拒绝', async () => {
    const env = makeEnv({ standalone: true })
    expect(env.sent).toEqual([])
    await expect(env.atoms.get('k')).resolves.toBeNull()
    await expect(env.atoms.set('k', 'v')).rejects.toThrow()
  })

  it('get 10 秒没有收到父页面回复就拒绝（假定时器）', async () => {
    vi.useFakeTimers()
    const env = makeEnv()
    let rejection: unknown = null
    const p = env.atoms.get('tasks').catch((e: unknown) => {
      rejection = e
      return null
    })
    vi.advanceTimersByTime(10000)
    await p
    // 沙箱 realm 里的 Error 不是宿主 Error 的实例，只按消息断言
    expect(rejection).not.toBeNull()
    expect(String((rejection as Error).message)).toContain('超时')
  })
})

describe('localStorage 垫片（ADR-0030）', () => {
  it('getItem 同步读快照：有键返回值、无键返回 null；快照在引导行里注入', () => {
    const env = makeEnv({ snapshot: { 'todo.tasks': '["a"]' } })
    const ls = env.win.localStorage as Storage
    expect(ls.getItem('todo.tasks')).toBe('["a"]')
    expect(ls.getItem('missing')).toBeNull()
  })

  it('setItem 同步更新内存并异步经存储桥发 set；removeItem 发 del；verify 模式带 scope', async () => {
    const env = makeEnv({ snapshot: { a: '1' } })
    const ls = env.win.localStorage as Storage
    ls.setItem('a', '2')
    ls.setItem('b', '3')
    expect(ls.getItem('a')).toBe('2')
    expect(ls.getItem('b')).toBe('3')
    expect(ls.length).toBe(2)
    expect(ls.key(1)).toBe('b')
    await env.flush()
    expect(env.sent).toContainEqual({ atoms: 'set', id: 1, key: 'a', value: '2', scope: 'app' })
    expect(env.sent).toContainEqual({ atoms: 'set', id: 2, key: 'b', value: '3', scope: 'app' })
    // 同键串行（见下一个用例）：set a 落地（收到 saved）之前，del a 排队不发
    env.dispatch({ atoms: 'saved', id: 1, ok: true })
    ls.removeItem('a')
    expect(ls.getItem('a')).toBeNull()
    await env.flush()
    expect(env.sent).toContainEqual({ atoms: 'del', id: 3, key: 'a', scope: 'app' })
  })

  it('同一个键连续写：上一个写没落地前不发下一个，未上路的写合并成最新一条', async () => {
    // 三个连点曾经是三个并发 PUT——同键并发写没有顺序保证，旧值可能最后落库，
    // 表现为「刷新后仍是 3」偶发不通过（冷启动路由首编译延迟抖动最大时最容易复现）
    const env = makeEnv()
    const ls = env.win.localStorage as Storage
    ls.setItem('count', '1')
    await env.flush()
    expect(env.sent.filter((m) => m['atoms'] === 'set')).toHaveLength(1)

    // 第一个写还在路上，又写两次：不并发发第二个写，内存里已是最新值
    ls.setItem('count', '2')
    ls.setItem('count', '3')
    await env.flush()
    expect(ls.getItem('count')).toBe('3')
    expect(env.sent.filter((m) => m['atoms'] === 'set')).toHaveLength(1)

    // 第一个写收到 saved 之后，才把合并后的最新值发出去
    env.dispatch({ atoms: 'saved', id: 1, ok: true })
    await env.flush()
    const sets = env.sent.filter((m) => m['atoms'] === 'set')
    expect(sets).toHaveLength(2)
    expect(sets[1]!['value']).toBe('3')

    // set 在路上时 removeItem：落地后补发 del
    ls.removeItem('count')
    await env.flush()
    expect(env.sent.filter((m) => m['atoms'] === 'del')).toHaveLength(0)
    env.dispatch({ atoms: 'saved', id: 2, ok: true })
    await env.flush()
    expect(env.sent.filter((m) => m['atoms'] === 'del')).toHaveLength(1)
  })

  it('verify 模式下写操作照发 verify scope（父页面按前缀落库）', async () => {
    const env = makeEnv({ mode: 'verify', snapshot: { k: 'v' } })
    const ls = env.win.localStorage as Storage
    expect(ls.getItem('k')).toBe('v')
    ls.setItem('k', 'v2')
    await env.flush()
    expect(env.sent).toContainEqual({ atoms: 'set', id: 1, key: 'k', value: 'v2', scope: 'verify' })
  })

  it('clear 清掉全部键并逐键发 del', async () => {
    const env = makeEnv({ snapshot: { a: '1', b: '2' } })
    const ls = env.win.localStorage as Storage
    ls.clear()
    expect(ls.length).toBe(0)
    expect(ls.getItem('a')).toBeNull()
    await env.flush()
    const dels = env.sent.filter((m) => m['atoms'] === 'del').map((m) => m['key'])
    expect(dels.sort()).toEqual(['a', 'b'])
  })

  it('sessionStorage 不垫：原生访问会抛错的行为保持不变', () => {
    const env = makeEnv()
    expect('sessionStorage' in env.win).toBe(false)
  })

  it('不在 iframe 里（standalone）：写操作不抛错，只把保存失败计入运行时错误', async () => {
    const env = makeEnv({ standalone: true, snapshot: { a: '1' } })
    const ls = env.win.localStorage as Storage
    expect(ls.getItem('a')).toBe('1')
    expect(() => ls.setItem('a', '2')).not.toThrow()
    expect(ls.getItem('a')).toBe('2')
  })
})
