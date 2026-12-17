// 验证项修订的核对（ADR-0029）：只许改步骤与定位方式；条数、顺序、每条对应的完成标准原文与类别必须逐条一致。
import { describe, expect, it } from 'vitest'
import { revisedVerificationPlan } from '../../server/agent/verification-revision'

const before = {
  checks: [
    { criterion: '添加之后列表里出现这一条', kind: 'interaction' as const, steps: [{ type: 'expect', selector: '[data-test=list]' }] },
    {
      criterion: '刷新之后数据还在',
      kind: 'persistence' as const,
      steps: [{ type: 'click', selector: '[data-test=add]' }],
      after: [{ type: 'expect', selector: '[data-test=list]', count: 1 }],
    },
  ],
}

describe('验证项修订的核对（ADR-0029）', () => {
  it('只改了步骤与定位方式：采用，返回核对后的验证项', () => {
    const revised = {
      checks: [
        { criterion: '添加之后列表里出现这一条', kind: 'interaction', steps: [{ type: 'click', selector: '[data-test=add]' }, { type: 'expect', selector: '[data-test=list]', count: 1 }] },
        {
          criterion: '刷新之后数据还在',
          kind: 'persistence',
          steps: [{ type: 'type', selector: '[data-test=input]', value: '买牛奶' }, { type: 'click', selector: '[data-test=add]' }],
          after: [{ type: 'expect', selector: '[data-test=list]', text: '买牛奶' }],
        },
      ],
    }
    expect(revisedVerificationPlan(before, revised)).toEqual(revised)
  })

  it('改了完成标准的原文、类别、条数或顺序：不采用', () => {
    const swapKind = { checks: [{ ...before.checks[0], kind: 'persistence' }, before.checks[1]] }
    expect(revisedVerificationPlan(before, swapKind)).toBeNull()
    const reworded = { checks: [{ ...before.checks[0], criterion: '添加之后出现这一条' }, before.checks[1]] }
    expect(revisedVerificationPlan(before, reworded)).toBeNull()
    expect(revisedVerificationPlan(before, { checks: [before.checks[0]] })).toBeNull()
    expect(revisedVerificationPlan(before, { checks: [before.checks[1], before.checks[0]] })).toBeNull()
    expect(revisedVerificationPlan(before, { checks: [...before.checks, before.checks[0]] })).toBeNull()
  })

  it('形状不对（步骤不是数组、选择器无效）：不采用', () => {
    const badSteps = { checks: [{ ...before.checks[0], steps: '点一下添加' }, before.checks[1]] }
    expect(revisedVerificationPlan(before, badSteps)).toBeNull()
    const badSelector = { checks: [{ ...before.checks[0], steps: [{ type: 'expect', selector: '[data-test=[[list]]]' }] }, before.checks[1]] }
    expect(revisedVerificationPlan(before, badSelector)).toBeNull()
    expect(revisedVerificationPlan(before, '不是对象')).toBeNull()
    expect(revisedVerificationPlan(before, null)).toBeNull()
  })

  it('没有原验证项就无从核对：不采用', () => {
    expect(revisedVerificationPlan(null, before)).toBeNull()
  })
})
