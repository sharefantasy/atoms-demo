// 验证项与代码之间的定位名契约：验证项用 data-test 定位，代码必须实现这些名字（规格先于代码，ADR-0017）。
// 提示词据此告诉工程师必须实现哪些定位名，构建层检查据此核对（ADR-0020）；选择器的形状在模型输出的边界上就查。
import type { VerificationPlan, VerifyStep } from '../../shared/types/platform'

function stepsOf(plan: VerificationPlan): VerifyStep[][] {
  return plan.checks.map((check) => [...check.steps, ...(check.after ?? [])])
}

/** 验证项里用到的 data-test 名，去重、按出现顺序。没有选择器的步骤（wait）跳过。 */
export function dataTestNames(plan: VerificationPlan | null | undefined): string[] {
  const names: string[] = []
  for (const steps of plan ? stepsOf(plan) : []) {
    for (const step of steps) {
      if (!('selector' in step)) continue
      for (const m of step.selector.matchAll(/data-test\s*=\s*(?:(["'`])([^"'`]+)\1|([^\]\s]+))/g)) {
        const name = (m[2] ?? m[3] ?? '').trim()
        if (name !== '' && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 代码里有没有这个定位名。逐字匹配三种写法：HTML 属性（data-test="x"，含模板串里的）、
 * 不带引号的属性值、脚本里与它相同的字符串（dataset.test = 'x'、setAttribute('data-test', 'x')）。
 * 拼接出来的名字（'item-' + id）认不出来，按没有处理：验证项不该用带数据的定位名（ADR-0019）。
 */
export function hasDataTest(html: string, name: string): boolean {
  const escaped = escapeRegExp(name)
  return new RegExp(`["'\`]${escaped}["'\`]|data-test\\s*=\\s*${escaped}(?=[\\s/>])`).test(html)
}

/**
 * 选择器看着像一条合法的 CSS：运行时用 querySelector 找元素，模型写出的选择器到浏览器里才报"选择器无效"就晚了。
 * 挡住实测见过的几类：方括号嵌套（[data-test=a [data-test=b]:nth-child(2)]）、括号或引号不成对、别的引擎的写法（XPath、text=）。
 * 只做形状检查，不保证页面上找得到元素。
 */
export function plausibleSelector(selector: string): boolean {
  if (selector.trim() === '' || /^\.?\//.test(selector) || selector.includes('>>') || /(^|[\s>+~])(text|role|button)=/i.test(selector)) {
    return false
  }
  let brackets = 0
  let parens = 0
  let quote: string | null = null
  for (const ch of selector) {
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '[') {
      brackets += 1
      if (brackets > 1) return false
    } else if (ch === ']') {
      brackets -= 1
      if (brackets < 0) return false
    } else if (ch === '(') {
      parens += 1
    } else if (ch === ')') {
      parens -= 1
      if (parens < 0) return false
    }
  }
  return brackets === 0 && parens === 0 && quote === null
}
