// 前后端共享的数据结构：接口的请求与响应、落库的文档、事件流里传的东西。
// 只放类型，不放运行时代码；与外部接口的边界处用 zod 在服务端再校验一次（AGENTS.md §5）。

import type { PerspectiveRole, TeamRole } from '../team'

/** 每轮的组合：直接做 / 先计划 / 赛马 / 计划赛马（先计划 × 两路，ADR-0028）。 */
export type Mode = 'build' | 'plan' | 'race' | 'plan-race'
export type Language = 'zh' | 'en'
/** 来源：模型生成，或内置的演示数据。演示数据在界面上必须带"演示"标记（不变量 6）。 */
export type Source = 'model' | 'demo'

export type RunKind = 'first' | 'edit' | 'question' | 'continue'
export type DraftReason =
  | 'stopped'
  | 'timeout'
  | 'queueTimeout'
  | 'runLimit'
  | 'buildCheck'
  | 'verification'
  | 'raceStopped'
  | 'raceUnselected'
  | 'restarted'

export type CardStatus = 'running' | 'done' | 'failed' | 'stopped' | 'waiting' | 'queued' | 'rejected' | 'skipped'

export interface CardBase {
  id: string
  createdAt: string
  runId: string | null
  /** 赛马时属于哪一路；主过程里的卡片没有这一项。 */
  laneId?: string
}

export interface UserCard extends CardBase {
  kind: 'user'
  text: string
  mode: Mode
  state: 'queued' | 'accepted' | 'rejected' | 'removed'
  /** 被拒绝的原因代码：message-too-long、rate-limited、queue-full、storage-full、composer-locked。 */
  rejectCode?: string
}

export interface SpecCard extends CardBase {
  kind: 'spec'
  source: Source
  status: CardStatus
  title: string
  goal: string
  points: string[]
  criteria: string[]
  outOfScope: string[]
}

export interface ChangeSpecCard extends CardBase {
  kind: 'changeSpec'
  source: Source
  status: CardStatus
  summary: string
  changes: string[]
  /** 这一次修改新增或影响的完成标准。 */
  criteria: string[]
  /** 判定同时给出的补丁，随卡片持久化：等待批准期间或运行中途重启后，恢复的运行不必再问一次模型（界面不渲染）。 */
  patch?: { find: string; replace: string }[]
}

export interface QuestionCard extends CardBase {
  kind: 'question'
  source: Source
  status: 'waiting' | 'answered' | 'skipped'
  /** 平台合成的问题（比如计划赛马确认后的"怎么实施？"），模型不参与（ADR-0028）。 */
  purpose?: 'impl-choice'
  question: string
  options: { id: string; label: string }[]
  answerId: string | null
}

export interface PlanCard extends CardBase {
  kind: 'plan'
  source: Source
  status: 'waiting' | 'approved' | 'declined'
  summary: string
  steps: { title: string; detail: string }[]
  decisions: { title: string; reason: string }[]
  verification: { criterion: string; how: string }[]
  /** 用户对问题的回答（跳过时为 null）。 */
  answerText: string | null
}

export interface AnswerCard extends CardBase {
  kind: 'answer'
  source: Source
  status: CardStatus
  text: string
}

export interface ActivityCard extends CardBase {
  kind: 'activity'
  source: Source
  status: 'running' | 'done' | 'failed' | 'stopped'
  title: string
  detail: string
  /** 可折叠的细节。 */
  items: string[]
}

/** 检查卡片里的一项。四个固定 id 对应行为层验证的四项。 */
export interface CheckItem {
  id: string
  label: string
  passed: boolean
  detail: string
}

export interface BuildCheckCard extends CardBase {
  kind: 'buildCheck'
  source: Source
  status: 'running' | 'done' | 'failed'
  items: CheckItem[]
}

export interface VerificationCard extends CardBase {
  kind: 'verification'
  source: Source
  status: 'running' | 'done' | 'failed'
  items: CheckItem[]
  /** 每条完成标准对应的验证结果。 */
  criteria: { text: string; passed: boolean; error: string }[]
  /** 执行宿主（ADR-0032）：server=服务端无头沙箱，client/缺省=用户浏览器。 */
  host?: 'server' | 'client'
}

export interface VersionCard extends CardBase {
  kind: 'version'
  source: Source
  status: 'done'
  versionId: string
  versionNumber: number
  title: string
}

export interface ReportCard extends CardBase {
  kind: 'report'
  source: Source
  status: 'done'
  changed: string[]
  verified: string[]
  unverified: string[]
}

export interface DraftCard extends CardBase {
  kind: 'draft'
  source: Source
  status: 'open' | 'continuable' | 'viewOnly' | 'discarded' | 'continued'
  draftId: string
  reason: DraftReason
  stoppedAtStep: number
  failedItems: string[]
  title: string
}

export interface NoticeCard extends CardBase {
  kind: 'notice'
  source: Source
  status: 'done'
  text: string
  tone: 'info' | 'warning' | 'error'
}

/** 一位角色的一条意见。 */
export interface Perspective {
  role: PerspectiveRole
  /** 一句话的意见。 */
  point: string
  /** 这条意见背后的考虑。 */
  note: string
}

export type DispositionVerdict = 'adopted' | 'partial' | 'outOfScope' | 'rejected'

/** 主助手对一条意见的处置。 */
export interface Disposition {
  role: PerspectiveRole
  verdict: DispositionVerdict
  /** 为什么这样处置。 */
  reason: string
  /** 落在了规格的哪里，如"完成标准 2"；没有就是 null。 */
  into: string | null
}

/** 模型正在输出时的实时情况；调用结束就清空。演示模式没有模型，也就没有它。 */
export interface ThinkingState {
  phase: 'reasoning' | 'writing'
  /** 思考流最近的一小段原文，最多 120 个字符。 */
  tail: string
  /** 已经收到的正文字数。 */
  chars: number
}

/** 对话流里的第十四种卡片：一次发言一张——主助手的简报、一位角色的一条意见、主助手的汇总。 */
export interface AgentCard extends CardBase {
  kind: 'agent'
  source: Source
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'
  role: TeamRole
  part: 'brief' | 'perspective' | 'assembly'
  /** 简报、意见或汇总的那句话；失败时是给使用者看的原因与下一步。 */
  text: string
  /** 简报卡：被请到的角色，按名单顺序。 */
  invited?: PerspectiveRole[]
  /** 角色卡：考虑。 */
  note?: string
  /** 汇总卡：逐条处置。 */
  dispositions?: Disposition[]
  /** 平台队列里前面还有几个；不在队列里为 null。 */
  queuePosition: number | null
  /** 模型调用正在重试：与运行状态上的形状相同。不重试的调用没有这一项。 */
  retry?: { attempt: number; max: number; nextAt: string } | null
  /** 实时思路；没有、或调用已结束，就是 null。 */
  thought?: ThinkingState | null
}

export type Card =
  | UserCard
  | AgentCard
  | SpecCard
  | ChangeSpecCard
  | QuestionCard
  | PlanCard
  | AnswerCard
  | ActivityCard
  | BuildCheckCard
  | VerificationCard
  | VersionCard
  | ReportCard
  | DraftCard
  | NoticeCard

export interface Version {
  id: string
  number: number
  title: string
  createdAt: string
  source: Source
  /** 生成物的取法：`v:<versionId>`。 */
  artifactRef: string
  sizeBytes: number
  /** 恢复产生的版本：被恢复版本的业务号（version-restore PRD §2.1）。旧数据没有这个字段。 */
  restoredFrom?: number
  /** 产物形态（ADR-0031 收敛补记）：react = React 工程（导出 zip），html = 旧单文件产物（只读兼容，导出 HTML）。旧数据没有这个字段，视为 html。 */
  form?: 'react' | 'html'
}

export interface Draft {
  id: string
  reason: DraftReason
  stoppedAtStep: number
  failedItems: string[]
  createdAt: string
  source: Source
  kind: RunKind
  title: string
  /** 有生成物时可看预览：`d:<draftId>`。 */
  artifactRef: string | null
  /** 停在规格或之后的草稿可以继续；赛马未选中的只能看和丢弃。 */
  continuable: boolean
  status: 'open' | 'discarded' | 'continued'
  /** 继续时要带上的内容。 */
  spec: SpecData | null
  plan: PlanData | null
  verificationPlan: VerificationPlan | null
  /** 基于哪个版本改的（首次生成为 null）。 */
  baseVersionNumber: number | null
  messageText: string
}

export interface QueueItem {
  id: string
  text: string
  createdAt: string
  /** 排队消息携带的本轮组合；缺省沿用项目当前值（ADR-0028）。 */
  mode?: Mode
}

/** 一次运行的当前状态。进行中或等待用户（回答、批准）或等待浏览器（行为层验证）。 */
/** 规格的内容：规格卡片、草稿与"从草稿继续"都用它。 */
export interface SpecData {
  title: string
  goal: string
  points: string[]
  criteria: string[]
  outOfScope: string[]
}

/** 计划的内容。 */
export interface PlanData {
  summary: string
  steps: { title: string; detail: string }[]
  decisions: { title: string; reason: string }[]
  verification: { criterion: string; how: string }[]
}

/** 收尾汇报的三段。 */
export interface ReportData {
  changed: string[]
  verified: string[]
  unverified: string[]
}

export interface RunState {
  id: string
  kind: RunKind
  mode: Mode
  source: Source
  status: 'running' | 'waiting'
  /** 八步里的第几步。 */
  step: number
  /** 当前正在做的事，如"正在生成代码（第 4/8 步）"。 */
  activity: string
  waitingFor: 'question' | 'approval' | 'verification' | null
  startedAt: string
  /** 本次生成的时间上限（ISO）。 */
  deadline: string
  messageCardId: string
  fromDraftId: string | null
  /** 模型调用正在重试：第几次、最多几次、下次在什么时候。 */
  retry: { attempt: number; max: number; nextAt: string } | null
  /** 正在等模型（含平台队列）：从什么时候开始等、上限多少秒。 */
  modelWait: { startedAt: string; limitSeconds: number } | null
  /** 平台队列里前面还有几个；不在队列里为 null。 */
  queuePosition: number | null
  /** 行为层验证用的产物：`r:<runId>`；没有为 null。 */
  artifactRef: string | null
  /** 第 6 步交给浏览器执行的验证项。 */
  verificationPlan: VerificationPlan | null
  /** 这一次运行里第几次等待验证：自动恢复之后会重新验证，浏览器靠它区分做过的目标（ADR-0029）。 */
  verifyAttempt?: number
  /** 验证执行宿主（ADR-0032）：server 时浏览器端不再接手，由服务端无头沙箱执行。 */
  verifyHost?: 'server' | 'client'
}

export interface LaneState {
  id: string
  index: 0 | 1
  source: Source
  status: 'running' | 'waiting' | 'passed' | 'failed' | 'stopped'
  step: number
  activity: string
  retry: { attempt: number; max: number; nextAt: string } | null
  modelWait: { startedAt: string; limitSeconds: number } | null
  queuePosition: number | null
  /** 没通过的项数（检查 + 行为层验证 + 验收），与过程里的计数一致。 */
  failedCount: number
  /** 验收结果更好的一路。 */
  best: boolean
  title: string
  artifactRef: string | null
  verificationPlan: VerificationPlan | null
  /** 验证执行宿主（ADR-0032）：server 时浏览器端不再接手。 */
  verifyHost?: 'server' | 'client'
  /** 通过后先留着，人选定才进版本库；没通过则进草稿区。 */
  report: ReportData | null
  draftId: string | null
}

export interface RaceState {
  status: 'racing' | 'choosing' | 'nonePassed'
  /** 赛的是什么：两份实现（现行赛马，缺省）或两份计划（计划赛马，ADR-0028）。 */
  stage?: 'build' | 'plans'
  /** 编辑赛马（ADR-0028）：两路赛的是同一句修改的两个补丁实现，规格是变更规格卡。 */
  edit?: boolean
  startedAt: string
  messageCardId: string
  specCardId: string
  /** 计划赛马选中后，实施赛马的两路共用这份计划，不再各自重新规划。 */
  sharedPlanCardId?: string | null
  lanes: LaneState[]
  selectedLaneId: string | null
}

export interface Project {
  id: string
  /** 第一句话的前 20 个字，不可改名（BR-18）。 */
  name: string
  mode: Mode
  preset: boolean
  /** 归档的项目不进"最近的项目"，进"已归档"分组（ADR-0026）。旧数据没有这个字段，按未归档处理。 */
  archived?: boolean
  /** 叙述用的语言，跟第一句话走（BR-16）。 */
  language: Language
  createdAt: string
  updatedAt: string
  currentVersionId: string | null
  versions: Version[]
  drafts: Draft[]
  queue: QueueItem[]
  run: RunState | null
  race: RaceState | null
  cards: Card[]
}

/** 项目列表用的一行。 */
export interface ProjectSummary {
  id: string
  name: string
  mode: Mode
  preset: boolean
  archived: boolean
  createdAt: string
  updatedAt: string
  currentVersionNumber: number | null
  versionCount: number
  demo: boolean
}

/** 首页上模型的可用状态。浏览器只知道这三态与原因，不知道 Key。 */
export interface ModelStatus {
  status: 'ready' | 'checking' | 'demo'
  reason: 'no-key' | 'key-invalid' | 'quota' | 'upstream' | null
  checkedAt: string | null
}

/** 行为层验证的一个动作或期望。由负责人在规格里写好，在浏览器的沙箱里执行。 */
export type VerifyStep =
  | { type: 'type'; selector: string; value: string }
  | { type: 'click'; selector: string }
  | { type: 'press'; selector: string; key: string }
  | { type: 'expect'; selector: string; text?: string; count?: number; minCount?: number }
  | { type: 'wait'; ms: number }

/** 一条完成标准对应的验证。interaction：操作之后当场检查；persistence：操作后刷新再检查。 */
export interface CriterionCheck {
  criterion: string
  kind: 'interaction' | 'persistence'
  steps: VerifyStep[]
  /** persistence 专用：刷新之后执行的期望。 */
  after?: VerifyStep[]
}

export interface VerificationPlan {
  checks: CriterionCheck[]
}

/** 浏览器执行完行为层验证后交回来的结果。 */
export interface VerificationResult {
  criterion: string
  kind: 'interaction' | 'persistence'
  passed: boolean
  error: string
}

export interface VerificationReport {
  runId: string
  rendered: boolean
  errors: string[]
  results: VerificationResult[]
  /** 浏览器端中止了（沙箱不可用、动作超时）：没执行到的验证项逐条写明原因；服务端照此进草稿，不自动恢复（ADR-0029）。 */
  aborted?: boolean
  /** 执行宿主（ADR-0032）：server=服务端无头沙箱，client/缺省=用户浏览器降级通道。 */
  host?: 'server' | 'client'
}

/** 事件流推给浏览器的一次变化：项目本身（不含卡片）或若干张卡片的新版本。 */
export type ProjectEvent =
  | { type: 'project'; project: Project }
  | { type: 'cards'; cards: Card[] }
  | { type: 'ping' }

/** 接口出错时的统一形状。文案由浏览器按代码与参数查表（中英两份），服务端只给代码。 */
export interface ApiErrorBody {
  error: { code: string; params: Record<string, string | number> }
}
