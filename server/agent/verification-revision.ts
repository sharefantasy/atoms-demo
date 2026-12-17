// 验证项修订的核对（ADR-0029）：不通过时先判断是代码没做到还是验证项写错了；判为验证项写错时，
// 模型可以给出修订，但只许改每条的步骤与定位方式——条数、顺序、每条对应的完成标准原文与类别必须与修订前逐条一致，
// 改了就不采用。完成标准不因模型的一次输出被改松（不变量 8）。
// 与竞品的差异：标准有没有被动过由平台核对，不靠提示词里请求模型自觉。

import type { VerificationPlan } from '../../shared/types/platform'
import { verificationSchema } from './brain-model'

/** 合规的修订返回核对后的新验证项；不合规（形状不对、条数或顺序变了、对应的完成标准变了）返回 null。 */
export function revisedVerificationPlan(before: VerificationPlan | null, candidate: unknown): VerificationPlan | null {
  if (!before) return null
  const parsed = verificationSchema.safeParse(candidate)
  if (!parsed.success) return null
  const next = parsed.data
  if (next.checks.length !== before.checks.length) return null
  const sameCriteria = next.checks.every((check, i) => {
    const original = before.checks[i]
    return original !== undefined && check.criterion === original.criterion && check.kind === original.kind
  })
  return sameCriteria ? next : null
}
