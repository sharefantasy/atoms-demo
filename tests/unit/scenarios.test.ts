// 演示场景记录的单元测试：结构完整、中英文案齐全、匹配函数正确，
// 生成物通过构建层检查，补丁恰好命中一次且与 expected 的摘要与验证结果对齐。
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { VerificationPlan } from '../../shared/types/platform'
import { examples, matchPatch, matchScenario, scenarios } from '../../server/agent/demo/scenarios'
import type { Scenario } from '../../server/agent/demo/scenarios'
import { habitReactFiles } from '../../server/agent/demo/artifacts/habit'
import { pomodoroReactFiles } from '../../server/agent/demo/artifacts/pomodoro'
import { todoReactFiles, todoReactRaceFiles } from '../../server/agent/demo/artifacts/todo'
import { applyArtifactPatches } from '../../server/agent/patch'
import { parseReactArtifact, reactArtifactBytes, reactFilesText, serializeReactArtifact } from '../../server/agent/artifact-files'
import { assembleReactHtml } from '../../server/agent/react-assemble'
import { allPassed, runBuildCheck } from '../../server/agent/build-check'
import { dataTestNames } from '../../server/agent/selectors'

interface PatchEntry {
  find: string
  replace: string
}

function sha256Of(html: string): string {
  return createHash('sha256').update(html, 'utf8').digest('hex')
}

function countOccurrences(haystack: string, needle: string): number {
  let n = 0
  let at = haystack.indexOf(needle)
  while (at >= 0) {
    n += 1
    at = haystack.indexOf(needle, at + needle.length)
  }
  return n
}

/** 场景产物字符串：react 场景序列化成清单（与演示大脑同一口径，ADR-0031），单文件场景取 index.html。 */
function artifactString(files: Record<string, string>, react?: boolean): string {
  return react ? serializeReactArtifact(files) : files['index.html']!
}

/** 应用一组补丁（两种产物统一入口）；断言每条恰好命中一次（errors 为空）。 */
function appliedHtml(html: string, patch: PatchEntry[]): string {
  const res = applyArtifactPatches(html, patch) as { html: string; errors: string[] }
  expect(res.errors).toEqual([])
  return res.html
}

/** 产物文本：react 取拼接文本，单文件取原文——外部资源/存储/data-test 的检查都作用于此。 */
function artifactText(html: string): string {
  const react = parseReactArtifact(html)
  return react ? reactFilesText(react.files) : html
}

function nonEmptyStrings(list: string[]): boolean {
  return list.length > 0 && list.every((s) => s.trim().length !== 0)
}

/** 生成物要过构建层检查；带上验证项时，验证项用到的定位名都要在代码里（ADR-0020）。 */
function checkArtifact(html: string, verification?: VerificationPlan): void {
  const react = parseReactArtifact(html)
  const res = runBuildCheck({
    html: react ? reactFilesText(react.files) : html,
    files: react ? react.files : undefined,
    truncated: false,
    isPatch: false,
    patchErrors: [],
    artifactBytes: react ? reactArtifactBytes(react.files) : Buffer.byteLength(html, 'utf8'),
    requiredDataTests: dataTestNames(verification),
  })
  expect(allPassed(res), res.filter((c) => !c.passed).map((c) => c.id + ': ' + c.detail).join('; ')).toBe(true)
}

describe('场景记录的结构', () => {
  it('三条场景齐全，顺序固定', () => {
    expect(scenarios.map((s) => s.id)).toEqual(['todo', 'pomodoro', 'habit'])
  })

  it('只有待办清单带赛马变体，且第二路是内存版', () => {
    expect(scenarios[0]?.race).toBeDefined()
    expect(scenarios[1]?.race).toBeUndefined()
    expect(scenarios[2]?.race).toBeUndefined()
    const raceApp = scenarios[0]?.race?.files['src/App.jsx'] ?? ''
    expect(raceApp).not.toBe(todoReactFiles['src/App.jsx'])
    expect(raceApp).toContain('只在内存里')
  })

  it('每个中英文字段非空', () => {
    for (const s of scenarios) {
      expect(s.example.zh.trim()).not.toBe('')
      expect(s.example.en.trim()).not.toBe('')
      expect(nonEmptyStrings(s.match)).toBe(true)

      for (const lang of ['zh', 'en'] as const) {
        const spec = s.spec[lang]
        expect(spec.title.trim()).not.toBe('')
        expect(spec.goal.trim()).not.toBe('')
        expect(nonEmptyStrings(spec.points)).toBe(true)
        expect(nonEmptyStrings(spec.criteria)).toBe(true)
        expect(nonEmptyStrings(spec.outOfScope)).toBe(true)

        const q = s.question[lang]
        expect(q.question.trim()).not.toBe('')
        expect(q.options.length).toBeGreaterThanOrEqual(2)
        expect(q.options.length).toBeLessThanOrEqual(4)
        expect(q.options.every((o) => o.id.trim() !== '' && o.label.trim() !== '')).toBe(true)

        const plan = s.plan[lang]
        expect(plan.summary.trim()).not.toBe('')
        expect(plan.steps.length).toBeGreaterThanOrEqual(2)
        expect(plan.steps.every((st) => st.title.trim() !== '' && st.detail.trim() !== '')).toBe(true)
        expect(plan.decisions.length).toBeGreaterThanOrEqual(1)
        expect(plan.decisions.every((d) => d.title.trim() !== '' && d.reason.trim() !== '')).toBe(true)
        expect(nonEmptyStrings(plan.verification.map((v) => v.criterion + v.how))).toBe(true)

        expect(s.buildSteps[lang].length).toBeGreaterThanOrEqual(2)
        for (const step of s.buildSteps[lang]) {
          expect(step.title.trim()).not.toBe('')
          expect(step.detail.trim()).not.toBe('')
          expect(nonEmptyStrings(step.items)).toBe(true)
        }

        const report = s.report[lang]
        expect(nonEmptyStrings(report.changed)).toBe(true)
        expect(nonEmptyStrings(report.verified)).toBe(true)
        expect(nonEmptyStrings(report.unverified)).toBe(true)

        expect(Object.keys(s.files)).toContain('index.html')
        // react 工程看全部文件合计；单文件场景看 index.html 本身
        const bytes = s.react ? Object.values(s.files).reduce((sum, c) => sum + c.length, 0) : s.files['index.html']!.length
        expect(bytes).toBeGreaterThan(2000)
      }
    }
  })

  it('验证项的完成标准与中文规格、中文计划一一对应', () => {
    for (const s of scenarios) {
      const checks = s.verification.checks
      expect(checks.length).toBeGreaterThanOrEqual(1)
      expect(s.plan.zh.verification.map((v) => v.criterion)).toEqual(s.spec.zh.criteria)
      expect(s.plan.en.verification.map((v) => v.criterion)).toEqual(s.spec.en.criteria)
      expect(checks.map((c) => c.criterion)).toEqual(s.spec.zh.criteria)
      const kinds = checks.map((c) => c.kind)
      expect(kinds).toContain('persistence')
      for (const c of checks) {
        expect(c.steps.length).toBeGreaterThanOrEqual(1)
        for (const step of c.steps) {
          if (step.type === 'wait') expect(step.ms).toBeLessThanOrEqual(3000)
          if (step.type === 'type' || step.type === 'click' || step.type === 'press' || step.type === 'expect') {
            expect(step.selector.startsWith('[data-test=')).toBe(true)
          }
        }
        if (c.kind === 'persistence') expect((c.after ?? []).length).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('expected 的验证结果与验证项一一对应且全部通过', () => {
    const plans = scenarios.flatMap((s: Scenario) => [
      { plan: s.verification, expected: s.expected },
      ...s.patches.map((p) => ({ plan: p.verification, expected: p.expected })),
    ])
    for (const { plan, expected } of plans) {
      expect(expected.verification.rendered).toBe(true)
      expect(expected.verification.errors).toEqual([])
      expect(expected.verification.results.length).toBe(plan.checks.length)
      plan.checks.forEach((c, i) => {
        const r = expected.verification.results[i]
        expect(r?.criterion).toBe(c.criterion)
        expect(r?.kind).toBe(c.kind)
        expect(r?.passed).toBe(true)
        expect(r?.error).toBe('')
      })
    }
  })
})

describe('匹配函数', () => {
  it('三条首页示例（中英）各自命中自己的场景', () => {
    for (const s of scenarios) {
      expect(matchScenario(s.example.zh)?.id).toBe(s.id)
      expect(matchScenario(s.example.en)?.id).toBe(s.id)
    }
  })

  it('同义句也能命中', () => {
    expect(matchScenario('做个购物清单，能勾选就行')?.id).toBe('todo')
    expect(matchScenario('I need a simple task tracker')?.id).toBe('todo')
    expect(matchScenario('来一个番茄钟，25 分钟一组')?.id).toBe('pomodoro')
    expect(matchScenario('Please build me a countdown timer')?.id).toBe('pomodoro')
    expect(matchScenario('记录我每天的坚持打卡')?.id).toBe('habit')
    expect(matchScenario('A habit streak board, please')?.id).toBe('habit')
  })

  it('无关的句子返回 null', () => {
    expect(matchScenario('做一个能查天气的首页')).toBeNull()
    expect(matchScenario('帮我写一份周报模板')).toBeNull()
    expect(matchScenario('Make a landing page for a coffee shop')).toBeNull()
  })

  it('内置修改按关键词命中，无关的修改返回 null', () => {
    expect(matchPatch(scenarios[0]!, '加一个筛选，只看未完成的任务')?.id).toBe('todo-filter')
    expect(matchPatch(scenarios[0]!, 'add a filter for done tasks')?.id).toBe('todo-filter')
    expect(matchPatch(scenarios[0]!, '把标题改大一点')).toBeNull()

    expect(matchPatch(scenarios[1]!, '时长可以选 15、25、5 分钟')?.id).toBe('pomodoro-duration')
    expect(matchPatch(scenarios[1]!, 'change the duration to 15 minutes')?.id).toBe('pomodoro-duration')
    expect(matchPatch(scenarios[1]!, '换成绿色主题')).toBeNull()

    expect(matchPatch(scenarios[2]!, '加一个本周完成率')?.id).toBe('habit-week-rate')
    expect(matchPatch(scenarios[2]!, 'show a week completion rate')?.id).toBe('habit-week-rate')
    expect(matchPatch(scenarios[2]!, '加一个深色按钮')).toBeNull()
  })

  it('examples 返回三条场景的示例', () => {
    expect(examples('zh')).toEqual(scenarios.map((s) => s.example.zh))
    expect(examples('en')).toEqual(scenarios.map((s) => s.example.en))
  })
})

describe('生成物', () => {
  const allHtml = (): { name: string; html: string }[] => [
    { name: 'todo', html: artifactString(todoReactFiles, true) },
    { name: 'todo.race', html: artifactString(todoReactRaceFiles, true) },
    { name: 'pomodoro', html: artifactString(pomodoroReactFiles, true) },
    { name: 'habit', html: artifactString(habitReactFiles, true) },
  ]

  it('三条场景都是 React 多文件工程（ADR-0031，单文件形态已下线）', () => {
    for (const s of scenarios) {
      expect(s.react, s.id).toBe(true)
      expect(parseReactArtifact(serializeReactArtifact(s.files)), s.id).not.toBeNull()
    }
  })

  it('通过构建层检查', () => {
    for (const { name, html } of allHtml()) checkArtifact(html)
  })

  it('记录的验证项用到的定位名，都在对应的生成物里', () => {
    for (const s of scenarios) {
      checkArtifact(artifactString(s.files, s.react), s.verification)
      if (s.race) checkArtifact(artifactString(s.race.files, s.react), s.verification)
    }
  })

  it('没有反引号、模板插值或外部 URL', () => {
    for (const { name, html } of allHtml()) {
      const text = artifactText(html)
      expect(text.includes('`'), name).toBe(false)
      expect(text.includes('${'), name).toBe(false)
      expect(/https?:\/\//.test(text), name).toBe(false)
      expect(/<script\s+src=/i.test(artifactText(html)), name).toBe(false)
      expect(/<link\s+href/i.test(text), name).toBe(false)
      expect(text.includes('//cdn'), name).toBe(false)
    }
  })

  it('脚本能通过编译检查（只编译/变换，不运行）', () => {
    for (const { name, html } of allHtml()) {
      const react = parseReactArtifact(html)
      if (react) {
        // react 工程：装配器逐文件过 sucrase，errors 为空即全部可编译（ADR-0031）
        expect(assembleReactHtml(react).errors, name).toEqual([])
        continue
      }
      const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '')
      expect(blocks.length, name).toBeGreaterThanOrEqual(1)
      for (const body of blocks) expect(() => new Script(body)).not.toThrow()
    }
  })

  it('可交互元素都带 data-test', () => {
    const hasDataTest = (text: string, name: string): boolean =>
      text.includes(`data-test='${name}'`) || text.includes(`data-test=\"${name}\"`) || text.includes(`'data-test','${name}'`)
    const wanted: Record<string, { text: string; names: string[] }> = {
      todo: { text: reactFilesText(todoReactFiles), names: ['input', 'add', 'task', 'toggle', 'delete', 'clear-samples'] },
      pomodoro: { text: reactFilesText(pomodoroReactFiles), names: ['time', 'status', 'start', 'pause', 'reset', 'complete', 'count', 'clear-samples'] },
      habit: { text: reactFilesText(habitReactFiles), names: ['input', 'add', 'habit', 'check', 'streak', 'clear-samples'] },
    }
    for (const key of Object.keys(wanted)) {
      const { text, names } = wanted[key]!
      for (const name of names) expect(hasDataTest(text, name), key + ':' + name).toBe(true)
    }
  })
})

describe('补丁', () => {
  it('每条 find 在当前产物里恰好出现一次', () => {
    for (const s of scenarios) {
      let current = artifactString(s.files, s.react)
      for (const p of s.patches) {
        const text = artifactText(current)
        for (const entry of p.patch) {
          expect(countOccurrences(text, entry.find), s.id + ' → ' + entry.find.slice(0, 50)).toBe(1)
        }
        current = appliedHtml(current, p.patch)
      }
    }
  })

  it('补丁后的产物通过构建层检查，且摘要与 expected 对齐', () => {
    for (const s of scenarios) {
      let current = artifactString(s.files, s.react)
      for (const p of s.patches) {
        current = appliedHtml(current, p.patch)
        const text = artifactText(current)
        expect(text.includes('`'), s.id).toBe(false)
        expect(text.includes('${'), s.id).toBe(false)
        checkArtifact(current, p.verification)
        expect(sha256Of(current)).toBe(p.expected.artifactSha256)
      }
    }
  })

  it('补丁后的产物新增了完成标准对应的元素', () => {
    const patchedTodo = appliedHtml(artifactString(todoReactFiles, true), scenarios[0]!.patches[0]!.patch)
    expect(artifactText(patchedTodo)).toContain('data-test="filter-all"')
    expect(artifactText(patchedTodo)).toContain('data-test="filter-active"')
    expect(artifactText(patchedTodo)).toContain('data-test="filter-done"')

    const patchedPomodoro = appliedHtml(artifactString(pomodoroReactFiles, true), scenarios[1]!.patches[0]!.patch)
    expect(artifactText(patchedPomodoro)).toContain('data-test="duration-15"')
    expect(artifactText(patchedPomodoro)).toContain('data-test="duration-25"')
    expect(artifactText(patchedPomodoro)).toContain('data-test="duration-5"')

    const patchedHabit = appliedHtml(artifactString(habitReactFiles, true), scenarios[2]!.patches[0]!.patch)
    expect(artifactText(patchedHabit)).toContain('data-test="week-rate"')
  })
})
