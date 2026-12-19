// 模型大脑：把 gateway 的一次次调用映射到规格、计划、代码、修改判定与补丁、修复。
// JSON 输出剥围栏后用 zod 校验；不合法且有额度时把错误信息附回去重试一次。

import { z } from 'zod'
import { parseModelFiles, serializeReactArtifact } from './artifact-files'
import { PERSPECTIVE_ROLES, type PerspectiveRole } from '../../shared/team'
import type { Disposition, Perspective, VerificationPlan } from '../../shared/types/platform'
import type { Config } from '../config'
import type { BriefInput, BriefOut, Brain, BrainIo, CodeOut, EditInput, EditOut, PerspectiveInput, PerspectiveOut, PlanInput, PlanOut, RepairInput, RepairOut, RouteInput, RouteOut, SpecInput, SpecOut } from './brain'
import { ContentError, takeBudget } from './brain'
import type { ChatMessage, ModelGateway } from './model/gateway'
import { briefMessages, codeMessages, editDecideMessages, existingDataTests, patchMessages, perspectiveMessages, planMessages, repairMessages, routeMessages, specMessages } from './prompts'
import { plausibleSelector } from './selectors'

// 选择器的形状在输出边界上就查（实测：修改判定的验证项里出现方括号嵌套的选择器，补丁之后到浏览器里才报"选择器无效"，这一轮只能进草稿）
const selectorSchema = z.string().refine(plausibleSelector, {
  message: '选择器无效：只写 CSS 选择器，方括号、圆括号、引号要成对且方括号不嵌套（定位用 [data-test=名]）；要操作某一条，就在这一条自己的 steps 里只准备那一项',
})

const verifyStepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('type'), selector: selectorSchema, value: z.string() }),
  z.object({ type: z.literal('click'), selector: selectorSchema }),
  z.object({ type: z.literal('press'), selector: selectorSchema, key: z.string() }),
  z.object({
    type: z.literal('expect'),
    selector: selectorSchema,
    text: z.string().optional(),
    count: z.number().optional(),
    minCount: z.number().optional(),
  }),
  z.object({ type: z.literal('wait'), ms: z.number() }),
])

const criterionCheckSchema = z.object({
  criterion: z.string(),
  kind: z.enum(['interaction', 'persistence']),
  steps: z.array(verifyStepSchema),
  after: z.array(verifyStepSchema).optional(),
})

/** 验证项的形状。导出给验证项修订的核对用（ADR-0029）：修订后的验证项要过同一道形状检查。 */
export const verificationSchema = z.object({ checks: z.array(criterionCheckSchema) })

const specDataSchema = z.object({
  title: z.string().min(1),
  goal: z.string(),
  points: z.array(z.string()),
  criteria: z.array(z.string()),
  outOfScope: z.array(z.string()),
})

/**
 * 把校验错误摊平成"位置：原因"（一行一条）。联合类型（修改或提问）只报错得最少的那一支：另一支的报错与这次输出无关，全是干扰。
 * 不用 zod 自带的可读化输出：它对联合类型只剩一句 Invalid input（实测 4.6.7）。
 */
function describeIssues(issues: z.ZodIssue[], prefix = ''): string[] {
  const lines: string[] = []
  for (const issue of issues) {
    const path = prefix + issue.path.map((p) => (typeof p === 'number' ? `[${String(p)}]` : `.${String(p)}`)).join('')
    if (issue.code === 'invalid_union') {
      const branches = issue.errors.map((branch) => {
        // 类型写的是错误对象，实测拿到的是错误清单；两种都认
        const raw = branch as unknown
        const list = Array.isArray(raw) ? (raw as z.ZodIssue[]) : (raw as { issues: z.ZodIssue[] }).issues
        return describeIssues(list, path)
      })
      lines.push(...(branches.sort((a, b) => a.length - b.length)[0] ?? []))
      continue
    }
    const where = path.replace(/^\./, '')
    lines.push(`${where === '' ? '（整体）' : where}：${issue.message}`)
  }
  return [...new Set(lines)]
}

/** 完成标准与验证项一一对应：条数不同就按结构不合法处理。验收只按验证项逐条对照，条数少了，多出来的完成标准会没有任何验证就通过。 */
function checkCriteriaMatch(value: { criteria: string[]; verification: { checks: unknown[] } }, ctx: z.RefinementCtx): void {
  const { criteria, verification } = value
  if (verification.checks.length === criteria.length) return
  ctx.addIssue({
    code: 'custom',
    path: ['verification', 'checks'],
    message: `必须与 criteria 一一对应（条数相同）：criteria 有 ${criteria.length} 条，checks 有 ${verification.checks.length} 条`,
  })
}

/** 简报与意见：严格校验、不重试（ADR-0023）——它们是加分项，失败就认，规格照常产出。 */
const briefOutSchema = z.object({
  brief: z.string().min(1),
  roles: z.array(z.enum(PERSPECTIVE_ROLES)),
})

const perspectiveOutSchema = z.object({
  point: z.string().min(1),
  note: z.string(),
})

const assemblyOutSchema = z.object({
  summary: z.string(),
  dispositions: z.array(
    z.object({
      role: z.enum(PERSPECTIVE_ROLES),
      verdict: z.enum(['adopted', 'partial', 'outOfScope', 'rejected']),
      reason: z.string(),
      into: z.string().optional(),
    }),
  ),
})

// 汇总段"可选、出错即置空"：它的任何错误都不占用规格那一次重试
const specOutSchema = z
  .object({
    assembly: assemblyOutSchema.optional().catch(undefined),
    spec: specDataSchema,
    verification: verificationSchema,
  })
  .superRefine((out, ctx) => checkCriteriaMatch({ criteria: out.spec.criteria, verification: out.verification }, ctx))

const specWithQuestionSchema = specOutSchema.extend({
  question: z.object({
    question: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string() })).min(2),
  }),
})

// 长度都是确定的规则：超出的截断，不因此判为不合法
const LIMITS = { brief: 240, point: 80, note: 160, summary: 160, reason: 120, into: 40, why: 200 } as const

function clip(text: string, max: number): string {
  const chars = [...text.trim()]
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('')
}

/** 名单去重，按固定的顺序；四个角色本身只有四位，所以不会超过上限。 */
function normalizeRoles(roles: PerspectiveRole[]): PerspectiveRole[] {
  return PERSPECTIVE_ROLES.filter((role) => roles.includes(role))
}

/** 只留"确实提了意见的角色"的处置，同一角色只留第一条；对不上的处置丢弃。 */
function normalizeAssembly(assembly: z.infer<typeof assemblyOutSchema> | undefined, perspectives: Perspective[]): SpecOut['assembly'] {
  if (!assembly) return undefined
  const spoken = new Set(perspectives.map((p) => p.role))
  const kept: Disposition[] = []
  for (const d of assembly.dispositions) {
    if (!spoken.has(d.role) || kept.some((k) => k.role === d.role)) continue
    kept.push({ role: d.role, verdict: d.verdict, reason: clip(d.reason, LIMITS.reason), into: d.into ? clip(d.into, LIMITS.into) : null })
  }
  return { summary: clip(assembly.summary, LIMITS.summary), dispositions: kept }
}

const planDataSchema = z.object({
  summary: z.string(),
  steps: z.array(z.object({ title: z.string(), detail: z.string() })),
  decisions: z.array(z.object({ title: z.string(), reason: z.string() })),
  verification: z.array(z.object({ criterion: z.string(), how: z.string() })),
})

const changeOutSchema = z
  .object({
    kind: z.literal('change'),
    summary: z.string(),
    changes: z.array(z.string()),
    criteria: z.array(z.string()),
    verification: verificationSchema,
  })
  .superRefine(checkCriteriaMatch)

const editOutSchema = z.union([
  changeOutSchema,
  z.object({ kind: z.literal('question'), text: z.string() }),
])

const patchOutSchema = z.object({
  patch: z.array(z.object({ find: z.string(), replace: z.string(), path: z.string().optional(), create: z.boolean().optional() })).min(1),
})

// 恢复调用的输出（ADR-0029）：补丁之外多一个判断与可选的验证项修订。修订是外部输入，形状在这里不拦——
// 拦了会把一次合格的补丁一起丢掉；它由流水线核对（只许改步骤），不合规就不采用。
// patch 允许为空数组：判断是"验证项写错、代码不用改"时，模型就回空补丁加修订后的验证项
// （2026-12-18 实测：min(1) 把这个合法回答判死，落到文件清单解析，第二轮模型改回 {"files":[]}，草稿误写"files 数组是空的"）。
const repairOutSchema = z.object({
  patch: z.array(z.object({ find: z.string(), replace: z.string(), path: z.string().optional(), create: z.boolean().optional() })),
  diagnosis: z.unknown().optional(),
  verification: z.unknown().optional(),
})

function extractJson(content: string): unknown {
  let s = content.trim()
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenced?.[1] !== undefined) s = fenced[1].trim()
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first < 0 || last <= first) throw new ContentError('回复里没有找到 JSON 对象')
  try {
    return JSON.parse(s.slice(first, last + 1)) as unknown
  } catch (e) {
    throw new ContentError(`JSON 无法解析：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 从回复里取出 HTML 文档的旧提取已随产物形态收敛删除（ADR-0031 补记）：整份 HTML 回复按格式不合法处理。 */

export function createModelBrain(gateway: ModelGateway, _config: Config): Brain {
  async function callRaw(messages: ChatMessage[], io: BrainIo, json = false): Promise<{ content: string; finishReason: 'stop' | 'length' | null }> {
    const completion = await gateway.complete(messages, { signal: io.signal, hooks: io.hooks, json })
    return completion
  }

  /** 一次 JSON 调用；校验失败且有额度时把具体原因附回去重试一次（重试也计额度）。retry 为 false 时不重试：简报与意见。 */
  async function callJson<T>(schema: z.ZodType<T>, messages: ChatMessage[], io: BrainIo, describe: string, retry = true): Promise<T> {
    const attempt = [...messages]
    for (let i = 0; ; i++) {
      takeBudget(io.budget)
      const { content: raw } = await callRaw(attempt, io, true)
      let parsedJson: unknown
      try {
        parsedJson = extractJson(raw)
      } catch (e) {
        if (i >= 1 || !retry) throw e
        attachError(attempt, raw, e instanceof Error ? e.message : String(e))
        continue
      }
      const parsed = schema.safeParse(parsedJson)
      if (parsed.success) return parsed.data
      // 把具体哪里不对（位置加原因）附回去：只说"不合法"，模型下一次还会写错（实测修改判定连着两次 Invalid input）
      const issueText = describeIssues(parsed.error.issues).join('；').slice(0, 1500)
      if (i >= 1 || !retry) throw new ContentError(`${describe}的内容无法通过校验：${issueText}`)
      attachError(attempt, raw, issueText)
    }
  }

  function attachError(attempt: ChatMessage[], raw: string, problem: string): void {
    attempt.push({ role: 'assistant', content: raw })
    attempt.push({ role: 'user', content: `上面的输出不合法：${problem}。请重新输出一次，满足最初要求的格式。` })
  }

  return {
    source: 'model',

    async brief(input: BriefInput): Promise<BriefOut> {
      const out = await callJson(briefOutSchema, briefMessages(input.text, input.language), input, '简报', false)
      return { brief: clip(out.brief, LIMITS.brief), roles: normalizeRoles(out.roles) }
    },

    async perspective(input: PerspectiveInput): Promise<PerspectiveOut> {
      const out = await callJson(
        perspectiveOutSchema,
        perspectiveMessages(input.text, input.brief, input.role, input.language),
        input,
        '意见',
        false,
      )
      return { point: clip(out.point, LIMITS.point), note: clip(out.note, LIMITS.note) }
    },

    async route(input: RouteInput): Promise<RouteOut> {
      const routeOutSchema = z.object({ role: z.enum(['none', ...PERSPECTIVE_ROLES]), why: z.string().optional() })
      // 不重试：路由是恢复轮的加分项，输出不合法就按"不请角色"处理（流水线里吞掉，ADR-0029 补记二）
      const out = await callJson(routeOutSchema, routeMessages(input.failedItems, input.nth, input.language), input, '轮次路由', false)
      return { role: out.role, why: clip(out.why ?? '', LIMITS.why) }
    },

    async spec(input: SpecInput): Promise<SpecOut> {
      const messages = specMessages(input.text, input.mode, input.language, input.perspectives ? { brief: input.brief ?? '', perspectives: input.perspectives } : undefined)
      // 先计划的两种组合都按"规格与问题"解析（ADR-0028）
      const withQuestion = input.mode === 'plan' || input.mode === 'plan-race'
      const out = await callJson(withQuestion ? specWithQuestionSchema : specOutSchema, messages, input, withQuestion ? '规格与问题' : '规格')
      // 原样解析出来的汇总不能直接交出去：处置里的 into 是"可缺省"，交出去的必须是 null
      const { assembly: raw, ...rest } = out
      const assembly = normalizeAssembly(raw, input.perspectives ?? [])
      return assembly ? { ...rest, assembly } : rest
    },

    async plan(input: PlanInput): Promise<PlanOut> {
      const out = await callJson(
        z.object({ plan: planDataSchema }),
        planMessages(input.spec, input.answer, input.language),
        input,
        '计划',
      )
      return out
    },

    async code(input): Promise<CodeOut> {
      // React 多文件工程（ADR-0031 及其收敛补记）：回复只有一种被接受的形态——JSON 文件清单。
      // 是 JSON 但不合法（带围栏、缺入口、路径越界……）与根本不是 JSON（整份 HTML、纯文本）同一规则：
      // 把具体原因附回去重试一次（重试也计额度），仍不合法如实抛出。不再从中抢救 HTML 残片，也不再收下整份 HTML。
      const attempt = codeMessages(input.spec, input.verification, input.plan, input.language)
      for (let i = 0; ; i++) {
        takeBudget(input.budget)
        const { content: raw, finishReason } = await callRaw(attempt, input)
        // 输出被上限截断（finish_reason=length）：内容不完整，重试也一样——原样带回标截断，
        // 由构建层检查"输出完整"如实拦下（不再靠数 </html> 判断截断，那是对单文件产物的判法）
        if (finishReason === 'length') return { html: raw, truncated: true }
        const parsed = parseModelFiles(raw)
        if ('files' in parsed) return { html: serializeReactArtifact(parsed.files), truncated: false }
        const reason = parsed.notJson ? '回复不是 JSON 文件清单——不要输出整份 HTML 文档，按 {"files":[{"path","content"}]} 输出' : parsed.invalid
        if (i >= 1) throw new ContentError(`写代码的内容无法通过校验：${reason}`)
        attachError(attempt, raw, reason)
      }
    },

    async edit(input: EditInput): Promise<EditOut> {
      const out = await callJson(
        editOutSchema,
        editDecideMessages(input.text, input.spec, existingDataTests(input.currentHtml ?? ''), input.language, input.currentHtml ?? null),
        input,
        '修改判定',
      )
      if (out.kind === 'question') return { kind: 'question', text: out.text }
      const patched = await callJson(
        patchOutSchema,
        patchMessages(
          { summary: out.summary, changes: out.changes, criteria: out.criteria, verification: out.verification },
          input.currentHtml ?? '',
          input.language,
        ),
        input,
        '补丁',
      )
      return { kind: 'change', summary: out.summary, changes: out.changes, criteria: out.criteria, verification: out.verification, patch: patched.patch }
    },

    async repair(input: RepairInput): Promise<RepairOut> {
      if (input.currentHtml) {
        const attempt = repairMessages(input)
        for (let i = 0; ; i++) {
          takeBudget(input.budget)
          const { content: raw } = await callRaw(attempt, input)
          try {
            const parsed = repairOutSchema.safeParse(extractJson(raw))
            if (parsed.success) {
              const out: Extract<RepairOut, { patch: unknown }> = { patch: parsed.data.patch }
              if (typeof parsed.data.diagnosis === 'string' && parsed.data.diagnosis.trim() !== '') {
                out.diagnosis = parsed.data.diagnosis.trim().slice(0, 300)
              }
              if (parsed.data.verification !== undefined) out.verification = parsed.data.verification as VerificationPlan
              return out
            }
          } catch {
            // 回复不是 JSON：落到下面的整份 HTML 兜底
          }
          const manifest = parseModelFiles(raw)
          if ('files' in manifest) return { html: serializeReactArtifact(manifest.files), truncated: false }
          // 不是补丁 JSON 也不是文件清单（ADR-0031 收敛补记）：整份 HTML 同样是格式不合法——原因附回去重试一次，
          // 与其它 JSON 调用同一规则；不从中抢救 HTML 残片
          const reason = manifest.notJson ? '回复不是补丁 JSON 也不是文件清单——不要输出整份 HTML 文档' : manifest.invalid
          if (i >= 1) throw new ContentError(`修复的内容无法通过校验：${reason}`)
          attachError(attempt, raw, reason)
        }
      }
      const attempt = repairMessages(input)
      for (let i = 0; ; i++) {
        takeBudget(input.budget)
        const { content: raw } = await callRaw(attempt, input)
        const parsed = parseModelFiles(raw)
        if ('files' in parsed) return { html: serializeReactArtifact(parsed.files), truncated: false }
        const reason = parsed.notJson ? '回复不是 JSON 文件清单——不要输出整份 HTML 文档' : parsed.invalid
        if (i >= 1) throw new ContentError(`修复的内容无法通过校验：${reason}`)
        attachError(attempt, raw, reason)
      }
    },
  }
}
