// 提示词：每一步只要这一步的内容。每一份提示词是 server/agent/prompts/ 下的一个文件，这里只负责把数据拼成消息（ADR-0023）。
// 文字用项目的叙述语言（BR-16）；验证项用 data-test 定位，持久化用 window.atoms 存取。
// 验证项用到的 data-test 是规格定的定位名：代码与补丁必须逐字实现（ADR-0020）。

import type { PerspectiveRole } from '../../shared/team'
import { TEAM_NAMES } from '../../shared/team'
import type { Language, Mode, Perspective, SpecData, PlanData, VerificationPlan } from '../../shared/types/platform'
import type { ChatMessage } from './model/gateway'
import { promptRule, renderPrompt } from './prompt-files'
import type { PromptFile } from './prompt-files'
import { dataTestNames } from './selectors'

function langRule(language: Language): string {
  return language === 'zh'
    ? '所有面向用户的文字都用中文。'
    : 'All user-facing text must be in English.'
}

/** 有研讨时，汇总那次调用的用户消息多出简报与每条意见。 */
function deliberationBlock(deliberation: { brief: string; perspectives: Perspective[] }): string {
  const opinions = deliberation.perspectives.map((p) => `- ${p.role}：${p.point}（考虑：${p.note}）`)
  return `\n主助手的简报：${deliberation.brief}${opinions.length > 0 ? `\n收到的意见：\n${opinions.join('\n')}` : ''}`
}

export function specMessages(
  text: string,
  mode: Mode,
  language: Language,
  deliberation?: { brief: string; perspectives: Perspective[] },
): ChatMessage[] {
  const questionRule =
    mode === 'plan' || mode === 'plan-race'
      ? `另外给一个单选题 question：{"question": "...", "options": [{"id": "a", "label": "..."}, {"id": "b", "label": "..."}]}，用来消除这句话里最大的歧义。`
      : ''
  // 系统消息来自 prompts/main-assemble.md：没有研讨时 assemblyRule 为空，没有提问环节时 questionRule 为空。
  const system = renderPrompt('main-assemble', {
    langRule: langRule(language),
    questionRule,
    assemblyRule: deliberation ? promptRule('assembly') : '',
  })
  return [
    { role: 'system', content: system },
    { role: 'user', content: `用户的需求：${text}${deliberation ? deliberationBlock(deliberation) : ''}` },
  ]
}

/** 主助手写简报：请谁、为什么（prompts/main-brief.md）。 */
export function briefMessages(text: string, language: Language): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt('main-brief', { langRule: langRule(language) }) },
    { role: 'user', content: `用户的需求：${text}` },
  ]
}

/** 四位角色的意见各有一份提示词文件；工程的那份叫 engineer-view，与它之后写代码的调用区分。 */
const PERSPECTIVE_FILES = {
  product: 'product',
  design: 'design',
  engineer: 'engineer-view',
  verifier: 'verifier',
} as const satisfies Record<PerspectiveRole, PromptFile>

/** 一位角色的一条意见：它看到的是需求原话与简报，看不到别的角色的意见。 */
/** 恢复轮路由那次调用的消息（ADR-0029 补记二）：主助手判断这一轮由谁接手。 */
export function routeMessages(failedItems: string[], nth: number, language: Language): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt('main-route', { langRule: langRule(language) }) },
    { role: 'user', content: `这是第 ${nth} 轮恢复。未通过的项：${JSON.stringify(failedItems)}` },
  ]
}

export function perspectiveMessages(text: string, brief: string, role: PerspectiveRole, language: Language): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt(PERSPECTIVE_FILES[role], { langRule: langRule(language) }) },
    { role: 'user', content: `用户的需求：${text}\n主助手的简报：${brief}` },
  ]
}

/** 主助手的计划（prompts/main-plan.md）：回答了之前的单选题就落实到计划里，跳过了就按它的判断来。 */
export function planMessages(spec: SpecData, answer: string | null, language: Language): ChatMessage[] {
  const answerRule = answer
    ? `用户对之前问题的回答是：「${answer}」，把它落实到计划里。`
    : '用户跳过了之前的问题，按你的判断来。'
  return [
    { role: 'system', content: renderPrompt('main-plan', { langRule: langRule(language), answerRule }) },
    { role: 'user', content: `规格：${JSON.stringify(spec)}` },
  ]
}

/** 代码里必须出现的定位名清单（ADR-0020）；验证项没有用到 data-test 时不提。 */
function requiredNamesLine(verification: VerificationPlan | null | undefined): string {
  const names = dataTestNames(verification)
  if (names.length === 0) return ''
  return `\n验证项用下面的 data-test 定位，代码里必须逐字出现这些名字（多出来的 data-test 不限）：${names.join('、')}`
}

export function codeMessages(
  spec: SpecData,
  verification: VerificationPlan,
  plan: PlanData | null,
  language: Language,
): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt('engineer-code', { langRule: langRule(language) }) },
    {
      role: 'user',
      content: `规格：${JSON.stringify(spec)}
验证项（每条完成标准都要能在浏览器里执行通过）：${JSON.stringify(verification)}${requiredNamesLine(verification)}${plan ? `\n计划：${JSON.stringify(plan)}` : ''}`,
    },
  ]
}

/** 跟进消息的判定与变更规格在同一次调用（ADR-0014）。existing 是现有文件里已经有的定位名，验证项优先沿用；现有文件一并给出，验证项要按代码实际有的 data-test 写。
 * 验证项的格式在 prompts/rules/check-format.md 里写全，规格与这里用同一段文字：这次调用里看不到规格的提示词（实测：只写"与规格验证项相同"时，4 次里 3 次漏了 criterion）。 */
export function editDecideMessages(
  text: string,
  spec: SpecData | null,
  existingDataTests: string[],
  language: Language,
  currentHtml: string | null = null,
): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt('main-edit-decide', { langRule: langRule(language) }) },
    {
      role: 'user',
      content: `用户的话：${text}${spec ? `\n当前规格：${JSON.stringify(spec)}` : ''}${existingDataTests.length > 0 ? `\n现有文件里已有的 data-test：${existingDataTests.join('、')}` : ''}${currentHtml ? `\n现有文件：\n${currentHtml}` : ''}`,
    },
  ]
}

/** 写补丁（prompts/engineer-patch.md）。现有文件里已有的定位名一并给出：补丁不得删除或改名它们（ADR-0029）。 */
export function patchMessages(
  context: { summary: string; changes: string[]; criteria: string[]; verification: VerificationPlan | null },
  currentHtml: string,
  language: Language,
): ChatMessage[] {
  const existing = existingDataTests(currentHtml)
  return [
    { role: 'system', content: renderPrompt('engineer-patch', { langRule: langRule(language) }) },
    {
      role: 'user',
      content: `变更说明：${JSON.stringify(context)}
这次修改的验证项（补丁之后要在浏览器里执行通过）：${JSON.stringify(context.verification)}${requiredNamesLine(context.verification)}${existing.length > 0 ? `\n现有文件里已有的 data-test（不得删除或改名）：${existing.join('、')}` : ''}
现有文件：\n${currentHtml}`,
    },
  ]
}

export function repairMessages(input: {
  text: string
  spec: SpecData | null
  plan: PlanData | null
  verification: VerificationPlan | null
  currentHtml: string | null
  failedItems: string[]
  language: Language
  /** 上一轮输出不可用的原因（ADR-0029 补记）；首次为空串。 */
  reminder?: string
  /** 恢复轮路由请到的角色与它的意见（ADR-0029 补记二）；没有请角色时没有这一项。 */
  teamVoice?: { role: PerspectiveRole; point: string; note: string }
}): ChatMessage[] {
  // 有代码就以补丁修，没有代码（上次没留下任何东西）就整份重写：两份提示词各是一个文件
  const file: PromptFile = input.currentHtml ? 'engineer-repair-patch' : 'engineer-repair-full'
  const system = renderPrompt(file, { langRule: langRule(input.language), reminder: input.reminder ?? '' })
  // 点将的意见是这一轮修复的主输入（ADR-0029 补记二）；没有请角色时这一行不出现
  const teamVoice = input.teamVoice
    ? `本轮流路由请 ${TEAM_NAMES[input.teamVoice.role]}（${input.teamVoice.role}）先看过：${input.teamVoice.point}（考虑：${input.teamVoice.note}）。这一轮优先按它的意见修。`
    : ''
  if (input.currentHtml) {
    return [
      { role: 'system', content: system },
      {
        role: 'user',
        content: `用户最初的话：${input.text}
未通过的项：${JSON.stringify(input.failedItems)}
${input.spec ? `规格：${JSON.stringify(input.spec)}` : ''}
验证项：${JSON.stringify(input.verification)}${requiredNamesLine(input.verification)}${teamVoice ? `\n${teamVoice}` : ''}
现有文件：\n${input.currentHtml}`,
      },
    ]
  }
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `用户最初的话：${input.text}
${input.spec ? `规格：${JSON.stringify(input.spec)}` : ''}
验证项：${JSON.stringify(input.verification)}${requiredNamesLine(input.verification)}${input.plan ? `\n计划：${JSON.stringify(input.plan)}` : ''}`,
    },
  ]
}

/** 现有文件里已经有的 data-test 名：HTML 属性与脚本里的字符串都算（给修改判定沿用）。 */
export function existingDataTests(html: string): string[] {
  const names: string[] = []
  for (const m of html.matchAll(/data-test\s*=\s*["'`]([^"'`]+)["'`]|dataset\.test\s*=\s*["'`]([^"'`]+)["'`]/g)) {
    const name = (m[1] ?? m[2] ?? '').trim()
    if (name !== '' && !names.includes(name)) names.push(name)
  }
  return names
}
