// 提示词：每一步只要这一步的内容；输出格式在这里约定（规格/计划/修改要 JSON，代码要整份 HTML）。
// 文字用项目的叙述语言（BR-16）；验证项用 data-test 定位，持久化用 window.atoms 存取。
// 验证项用到的 data-test 是规格定的定位名：代码与补丁必须逐字实现（ADR-0020）。

import type { PerspectiveRole } from '../../shared/team'
import type { Language, Perspective, SpecData, PlanData, VerificationPlan } from '../../shared/types/platform'
import type { ChatMessage } from './model/gateway'
import { promptRule, renderPrompt } from './prompt-files'
import type { PromptFile } from './prompt-files'
import { dataTestNames } from './selectors'

function langRule(language: Language): string {
  return language === 'zh'
    ? '所有面向用户的文字都用中文。'
    : 'All user-facing text must be in English.'
}

const JSON_RULE = '只输出一个 JSON 对象，不要任何解释文字，不要用代码围栏包起来。'

const SELECTOR_RULE =
  '选择器只用固定的 data-test 名（如 [data-test=todo-item]），不要把具体数据写进选择器（不要写 [data-test=todo-item-买牛奶]）；要操作某一条，就在这一条自己的 steps 里只准备那一项，让选择器匹配到它。'

/** 验证项的格式：规格与修改判定两处用同一段文字。修改判定的那次调用里看不到规格的提示词，格式必须在这里写全（实测：只写"与规格验证项相同"时，4 次里 3 次漏了 criterion）。 */
const CHECK_FORMAT = `- verification.checks 与 criteria 一一对应，条数相同、不能为空；每条格式：{"criterion": "与对应完成标准完全一致的文字", "kind": "interaction" 或 "persistence", "steps": [...]}。persistence 另有 "after": [...]（刷新之后再执行的期望）。
- steps 的动作只有五种，每一项都是下面这样的对象、不是文字：{"type":"type","selector":"[data-test=...]","value":"..."}、{"type":"click","selector":"..."}、{"type":"press","selector":"...","key":"Enter"}、{"type":"expect","selector":"...","text":"...","count":N,"minCount":N 可选}、{"type":"wait","ms":N}。
- expect 的数法：给了 text，count / minCount 数的是"包含这段文字的元素"（count 写 0 表示它不显示）；只给 count，数的是匹配选择器的元素总数。
- type / click / press 作用于选择器匹配到的第一个元素：要操作或断言哪一条，就只准备这一条或最先添加它；不要点了第一条却断言另一条（实测：加了两条、点了第一条、断言的是第二条）。
- 写完每条验证项自查一遍：expect 的期望要与前面 steps 造出的状态一致，同一份验证项里前后不矛盾——切换（toggle）了某一条，它的状态就变了：原本未完成的变成已完成，之后"已完成"筛选下它出现、"未完成"筛选下它不出现（实测："未完成"与"已完成"两条都期望被切换的那一条出现，应用没错、验证项自相矛盾）。`

/** 有研讨时，汇总那次调用的用户消息多出简报与每条意见。 */
function deliberationBlock(deliberation: { brief: string; perspectives: Perspective[] }): string {
  const opinions = deliberation.perspectives.map((p) => `- ${p.role}：${p.point}（考虑：${p.note}）`)
  return `\n主助手的简报：${deliberation.brief}${opinions.length > 0 ? `\n收到的意见：\n${opinions.join('\n')}` : ''}`
}

export function specMessages(
  text: string,
  mode: 'build' | 'plan' | 'race',
  language: Language,
  deliberation?: { brief: string; perspectives: Perspective[] },
): ChatMessage[] {
  const questionRule =
    mode === 'plan'
      ? `另外给一个单选题 question：{"question": "...", "options": [{"id": "a", "label": "..."}, {"id": "b", "label": "..."}]}，用来消除这句话里最大的歧义。`
      : ''
  // 系统消息来自 prompts/main-assemble.md；没有研讨时 assemblyRule 为空，与迁入文件之前逐字相同。
  const system = renderPrompt('main-assemble', {
    langRule: langRule(language),
    questionRule,
    checkFormat: CHECK_FORMAT,
    selectorRule: SELECTOR_RULE,
    jsonRule: JSON_RULE,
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
    { role: 'system', content: renderPrompt('main-brief', { langRule: langRule(language), jsonRule: JSON_RULE }) },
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
export function perspectiveMessages(text: string, brief: string, role: PerspectiveRole, language: Language): ChatMessage[] {
  return [
    { role: 'system', content: renderPrompt(PERSPECTIVE_FILES[role], { langRule: langRule(language), jsonRule: JSON_RULE }) },
    { role: 'user', content: `用户的需求：${text}\n主助手的简报：${brief}` },
  ]
}

export function planMessages(spec: SpecData, answer: string | null, language: Language): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是开发平台的负责人。基于规格写一份实现计划。${langRule(language)}
${answer ? `用户对之前问题的回答是：「${answer}」，把它落实到计划里。` : '用户跳过了之前的问题，按你的判断来。'}
输出 JSON：{"plan": {"summary": "...", "steps": [{"title": "...", "detail": "..."}], "decisions": [{"title": "...", "reason": "..."}], "verification": [{"criterion": "...", "how": "..."}]}}
- steps 是实现步骤（给工程师看）；decisions 是关键决定与理由；verification 与规格的完成标准一一对应，how 说明在浏览器里怎么验。
${JSON_RULE}`,
    },
    { role: 'user', content: `规格：${JSON.stringify(spec)}` },
  ]
}

function artifactRules(language: Language): string {
  return `产物是一个自包含的单个 HTML 文件，规则：
- 样式与脚本全部内联；不引用任何外部资源（不出现 http://、https://、// 开头的地址，不用 <script src>、<link href>）；图片用内联的 SVG 或 CSS 图形代替。
- 页面以 <!doctype html> 开始、以 </html> 结束，包含 <html> 与 <body>。
- 可交互元素都加 data-test 属性（如 data-test="add-button"），验证会用它定位；用脚本创建的元素也要加（el.dataset.test = "…" 或模板里的 data-test="…"）。
- data-test 不随状态变化：同一个元素在任何状态下都是同一个 data-test（完成与未完成的待办都是 data-test="todo-item"，完成状态另用 class 或 data-done 表示）——验证按 data-test 计数，随状态改名会让验证项找不到元素。
- 输入框里按回车要生效，就在输入框上监听 keydown（e.key === 'Enter'）并调用添加逻辑：验证时派发的是键盘事件，不会触发浏览器对表单的隐式提交。
- 需要保存的数据用注入的运行时存取：await window.atoms.get('key') / await window.atoms.set('key', JSON.stringify(value)) / await window.atoms.remove('key')，存储桥只有这三个方法；key 用有含义的名字。不要用 localStorage。
- 尽量小、尽量简单，但交互必须真实可用。${langRule(language)}`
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
    {
      role: 'system',
      content: `你是开发平台的工程师，按规格写出完整产物。${artifactRules(language)}
直接输出完整的 HTML 文本，不要解释，不要用代码围栏包起来。`,
    },
    {
      role: 'user',
      content: `规格：${JSON.stringify(spec)}
验证项（每条完成标准都要能在浏览器里执行通过）：${JSON.stringify(verification)}${requiredNamesLine(verification)}${plan ? `\n计划：${JSON.stringify(plan)}` : ''}`,
    },
  ]
}

/** 跟进消息的判定与变更规格在同一次调用（ADR-0014）。existing 是现有文件里已经有的定位名，验证项优先沿用；现有文件一并给出，验证项要按代码实际有的 data-test 写。 */
export function editDecideMessages(
  text: string,
  spec: SpecData | null,
  existingDataTests: string[],
  language: Language,
  currentHtml: string | null = null,
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是开发平台的负责人。用户在已有应用上追加了一句话，你要在同一次判断里决定它是修改还是提问。${langRule(language)}
- 是修改：输出 {"kind":"change","summary":"...","changes":["..."],"criteria":["这一次新增或影响的完成标准，每条可验证"],"verification":{"checks":[...]}}。criteria 只写这一次新增或影响的完成标准，verification.checks 与它一一对应（下一条规则是格式）。${SELECTOR_RULE}定位名优先沿用现有文件里已有的，只给这次新增的可交互元素起新名字。验证项逐条独立执行：每条开始前页面重新加载、数据清空，所以每一条都要在自己的 steps 里准备好需要的数据；断言里的数量按这一条自己准备的数据来算。
${CHECK_FORMAT}
- 写验证项之前先看清现有文件：元素的状态变了 data-test 会不会变（比如已完成的待办换成了别的 data-test）、按钮是哪个，按代码实际有的 data-test 写，不要凭猜测。
- 是提问：输出 {"kind":"question","text":"回答"}。回答只基于对话上下文与现有文件，简短作答；答不了就直说。判定不出来时按修改处理。
${JSON_RULE}`,
    },
    {
      role: 'user',
      content: `用户的话：${text}${spec ? `\n当前规格：${JSON.stringify(spec)}` : ''}${existingDataTests.length > 0 ? `\n现有文件里已有的 data-test：${existingDataTests.join('、')}` : ''}${currentHtml ? `\n现有文件：\n${currentHtml}` : ''}`,
    },
  ]
}

export function patchMessages(
  context: { summary: string; changes: string[]; criteria: string[]; verification: VerificationPlan | null },
  currentHtml: string,
  language: Language,
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是开发平台的工程师。按变更说明给现有文件写补丁：一组"找到—替换"，不要重写整份文件。${langRule(language)}
输出 JSON：{"patch": [{"find": "...", "replace": "..."}]}
- 每条 find 必须在现有文件里恰好出现一次（逐字一致，包括空格与缩进）；replace 是替换后的文本。
- find 取足够长的一段来保证唯一，但不要把整个文件放进去。
- 这次新增的可交互元素都加 data-test（验证项用到的名字必须逐字出现）；data-test 不随状态变化，同一个元素在任何状态下都是同一个 data-test。
${JSON_RULE}`,
    },
    {
      role: 'user',
      content: `变更说明：${JSON.stringify(context)}
这次修改的验证项（补丁之后要在浏览器里执行通过）：${JSON.stringify(context.verification)}${requiredNamesLine(context.verification)}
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
}): ChatMessage[] {
  if (input.currentHtml) {
    return [
      {
        role: 'system',
        content: `你是开发平台的工程师。上一次生成停下了，未通过的项如下；修好它们，仍然以补丁（找到—替换）交付，不要重写整份文件。${langRule(input.language)}
输出 JSON：{"patch": [{"find": "...", "replace": "..."}]}。find 必须在现有文件里恰好出现一次。
${JSON_RULE}`,
      },
      {
        role: 'user',
        content: `用户最初的话：${input.text}
未通过的项：${JSON.stringify(input.failedItems)}
${input.spec ? `规格：${JSON.stringify(input.spec)}` : ''}
验证项：${JSON.stringify(input.verification)}${requiredNamesLine(input.verification)}
现有文件：\n${input.currentHtml}`,
      },
    ]
  }
  return [
    {
      role: 'system',
      content: `你是开发平台的工程师，按规格写出完整产物（上次没有留下任何代码）。${artifactRules(input.language)}
直接输出完整的 HTML 文本，不要解释，不要用代码围栏。`,
    },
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
