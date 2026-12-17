// 定位名契约（ADR-0020）：验证项用到的 data-test 名怎样提取、代码里怎样算"有"，以及提示词是否把契约带给了工程师。
import { describe, expect, it } from 'vitest'
import type { VerificationPlan } from '../../shared/types/platform'
import { dataTestNames, hasDataTest, plausibleSelector } from '../../server/agent/selectors'
import { codeMessages, editDecideMessages, existingDataTests, patchMessages, repairMessages, specMessages } from '../../server/agent/prompts'

const plan: VerificationPlan = {
  checks: [
    {
      criterion: '添加后列表里出现这一条',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=todo-input]', value: '买牛奶' },
        { type: 'click', selector: '[data-test="add-button"]' },
        { type: 'wait', ms: 100 },
        { type: 'expect', selector: '[data-test=todo-list] [data-test=todo-item]:first-child', count: 1 },
        { type: 'expect', selector: '[data-test=todo-input]', count: 1 },
      ],
    },
    {
      criterion: '刷新后仍在',
      kind: 'persistence',
      steps: [{ type: 'click', selector: '[data-test=add-button]' }],
      after: [{ type: 'expect', selector: '[data-test=todo-item]', text: '买牛奶' }],
    },
  ],
}

describe('dataTestNames', () => {
  it('取出验证项用到的 data-test 名：引号有无都认，复合选择器里的都取，去重、按出现顺序，wait 不算，after 也算', () => {
    expect(dataTestNames(plan)).toEqual(['todo-input', 'add-button', 'todo-list', 'todo-item'])
  })

  it('没有验证项时是空清单', () => {
    expect(dataTestNames(null)).toEqual([])
    expect(dataTestNames({ checks: [] })).toEqual([])
  })
})

describe('hasDataTest', () => {
  it('HTML 属性、模板串里的属性、脚本里的字符串、不带引号的属性值都算有', () => {
    expect(hasDataTest('<input data-test="todo-input">', 'todo-input')).toBe(true)
    expect(hasDataTest("<li data-test='todo-item'>", 'todo-item')).toBe(true)
    expect(hasDataTest('<ul data-test=todo-list id="l">', 'todo-list')).toBe(true)
    // 实测（2026-12-17）：模型给用脚本创建的元素打标记的写法
    expect(hasDataTest("li.dataset.test = 'todo-item'", 'todo-item')).toBe(true)
    expect(hasDataTest('cb.setAttribute("data-test", "todo-checkbox")', 'todo-checkbox')).toBe(true)
    expect(hasDataTest('list.innerHTML = rows.map((r) => `<li data-test="todo-item">${r.text}</li>`)', 'todo-item')).toBe(true)
  })

  it('名字只是前缀、或者由拼接得到，都不算有', () => {
    expect(hasDataTest('<li data-test="todo-item-2">', 'todo-item')).toBe(false)
    expect(hasDataTest("li.dataset.test = 'todo-' + kind", 'todo-item')).toBe(false)
    expect(hasDataTest('<div>todo-item</div>', 'todo-item')).toBe(false)
  })

  it('名字里的正则特殊字符按字面匹配', () => {
    expect(hasDataTest('<input data-test="form.name[0]">', 'form.name[0]')).toBe(true)
    expect(hasDataTest('<input data-test="formXname0">', 'form.name[0]')).toBe(false)
  })
})

describe('plausibleSelector', () => {
  it('常见的 CSS 写法都算合法', () => {
    for (const s of ['[data-test=add]', '[data-test="add button"]', '#add', 'li.item:nth-child(2)', 'input[data-test=toggle]:checked', 'ul > li', '[data-test=a][data-role=b]', '[data-test=text=x]']) {
      expect(plausibleSelector(s)).toBe(true)
    }
  })

  it('方括号嵌套、括号或引号不成对、别的引擎的写法都不算（实测模型写过方括号嵌套）', () => {
    for (const s of ['[data-test=todo-list [data-test=todo-item]:nth-child(2)] [data-test=todo-toggle]', '[data-test=a', 'li:nth-child(2', '[data-test="a]', '//div[@data-test="a"]', 'button=添加', 'text=添加', '[data-test=a] >> nth=1', '']) {
      expect(plausibleSelector(s)).toBe(false)
    }
  })
})

describe('提示词带上了定位名契约', () => {
  it('规格：选择器只用固定的 data-test 名，不把数据写进去', () => {
    const system = specMessages('做一个待办清单', 'build', 'zh')[0]!.content
    expect(system).toContain('不要把具体数据写进选择器')
  })

  it('写代码：列出验证项要用的 data-test，要求逐字出现；验证项没用 data-test 时不列', () => {
    const user = codeMessages({ title: 't', goal: 'g', points: [], criteria: [], outOfScope: [] }, plan, null, 'zh')[1]!.content
    expect(user).toContain('必须逐字出现这些名字')
    expect(user).toContain('todo-input、add-button、todo-list、todo-item')
    const none = codeMessages({ title: 't', goal: 'g', points: [], criteria: [], outOfScope: [] }, { checks: [] }, null, 'zh')[1]!.content
    expect(none).not.toContain('必须逐字出现')
  })

  it('写补丁：带上这次修改的验证项与定位名（实测此前没带，补丁无从知道该用哪些 data-test）', () => {
    const user = patchMessages({ summary: '加筛选', changes: ['加三个筛选按钮'], criteria: ['点"已完成"只剩已完成'], verification: plan }, '<p>现有文件</p>', 'zh')[1]!.content
    expect(user).toContain('"checks"')
    expect(user).toContain('todo-input、add-button、todo-list、todo-item')
    expect(user).toContain('<p>现有文件</p>')
  })

  it('修改判定：把现有文件里已有的 data-test 给出来沿用', () => {
    const html = '<input data-test="todo-input"><button data-test=\'add-button\'>'
    expect(existingDataTests(html + '<script>li.dataset.test = "todo-item"</script>')).toEqual(['todo-input', 'add-button', 'todo-item'])
    const user = editDecideMessages('加筛选', null, existingDataTests(html), 'zh')[1]!.content
    expect(user).toContain('现有文件里已有的 data-test：todo-input、add-button')
    expect(editDecideMessages('加筛选', null, [], 'zh')[1]!.content).not.toContain('已有的 data-test')
  })

  it('修改判定：验证项的格式在这次调用里写全（实测只写"与规格验证项相同"时，4 次里 3 次漏了 criterion）', () => {
    const system = editDecideMessages('加筛选', null, [], 'zh')[0]!.content
    for (const part of ['"criterion"', '"kind": "interaction"', '"steps"', '条数相同', '不是文字']) expect(system).toContain(part)
    // 规格与修改判定用的是同一段格式说明
    const specSystem = specMessages('做待办', 'build', 'zh')[0]!.content
    for (const part of ['"criterion"', 'persistence', '条数相同', '不是文字', 'count 写 0 表示它不显示', '匹配到的第一个元素', '前后不矛盾']) expect(specSystem).toContain(part)
  })

  it('修改判定：给出当前文件，验证项按代码实际有的 data-test 写（实测：完成的待办换了 data-test，没看代码写出的验证项找不到元素）', () => {
    const doc = '<!doctype html>\n<html><body><p>你好</p></body></html>'
    const user = editDecideMessages('加筛选', null, [], 'zh', doc)[1]!.content
    expect(user).toContain(`现有文件：\n${doc}`)
    expect(editDecideMessages('加筛选', null, [], 'zh')[1]!.content).not.toContain('现有文件：')
    expect(editDecideMessages('加筛选', null, [], 'zh', doc)[0]!.content).toContain('先看清现有文件')
  })

  it('写代码与写补丁：data-test 不随状态变化（验证按 data-test 计数）', () => {
    const spec = { title: 't', goal: 'g', points: [], criteria: [], outOfScope: [] }
    expect(codeMessages(spec, { checks: [] }, null, 'zh')[0]!.content).toContain('data-test 不随状态变化')
    expect(patchMessages({ summary: 's', changes: [], criteria: [], verification: null }, '<p>x</p>', 'zh')[0]!.content).toContain('data-test 不随状态变化')
  })

  it('写补丁拿到现有定位名；写补丁与续做修复的提示词都写明不得删除或改名已有的 data-test（ADR-0029）', () => {
    const html = '<input data-test="todo-input"><button data-test="add-button">添加</button>'
    const context = { summary: 's', changes: [], criteria: [], verification: null }
    const user = patchMessages(context, html, 'zh')[1]!.content
    expect(user).toContain('现有文件里已有的 data-test（不得删除或改名）：todo-input、add-button')
    // 现有文件里没有定位名时不提这一句
    expect(patchMessages(context, '<p>x</p>', 'zh')[1]!.content).not.toContain('不得删除或改名）：')
    const repairSystem = repairMessages({ text: '做待办', spec: null, plan: null, verification: null, currentHtml: '<p>x</p>', failedItems: [], language: 'zh' })[0]!.content
    for (const system of [patchMessages(context, html, 'zh')[0]!.content, repairSystem]) {
      expect(system).toContain('不得删除或改名')
    }
  })

  it('断言"不出现"的规则：规格与修改判定用同一段定位名规则（实测：日历的验证项断言每个日期格都有的定位名数量为 0，永远过不了）', () => {
    for (const system of [specMessages('做日历', 'build', 'zh')[0]!.content, editDecideMessages('加月视图', null, [], 'zh')[0]!.content]) {
      expect(system).toContain('断言"不出现"（count 为 0）时，选择器要用只属于那个视图或状态的定位名')
      expect(system).toContain('那样的断言永远过不了')
    }
  })

  it('从草稿继续的修复：带上验证项与定位名', () => {
    const withFile = repairMessages({ text: '做待办', spec: null, plan: null, verification: plan, currentHtml: '<p>x</p>', failedItems: ['找不到 todo-item'], language: 'zh' })[1]!.content
    expect(withFile).toContain('todo-input、add-button、todo-list、todo-item')
    const fromScratch = repairMessages({ text: '做待办', spec: null, plan: null, verification: plan, currentHtml: null, failedItems: [], language: 'zh' })[1]!.content
    expect(fromScratch).toContain('必须逐字出现这些名字')
  })
})
