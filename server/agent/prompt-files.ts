// 提示词文件的加载：一次模型调用对应 server/agent/prompts/ 下的一个 Markdown 文件，构建时按原文内联（ADR-0023）。
// 占位符 {{名字}} 换成给定的值，{{rules/名字}} 换成共用的规则片段；有占位符却没有值就报错，不带着花括号发给模型。
// 取舍：Atoms 的角色设定在它的服务里，外部看不到；这里每份提示词都是仓库里能直接读的文件。

import design from './prompts/design.md'
import engineerCode from './prompts/engineer-code.md'
import engineerView from './prompts/engineer-view.md'
import engineerPatch from './prompts/engineer-patch.md'
import engineerRepairFull from './prompts/engineer-repair-full.md'
import engineerRepairPatch from './prompts/engineer-repair-patch.md'
import mainAssemble from './prompts/main-assemble.md'
import mainBrief from './prompts/main-brief.md'
import mainEditDecide from './prompts/main-edit-decide.md'
import mainPlan from './prompts/main-plan.md'
import mainRoute from './prompts/main-route.md'
import product from './prompts/product.md'
import verifier from './prompts/verifier.md'
import artifact from './prompts/rules/artifact.md'
import assembly from './prompts/rules/assembly.md'
import checkFormat from './prompts/rules/check-format.md'
import json from './prompts/rules/json.md'
import selector from './prompts/rules/selector.md'

/** 主助手（main-*）与工程 Dave（engineer-*）的每一份提示词；四位角色的意见各一份。 */
const FILES = {
  'main-brief': mainBrief,
  'main-assemble': mainAssemble,
  'main-plan': mainPlan,
  'main-edit-decide': mainEditDecide,
  'main-route': mainRoute,
  'engineer-view': engineerView,
  'engineer-code': engineerCode,
  'engineer-patch': engineerPatch,
  'engineer-repair-patch': engineerRepairPatch,
  'engineer-repair-full': engineerRepairFull,
  product,
  design,
  verifier,
} as const

/** 共用的规则片段：几份提示词里同一段文字只写一处。 */
const RULES = { assembly, artifact, 'check-format': checkFormat, json, selector } as const

export type PromptFile = keyof typeof FILES
export type RuleFile = keyof typeof RULES

const PLACEHOLDER = /\{\{\s*([a-zA-Z][a-zA-Z0-9-]*(?:\/[a-zA-Z][a-zA-Z0-9-]*)?)\s*\}\}/g

/** 一段共用的规则片段的原文。 */
export function promptRule(name: RuleFile): string {
  return RULES[name].trim()
}

/** 渲染一份提示词文件：文件就是系统消息，数据由代码另外拼成用户消息。 */
export function renderPrompt(file: PromptFile, vars: Record<string, string>): string {
  return FILES[file].trim().replace(PLACEHOLDER, (whole: string, name: string) => {
    if (name.startsWith('rules/')) {
      const rule = RULES[name.slice('rules/'.length) as RuleFile]
      if (rule !== undefined) return rule.trim()
    }
    const value = vars[name]
    if (value === undefined) throw new Error(`提示词 ${file} 的占位符 ${whole} 没有值`)
    return value
  })
}
