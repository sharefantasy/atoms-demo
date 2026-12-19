// 中英两份的步骤标签、说明与状态文案（BR-16：叙述语言跟项目走）。
// 服务端卡片上的文字从这里取，不散落在各文件里硬编码。

import type { Language } from '../../shared/types/platform'

/** 构建层检查八项的文案。 */
export interface BuildCheckTexts {
  size: string
  complete: string
  html: string
  scripts: string
  selfContained: string
  storage: string
  selectors: string
  patch: string
  sizeOver: string
  detailOk: string
  detailCompleteOk: string
  detailTruncated: string
  detailHtml: string
  detailExternal: string
  detailStorage: string
  detailBridge: string
  detailAwait: string
  detailSelectorsOk: (n: number) => string
  detailSelectorsNone: string
  detailSelectorsMissing: string
  detailPatchOk: string
  patchNotApplicable: string
}

/** 行为层验证四项的文案。 */
export interface VerifyTexts {
  rendered: string
  noErrors: string
  interaction: string
  persistence: string
  detailNone: string
  detailOk: string
}

/** 全部文案；三个取用函数返回同一份，按需取字段。 */
export interface PipelineTexts extends BuildCheckTexts, Omit<VerifyTexts, 'detailOk'> {
  steps: string[]
  stepActivity: (step: number, extra?: string) => string
  planTitle: string
  initWorkspace: string
  initWorkspaceDetail: string
  genCode: string
  editCode: string
  autoRepair: string
  autoRepairDetail: string
  /** 行为层验证不通过后的自动恢复（ADR-0029）：卡片上的说明。 */
  autoRecoverDetail: string
  /** 第 n 次构建层检查不通过后的自动修复（第一次仍叫"自动修复"，之后带次数）。 */
  autoRepairRound: (n: number) => string
  /** 行为层验证不通过后的自动恢复的卡片标题：第一次不带轮数（与构建层的自动修复分开数，ADR-0029 补记）。 */
  autoRecover: string
  /** 第 n 轮自动恢复（第二轮起带轮数）。 */
  autoRecoverRound: (n: number) => string
  /** 恢复调用的判断写进卡片的一行。 */
  diagnosisItem: (text: string) => string
  /** 恢复轮路由的结论写进卡片的一行：请了谁（ADR-0029 补记二）。 */
  routeItem: (who: string, why: string) => string
  /** 恢复轮路由的结论写进卡片的一行：不请角色（ADR-0029 补记二）。 */
  routeNoneItem: (why: string) => string
  /** 同一轮里修复的输出不可用、把原因附回去再提醒一次时，卡片上的一行（ADR-0029 补记）。 */
  repairUnusable: (reason: string) => string
  verificationRevised: string
  verificationRevisionRejected: string
  genCodeItem: (bytes: number) => string
  /** react 多文件产物的生成卡片一行（ADR-0031）。 */
  genCodeReactItem: (files: number, bytes: number) => string
  patchItem: (n: number) => string
  acceptanceTitle: string
  acceptanceDetail: (total: number, passed: number) => string
  acceptanceItem: (criterion: string) => string
  demoSwitch: string
  demoNoExample: (title: string) => string
  demoNoPatch: (edits: string) => string
  demoEndNoContent: string
  answerNote: string
  reportFixedNarrow: string
  reportSuggestNext: string
  runLimitItem: (n: number) => string
  draftTrimmed: string
  laneTitle: (index: 0 | 1) => string
  implChoiceQuestion: string
  implChoiceSingle: string
  implChoiceDouble: string
  sharedPlanNote: string
  verifyWaitActivity: string
  /** 第 2 步研讨期间运行状态上的活动名，拼成"团队正在商量规格（第 2/8 步）"。 */
  deliberating: string
  /** 研讨之后、规格那一次调用期间的活动名，拼成"正在写规格（第 2/8 步）"。 */
  writingSpec: string
  /** 研讨的卡片失败时写在那张卡片上的话：原因加下一步，不含内部信息（ADR-0023）。 */
  agentFailedContent: string
  agentFailedBudget: string
  agentFailedChannel: string
  agentFailedGeneric: string
  buildCheckTitle: string
  verificationTitle: string
  versionTitle: (n: number) => string
}

const zh: PipelineTexts = {
  size: '不超过大小上限',
  complete: '输出完整',
  html: 'HTML 结构完整',
  scripts: '脚本可编译',
  selfContained: '不引用外部资源',
  storage: '数据存取可用',
  selectors: '验证项的定位名都在代码里',
  patch: '补丁精确应用',
  sizeOver: '生成物超出大小上限',
  detailOk: '通过',
  detailCompleteOk: 'HTML 文档完整闭合，没有被截断',
  detailTruncated: '输出被截断，没有完整的 HTML 文档',
  detailHtml: '缺少 <html>、<body> 或 </html> 结构',
  detailExternal: '引用了外部资源',
  detailStorage: '持久化用 localStorage（平台在沙箱里垫实现，刷新后还在）；sessionStorage 与 indexedDB 没有垫、访问会报错，请改用 localStorage',
  detailBridge: '存储桥只有三个方法：await window.atoms.get(key) 读、await window.atoms.set(key, value) 写、await window.atoms.remove(key) 删；下面这些调用不存在，数据存不进去',
  detailAwait: '存储桥的读写返回 Promise：要 await window.atoms.get(key) 之后再解析，await window.atoms.set(key, value) 之后再继续；有调用没有等它完成，读到的不是数据',
  detailSelectorsOk: (n) => `${n} 个 data-test 都在代码里`,
  detailSelectorsNone: '验证项没有用 data-test 定位',
  detailSelectorsMissing: '验证项要用、代码里找不到的 data-test',
  detailPatchOk: '全部补丁恰好命中一次',
  patchNotApplicable: '首次生成，不需要',

  rendered: '能渲染',
  noErrors: '无脚本报错',
  interaction: '关键交互可用',
  persistence: '数据写入后刷新仍在',
  detailNone: '这一次没有这类验证项',

  steps: ['意图', '规格', '计划', '构建', '构建层检查', '行为层验证', '验收', '交付'],
  stepActivity: (step, extra) => `${extra ?? zh.steps[step - 1] ?? ''}（第 ${step}/8 步）`,
  planTitle: '制定计划',
  initWorkspace: '初始化工作区',
  initWorkspaceDetail: '准备生成物的存放位置',
  genCode: '生成代码',
  editCode: '修改代码',
  autoRepair: '自动修复',
  autoRepairDetail: '构建层检查没有通过，先判断是代码没做到还是验证项写错了，再修一次',
  autoRecoverDetail: '行为层验证没有通过，先判断是代码没做到还是验证项写错了，再修一次',
  autoRepairRound: (n) => `自动修复（第 ${n} 次）`,
  autoRecover: '自动恢复',
  autoRecoverRound: (n) => `自动恢复（第 ${n} 轮）`,
  diagnosisItem: (text) => `判断：${text}`,
  routeItem: (who, why) => `本轮由${who}接手${why ? `：${why}` : ''}`,
  routeNoneItem: (why) => `本轮不请角色${why ? `：${why}` : ''}`,
  repairUnusable: (reason) => `这一轮的输出不可用：${reason}。已把原因附回去再提醒一次。`,
  verificationRevised: '验证项已修订：只改了步骤与定位方式，完成标准没有变。',
  verificationRevisionRejected: '模型提出修订验证项，但改动了条数、顺序或对应的完成标准；没有采用，仍用原来的验证项。',
  genCodeItem: (bytes) => `index.html · ${bytes} 字节`,
  genCodeReactItem: (files, bytes) => `React 工程 · ${files} 个文件 · ${bytes} 字节`,
  patchItem: (n) => `替换了 ${n} 处`,
  acceptanceTitle: '对照完成标准',
  acceptanceDetail: (total, passed) => `共 ${total} 条完成标准，通过 ${passed} 条`,
  acceptanceItem: (criterion) => criterion,
  demoSwitch: '模型暂时不可用，已切换到演示模式。接下来的内容来自内置的演示数据。',
  demoNoExample: (title) => `演示模式下没有与这句话对应的内置示例，下面按内置示例《${title}》走一遍完整流程。`,
  demoNoPatch: (edits) => `演示模式下只有这几条内置修改：${edits}。这一条需要模型可用之后才能做。`,
  demoEndNoContent: '演示模式下拿不到这一条的内容，这次运行结束，没有构建。',
  answerNote: '这是一条回答。没有构建，也没有产生版本。',
  reportFixedNarrow: '没有在手机等窄屏上查看过效果。',
  reportSuggestNext: '建议下一步：在工作区里用一句话继续修改或补充。',
  runLimitItem: (n) => `超出本次生成的调用上限（${n} 次）`,
  draftTrimmed: '系统已清理：草稿数量达到上限',
  laneTitle: (index) => (index === 0 ? '第一路' : '第二路'),
  implChoiceQuestion: '选中的这份计划怎么实施？',
  implChoiceSingle: '单路直接实施',
  implChoiceDouble: '两路赛马再比一次',
  sharedPlanNote: '两路共用选中的计划，各自实现',
  verifyWaitActivity: '等待浏览器完成行为层验证',
  deliberating: '团队正在商量规格',
  writingSpec: '正在写规格',
  agentFailedContent: '这一位的回复不合要求，没有采用。规格会照常写出；想重来一次，可以再发一遍。',
  agentFailedBudget: '这次生成的调用次数到了上限，这一位没有说上话。规格会照常写出；要商量得更充分，可以调高调用次数的上限。',
  agentFailedChannel: '模型通道这次没有回应，这一位没有说上话。规格会照常写出；稍后可以再试一次。',
  agentFailedGeneric: '这一步没有完成。规格会照常写出。',
  buildCheckTitle: '构建层检查',
  verificationTitle: '行为层验证',
  versionTitle: (n) => `Version ${n}`,
}

const en: PipelineTexts = {
  size: 'Within size limit',
  complete: 'Output complete',
  html: 'HTML structure parses',
  scripts: 'Scripts compile',
  selfContained: 'No external references',
  storage: 'Data storage works',
  selectors: 'Verification selectors exist in the code',
  patch: 'Patches applied exactly once',
  sizeOver: 'Artifact exceeds the size limit',
  detailOk: 'Passed',
  detailCompleteOk: 'The HTML document is complete, not truncated',
  detailTruncated: 'Output truncated, no complete HTML document',
  detailHtml: 'Missing <html>, <body> or </html> structure',
  detailExternal: 'References an external resource',
  detailStorage: 'Persist with localStorage (the platform shims it inside the sandbox; data survives refresh); sessionStorage and indexedDB are not shimmed and throw — use localStorage instead',
  detailBridge: 'The storage bridge has only three methods, await window.atoms.get(key) to read, await window.atoms.set(key, value) to write and await window.atoms.remove(key) to delete; these calls do not exist, so nothing is saved',
  detailAwait: 'Reads and writes through the storage bridge return a Promise: await window.atoms.get(key) before parsing and await window.atoms.set(key, value) before moving on; some calls do not wait, so they never see the data',
  detailSelectorsOk: (n) => `All ${n} data-test names used by the checks are in the code`,
  detailSelectorsNone: 'The checks do not locate elements by data-test',
  detailSelectorsMissing: 'data-test names the checks need but the code does not have',
  detailPatchOk: 'Every patch matched exactly once',
  patchNotApplicable: 'First generation; not applicable',

  rendered: 'Renders',
  noErrors: 'No script errors',
  interaction: 'Key interactions work',
  persistence: 'Data survives a refresh',
  detailNone: 'No checks of this kind in this run',

  steps: ['Intent', 'Spec', 'Plan', 'Build', 'Build check', 'Verification', 'Acceptance', 'Delivery'],
  stepActivity: (step, extra) => `${extra ?? en.steps[step - 1] ?? ''} (step ${step}/8)`,
  planTitle: 'Drafting plan',
  initWorkspace: 'Initialising workspace',
  initWorkspaceDetail: 'Preparing the artifact storage',
  genCode: 'Generating code',
  editCode: 'Applying changes',
  autoRepair: 'Auto-repair',
  autoRepairDetail: 'The build check did not pass; diagnosing whether the code or the verification steps are wrong, then fixing once',
  autoRecoverDetail: 'Behaviour checks did not pass; diagnosing whether the code or the verification steps are wrong, then fixing once',
  autoRepairRound: (n) => `Auto-repair (round ${n})`,
  autoRecover: 'Auto-recovery',
  autoRecoverRound: (n) => `Auto-recovery (round ${n})`,
  diagnosisItem: (text) => `Diagnosis: ${text}`,
  routeItem: (who, why) => `This round is led by ${who}${why ? `: ${why}` : ''}`,
  routeNoneItem: (why) => `No role this round${why ? `: ${why}` : ''}`,
  repairUnusable: (reason) => `This attempt's output was unusable: ${reason}. The reason was sent back for one more try.`,
  verificationRevised: 'Verification steps revised: only the steps and selectors changed; the completion criteria are unchanged.',
  verificationRevisionRejected: 'The model proposed a verification revision that changed the number, order or wording of the completion criteria; it was not applied and the original steps stay.',
  genCodeItem: (bytes) => `index.html · ${bytes} bytes`,
  genCodeReactItem: (files, bytes) => `React project · ${files} files · ${bytes} bytes`,
  patchItem: (n) => `Applied ${n} replacement${n === 1 ? '' : 's'}`,
  acceptanceTitle: 'Checking acceptance criteria',
  acceptanceDetail: (total, passed) => `${total} criteria in total, ${passed} passed`,
  acceptanceItem: (criterion) => criterion,
  demoSwitch: 'The model is temporarily unavailable; switched to demo mode. The following content comes from built-in demo data.',
  demoNoExample: (title) => `No built-in example matches this sentence in demo mode. Continuing with the built-in example "${title}".`,
  demoNoPatch: (edits) => `In demo mode only these built-in edits are available: ${edits}. This one needs the model.`,
  demoEndNoContent: 'Demo mode has no content for this request. The run ended without building.',
  answerNote: 'This was an answer. Nothing was built and no version was created.',
  reportFixedNarrow: 'The result has not been checked on narrow or mobile screens.',
  reportSuggestNext: 'Suggested next step: send one more sentence to refine or extend it.',
  runLimitItem: (n) => `Exceeded the model call limit for this generation (${n} calls)`,
  draftTrimmed: 'Cleaned up automatically: the draft limit was reached',
  laneTitle: (index) => (index === 0 ? 'Lane 1' : 'Lane 2'),
  implChoiceQuestion: 'How should the chosen plan be built?',
  implChoiceSingle: 'A single build',
  implChoiceDouble: 'Race two builds',
  sharedPlanNote: 'Both lanes build the chosen plan',
  verifyWaitActivity: 'Waiting for the browser to finish verification',
  deliberating: 'The team is discussing the spec',
  writingSpec: 'Writing the spec',
  agentFailedContent: 'The reply did not meet the format, so it was not used. The spec is still written; to try again, send the message once more.',
  agentFailedBudget: 'This generation reached its call limit, so this one did not get to speak. The spec is still written; raise the call limit for a fuller discussion.',
  agentFailedChannel: 'The model channel did not answer this time, so this one did not get to speak. The spec is still written; you can try again later.',
  agentFailedGeneric: 'This step did not complete. The spec is still written.',
  buildCheckTitle: 'Build check',
  verificationTitle: 'Behaviour verification',
  versionTitle: (n) => `Version ${n}`,
}

export function labels(lang: Language): PipelineTexts {
  return lang === 'en' ? en : zh
}

export function buildCheckLabels(lang: Language): BuildCheckTexts {
  return labels(lang)
}

export function verifyLabels(lang: Language): VerifyTexts {
  return labels(lang)
}
