// 演示大脑：内容全部来自内置的场景记录（demo/scenarios.ts，由另一条工作线维护），流水线不感知差异（ADR-0013）。
// 场景记录模块是并行交付的：这里延迟加载，拿不到时返回 null，由流水线按"演示模式下没有内置数据"如实结束。

import type { Source } from '../../shared/types/platform'
import type { BriefInput, BriefOut, Brain, CodeInput, CodeOut, EditInput, EditOut, PerspectiveInput, PerspectiveOut, PlanInput, PlanOut, RepairInput, RepairOut, RouteInput, RouteOut, SpecInput, SpecOut } from './brain'
import { serializeReactArtifact } from './artifact-files'
import { DemoLimitationError } from './brain'

export type DemoScenarioModule = typeof import('./demo/scenarios')

let loaded: Promise<DemoScenarioModule | null> | null = null

/** 场景记录模块的延迟加载；模块不存在时解析为 null，而不是让整个进程起不来。 */
export function loadDemoScenarios(): Promise<DemoScenarioModule | null> {
  if (!loaded) {
    // 拼接说明符避免构建期静态解析；@vite-ignore 让打包器跳过分析
    loaded = import(/* @vite-ignore */ './demo/' + 'scenarios').then(
      (m) => m as DemoScenarioModule,
      () => null,
    )
  }
  return loaded
}

/** 没有命中任何场景时的兜底：带赛马变体的那一条（内置约定是《待办清单》）。 */
export function fallbackScenario(mod: DemoScenarioModule) {
  const withRace = mod.scenarios.find((s) => s.race)
  return withRace ?? mod.scenarios[0]
}

export interface ResolvedScenario {
  scenario: DemoScenarioModule['scenarios'][number]
  fallback: boolean
}

/** 场景产物字符串：react 场景序列化成文件清单（ADR-0031），单文件场景取 index.html。 */
function demoArtifactOf(scenario: { files: Record<string, string>; react?: boolean }, race: { files: Record<string, string> } | null): string {
  if (race) return scenario.react ? serializeReactArtifact(race.files) : race.files['index.html']!
  return scenario.react ? serializeReactArtifact(scenario.files) : scenario.files['index.html']!
}

export async function createDemoBrain(): Promise<Brain | null> {
  const mod = await loadDemoScenarios()
  if (!mod || mod.scenarios.length === 0) return null
  const firstCandidate = mod.scenarios.find((s) => s.race) ?? mod.scenarios[0]
  if (firstCandidate === undefined) return null
  const first: DemoScenarioModule['scenarios'][number] = firstCandidate

  function resolve(text: string): ResolvedScenario {
    const hit = mod!.matchScenario(text)
    return hit
      ? { scenario: hit, fallback: false }
      : { scenario: first, fallback: true }
  }

  return {
    source: 'demo' as Source,

    // 研讨的简报、意见与汇总都读场景记录里的研讨记录；流水线不感知演示与模型的差异
    async brief(input: BriefInput): Promise<BriefOut> {
      const { scenario } = resolve(input.text)
      const record = scenario.team[input.language]
      return { brief: record.brief, roles: record.roles }
    },

    async perspective(input: PerspectiveInput): Promise<PerspectiveOut> {
      const { scenario } = resolve(input.text)
      const opinion = scenario.team[input.language].perspectives[input.role]
      if (!opinion) throw new DemoLimitationError()
      return opinion
    },

    // 演示模式不自动恢复（autoRepair 对演示直接回 failed），这一步不会走到；接口要求有就给一个不请角色的实现
    async route(_input: RouteInput): Promise<RouteOut> {
      return { role: 'none', why: '' }
    },

    async spec(input: SpecInput): Promise<SpecOut> {
      const { scenario, fallback } = resolve(input.text)
      const out: SpecOut = {
        spec: scenario.spec[input.language],
        verification: scenario.verification,
      }
      if (input.mode === 'plan' || input.mode === 'plan-race') out.question = scenario.question[input.language]
      // 流水线带上了简报，说明这次有研讨：汇总一并交回
      if (input.brief !== undefined) out.assembly = scenario.team[input.language].assembly
      if (fallback) out.fallbackNotice = first.spec[input.language].title
      return out
    },


    async plan(input: PlanInput): Promise<PlanOut> {
      const { scenario } = resolve(input.text)
      const plan =
        input.raceLane === 1 && scenario.race ? scenario.race.plan[input.language] : scenario.plan[input.language]
      return { plan }
    },

    async code(input: CodeInput): Promise<CodeOut> {
      const { scenario } = resolve(input.text)
      const race = input.raceLane === 1 && scenario.race ? scenario.race : null
      return {
        html: demoArtifactOf(scenario, race),
        truncated: false,
        buildSteps: race ? race.buildSteps[input.language] : scenario.buildSteps[input.language],
        report: race ? race.report[input.language] : scenario.report[input.language],
      }
    },

    async edit(input: EditInput): Promise<EditOut> {
      const { scenario } = resolve(input.text)
      const hit = mod!.matchPatch(scenario, input.text)
      if (!hit) throw new DemoLimitationError()
      return {
        kind: 'change',
        summary: hit.changeSpec[input.language].summary,
        changes: hit.changeSpec[input.language].changes,
        criteria: hit.criteria,
        verification: hit.verification,
        // 编辑赛马的第二路用变体补丁，两路才有可比较的差别；没有变体时两路相同（并列就不标 best，BR-9）
        patch: input.raceLane === 1 && hit.racePatch ? hit.racePatch : hit.patch,
        report: hit.report[input.language],
      }
    },

    async repair(input: RepairInput): Promise<RepairOut> {
      const { scenario } = resolve(input.text)
      const hit = mod!.matchPatch(scenario, input.text)
      if (hit) return { patch: hit.patch }
      return {
        html: demoArtifactOf(scenario, null),
        truncated: false,
        buildSteps: scenario.buildSteps[input.language],
        report: scenario.report[input.language],
      }
    },
  }
}
