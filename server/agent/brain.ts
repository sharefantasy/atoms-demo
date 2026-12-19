// 大脑接口：流水线向"大脑"要每一步的内容，不关心它来自模型还是内置演示数据（ADR-0008、ADR-0013）。
// 模型实现是 brain-model.ts，演示实现是 brain-demo.ts；流水线只认这里定义的形状。

import type { PerspectiveRole } from '../../shared/team'
import type { Disposition, Language, Mode, Perspective, ReportData, Source, SpecData, PlanData, VerificationPlan } from '../../shared/types/platform'
import type { CallHooks } from './model/gateway'
import type { PatchEntry } from './patch'

/** 一次生成里模型调用的额度：大脑在每次调用前 take()，超出就抛 BudgetError。 */
export interface CallBudget {
  used: number
  limit: number
}

/** 大脑每次调用都会用到的公共输入。 */
export interface BrainIo {
  language: Language
  signal: AbortSignal
  hooks: CallHooks
  budget: CallBudget
}

/** 主助手写简报：请谁、为什么（ADR-0023）。名单只是它出的内容，人数上限与去重由这里把关。 */
export interface BriefInput extends BrainIo {
  text: string
}

export interface BriefOut {
  brief: string
  /** 去重之后、按固定顺序；最多四位。 */
  roles: PerspectiveRole[]
}

/** 一位角色看需求与简报，只提一条意见。 */
export interface PerspectiveInput extends BrainIo {
  text: string
  brief: string
  role: PerspectiveRole
}

export interface PerspectiveOut {
  point: string
  note: string
}

export interface SpecInput extends BrainIo {
  text: string
  mode: Mode
  /** 这一次研讨已有的内容；没有研讨、或什么都没拿到时没有这两项。 */
  brief?: string
  perspectives?: Perspective[]
}

export interface SpecOut {
  spec: SpecData
  verification: VerificationPlan
  /** Plan 模式下的单选题。 */
  question?: { question: string; options: { id: string; label: string }[] }
  /** 主助手对每条意见的处置；没有汇总时没有这一项。 */
  assembly?: { summary: string; dispositions: Disposition[] }
  /** 演示大脑没命中这句话、按兜底场景走时，给出兜底场景的标题；流水线据此出说明卡片。 */
  fallbackNotice?: string
}

export interface PlanInput extends BrainIo {
  /** 触发这次运行的那句话（演示大脑用它匹配场景）。 */
  text: string
  spec: SpecData
  /** 用户对问题的回答；跳过为 null。 */
  answer: string | null
  /** 赛马的第二路（演示大脑用它取第二种实现）。 */
  raceLane?: 0 | 1
}

export interface PlanOut {
  plan: PlanData
}

export interface CodeInput extends BrainIo {
  /** 触发这次运行的那句话（演示大脑用它匹配场景）。 */
  text: string
  spec: SpecData
  verification: VerificationPlan
  plan: PlanData | null
  raceLane?: 0 | 1
}

/** 活动卡片"构建"一步的文案；演示大脑带上场景记录的文案，模型实现由流水线用通用标签。 */
export interface BuildStepText {
  title: string
  detail: string
  items: string[]
}

export interface CodeOut {
  html: string
  /** 回复里找不到完整的 HTML 文档（被长度截断或没有闭合）。 */
  truncated: boolean
  /** 演示大脑提供；模型实现省略。 */
  buildSteps?: BuildStepText[]
  /** 演示大脑提供场景记录里的收尾汇报；模型实现省略，由流水线组装。 */
  report?: ReportData
}

export interface EditInput extends BrainIo {
  text: string
  currentHtml: string | null
  spec: SpecData | null
  /** 编辑赛马里的一路（ADR-0028）：两路各判一次、各出各的补丁，演示数据按它区分变体。 */
  raceLane?: 0 | 1
}

export type EditOut =
  | {
      kind: 'change'
      summary: string
      changes: string[]
      criteria: string[]
      verification: VerificationPlan
      patch: PatchEntry[]
      /** 演示大脑会带上场景记录里的收尾汇报；模型实现不带，由流水线组装。 */
      report?: ReportData
    }
  | { kind: 'question'; text: string; report?: undefined }

export interface RepairInput extends BrainIo {
  text: string
  spec: SpecData | null
  plan: PlanData | null
  /** 这一次运行的验证项：修复要知道代码必须实现哪些定位名。 */
  verification: VerificationPlan | null
  currentHtml: string | null
  /** 从草稿继续时带的未通过项。 */
  failedItems: string[]
  /** 上一轮的输出不可用后，流水线把原因附回去再提醒一次（ADR-0029 补记）；首次为空。 */
  reminder?: string
  /** 恢复轮路由请到的角色与它的意见（ADR-0029 补记二）；没有请角色时没有这一项。 */
  teamVoice?: { role: PerspectiveRole; point: string; note: string }
}

/** 恢复轮路由（ADR-0029 补记二）：主助手判断这一轮由哪位角色接手；none 是不请人、工程师直接修。 */
export interface RouteInput extends BrainIo {
  failedItems: string[]
  /** 这是第几轮恢复（从 1 起），只进提示词的上下文。 */
  nth: number
}

export interface RouteOut {
  role: PerspectiveRole | 'none'
  why: string
}

export type RepairOut =
  | ({ html: string; truncated: boolean } & Pick<CodeOut, 'buildSteps' | 'report'>)
  | {
      patch: PatchEntry[]
      /** 判断：是代码没做到，还是验证项写错了（ADR-0029）。一句话，写进卡片。 */
      diagnosis?: string
      /** 判为验证项写错时给出的修订。外部输入：流水线先核对（只许改步骤），不合规不采用。 */
      verification?: VerificationPlan
    }

export interface Brain {
  /** 内容来源：卡片与版本的"演示"标记跟着它走（不变量 6）。 */
  source: Source
  brief(input: BriefInput): Promise<BriefOut>
  perspective(input: PerspectiveInput): Promise<PerspectiveOut>
  spec(input: SpecInput): Promise<SpecOut>
  plan(input: PlanInput): Promise<PlanOut>
  code(input: CodeInput): Promise<CodeOut>
  edit(input: EditInput): Promise<EditOut>
  repair(input: RepairInput): Promise<RepairOut>
  /** 恢复轮的路由（ADR-0029 补记二）；演示模式不自动恢复，演示实现里这一步不会走到。 */
  route(input: RouteInput): Promise<RouteOut>
}

/** 本次生成的调用次数超限：流水线按 runLimit 存草稿。 */
export class BudgetError extends Error {
  constructor(message = '模型调用次数超出本次生成的上限') {
    super(message)
    this.name = 'BudgetError'
  }
}

/** 演示大脑拿不到对应的内容：如实说明，不构建、不进草稿。 */
export class DemoLimitationError extends Error {
  constructor(message = '演示模式下没有对应的内置数据') {
    super(message)
    this.name = 'DemoLimitationError'
  }
}

/** 模型返回的内容无法解析（重试一次后仍不合法）：产物不合格，不切演示模式。 */
export class ContentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContentError'
  }
}

/** 运行超出时间上限：流水线按 timeout 存草稿。 */
export class DeadlineError extends Error {
  constructor(message = '超出本次生成的时间上限') {
    super(message)
    this.name = 'DeadlineError'
  }
}

/** 流水线入参的状态不对（并发调用、卡片不属于当前运行等）。 */
export class PipelineConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PipelineConflictError'
  }
}

export function takeBudget(budget: CallBudget): void {
  if (budget.used >= budget.limit) throw new BudgetError()
  budget.used += 1
}
