// 预置成果：服务第一次启动时把场景记录回放成项目，首页的预置示例与演示模式同源（ADR-0013）。
// 回放前先校验：生成物摘要与场景记录的期望一致、构建层检查真实通过、完成标准都有通过的验证结果；有一条不满足就不预置这一条。

import { createHash, randomUUID } from 'node:crypto'
import type { Card, CheckItem, Project, Version, VerificationResult } from '../../shared/types/platform'
import type { Config } from '../config'
import type { Store } from '../platform/store'
import { runBuildCheck, allPassed } from './build-check'
import { loadDemoScenarios, type DemoScenarioModule } from './brain-demo'
import { labels } from './labels'
import { artifactForm, parseReactArtifact, reactArtifactBytes, reactFilesText, serializeReactArtifact } from './artifact-files'
import { applyArtifactPatches } from './patch'

/** 卡片的公共字段由 card() 补上；正文按具体的卡片种类给。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type CardInput = DistributiveOmit<Card, 'id' | 'createdAt' | 'runId'> & { runId?: string | null }

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export async function demoExamples(lang: 'zh' | 'en'): Promise<string[]> {
  const mod = await loadDemoScenarios()
  if (!mod) return []
  return mod.scenarios.map((s) => s.example[lang])
}

/** 数据目录里还没有项目时预置；逐条校验，失败的跳过并记一行日志。永不抛出。 */
export async function seedPresets(store: Store, config: Config): Promise<{ seeded: string[]; skipped: string[] }> {
  const out: { seeded: string[]; skipped: string[] } = { seeded: [], skipped: [] }
  if (!config.presetsEnabled) return out
  try {
    const existing = await store.list()
    if (existing.length > 0) return out
    const mod = await loadDemoScenarios()
    if (!mod) {
      console.warn('[presets] 场景记录模块不存在，跳过预置')
      return out
    }
    const now = Date.now
    for (const scenario of mod.scenarios) {
      try {
        const ok = await replayScenario(store, config, mod, scenario.id, now)
        if (ok) out.seeded.push(scenario.id)
        else out.skipped.push(scenario.id)
      } catch (e) {
        console.warn(`[presets] 场景 ${scenario.id} 预置失败，已跳过：${e instanceof Error ? e.message : String(e)}`)
        out.skipped.push(scenario.id)
      }
    }
  } catch (e) {
    console.warn(`[presets] 预置失败：${e instanceof Error ? e.message : String(e)}`)
  }
  return out
}

async function replayScenario(
  store: Store,
  config: Config,
  mod: DemoScenarioModule,
  scenarioId: string,
  now: () => number,
): Promise<boolean> {
  const t = labels('zh')
  const scenario = mod.scenarios.find((s) => s.id === scenarioId)
  if (!scenario) return false
  const lang = 'zh' as const

  const baseHtml = scenario.react ? serializeReactArtifact(scenario.files) : scenario.files['index.html'] ?? ''
  if (sha256(baseHtml) !== scenario.expected.artifactSha256) {
    console.warn(`[presets] 场景 ${scenario.id} 的生成物摘要与期望不一致，跳过预置（场景可能改过而未重跑验证）`)
    return false
  }
  const react1 = parseReactArtifact(baseHtml)
  const check1 = runBuildCheck({
    html: react1 ? reactFilesText(react1.files) : baseHtml,
    files: react1 ? react1.files : undefined,
    truncated: false,
    isPatch: false,
    patchErrors: [],
    artifactBytes: react1 ? reactArtifactBytes(react1.files) : Buffer.byteLength(baseHtml, 'utf8'),
  }, lang)
  if (!allPassed(check1)) {
    console.warn(`[presets] 场景 ${scenario.id} 的生成物没有通过构建层检查，跳过预置`)
    return false
  }
  if (!criteriaCovered(scenario.spec[lang].criteria, scenario.verification, scenario.expected.verification.results)) {
    console.warn(`[presets] 场景 ${scenario.id} 的完成标准没有对应的通过记录，跳过预置`)
    return false
  }

  const firstPatch = scenario.patches[0]
  let patchedHtml: string | null = null
  if (firstPatch) {
    const applied = applyArtifactPatches(baseHtml, firstPatch.patch)
    if (!applied.ok || sha256(applied.html) !== firstPatch.expected.artifactSha256) {
      console.warn(`[presets] 场景 ${scenario.id} 的内置修改与期望不一致，跳过预置`)
      return false
    }
    const react2 = parseReactArtifact(applied.html)
    const check2 = runBuildCheck({
      html: react2 ? reactFilesText(react2.files) : applied.html,
      files: react2 ? react2.files : undefined,
      truncated: false,
      isPatch: true,
      patchErrors: [],
      artifactBytes: react2 ? reactArtifactBytes(react2.files) : Buffer.byteLength(applied.html, 'utf8'),
    }, lang)
    if (!allPassed(check2)) {
      console.warn(`[presets] 场景 ${scenario.id} 打完补丁没有通过构建层检查，跳过预置`)
      return false
    }
    if (!criteriaCovered(firstPatch.criteria, firstPatch.verification, firstPatch.expected.verification.results)) {
      console.warn(`[presets] 场景 ${scenario.id} 的修改完成标准没有对应的通过记录，跳过预置`)
      return false
    }
    patchedHtml = applied.html
  }

  const project = await store.create({
    name: scenario.example[lang].slice(0, 20),
    mode: 'build',
    language: lang,
    preset: true,
  })
  const iso = () => new Date(now()).toISOString()
  let cardSeq = 0
  const card = (c: CardInput): Card => {
    cardSeq += 1
    return { id: `${project.id}-c${cardSeq}`, createdAt: iso(), runId: null, ...c } as Card
  }

  // 预置项目不是经流水线回放的：研讨的三种卡片要在这里补上，内容取场景记录（团队研讨架构设计 §5.6）。
  // 服务第一次启动时才预置；已经存在的预置项目是之前生成的，不补——那是历史数据
  const team = scenario.team[lang]
  const cards: Card[] = [
    card({ kind: 'user', text: scenario.example[lang], mode: 'build', state: 'accepted' }),
    card({ kind: 'agent', source: 'demo', status: 'done', role: 'main', part: 'brief', text: team.brief, invited: team.roles, queuePosition: null }),
    ...team.roles.map((role) => {
      const said = team.perspectives[role]
      return card({
        kind: 'agent',
        source: 'demo',
        status: 'done',
        role,
        part: 'perspective',
        text: said?.point ?? '',
        ...(said?.note ? { note: said.note } : {}),
        queuePosition: null,
      })
    }),
    card({ kind: 'agent', source: 'demo', status: 'done', role: 'main', part: 'assembly', text: team.assembly.summary, dispositions: team.assembly.dispositions, queuePosition: null }),
    card({
      kind: 'spec',
      source: 'demo',
      status: 'done',
      ...scenario.spec[lang],
    }),
    card({
      kind: 'activity',
      source: 'demo',
      status: 'done',
      title: t.planTitle,
      detail: scenario.plan[lang].summary,
      items: scenario.plan[lang].steps.map((s) => `${s.title}：${s.detail}`),
    }),
    ...scenario.buildSteps[lang].map((step) =>
      card({ kind: 'activity', source: 'demo', status: 'done', title: step.title, detail: step.detail, items: step.items }),
    ),
    card({ kind: 'buildCheck', source: 'demo', status: 'done', items: check1 }),
    card({ kind: 'verification', source: 'demo', status: 'done', items: verificationItems(lang, scenario.expected.verification), criteria: criteriaRows(scenario.expected.verification.results) }),
    card({
      kind: 'activity',
      source: 'demo',
      status: 'done',
      title: t.acceptanceTitle,
      detail: t.acceptanceDetail(scenario.spec[lang].criteria.length, scenario.spec[lang].criteria.length),
      items: scenario.spec[lang].criteria.map((c) => t.acceptanceItem(c)),
    }),
  ]

  const v1Id = randomUUID()
  const v1: Version = {
    id: v1Id,
    number: 1,
    title: scenario.spec[lang].title,
    createdAt: iso(),
    source: 'demo',
    artifactRef: `v:${v1Id}`,
    sizeBytes: Buffer.byteLength(baseHtml, 'utf8'),
    form: artifactForm(baseHtml),
  }
  cards.push(card({ kind: 'version', source: 'demo', status: 'done', versionId: v1.id, versionNumber: 1, title: v1.title }))
  cards.push(
    card({
      kind: 'report',
      source: 'demo',
      status: 'done',
      changed: scenario.report[lang].changed,
      verified: verifiedLines(lang, check1, scenario.expected.verification.results),
      unverified: scenario.report[lang].unverified,
    }),
  )

  let currentVersionId = v1.id
  const versions: Version[] = [v1]

  if (firstPatch && patchedHtml) {
    const check2 = runBuildCheck({ html: patchedHtml, truncated: false, isPatch: true, patchErrors: [], artifactBytes: Buffer.byteLength(patchedHtml, 'utf8') }, lang)
    cards.push(card({ kind: 'user', text: firstPatch.match[0] ?? firstPatch.id, mode: 'build', state: 'accepted' }))
    cards.push(card({ kind: 'changeSpec', source: 'demo', status: 'done', summary: firstPatch.changeSpec[lang].summary, changes: firstPatch.changeSpec[lang].changes, criteria: firstPatch.criteria }))
    cards.push(card({ kind: 'activity', source: 'demo', status: 'done', title: t.editCode, detail: firstPatch.changeSpec[lang].summary, items: [t.patchItem(firstPatch.patch.length)] }))
    cards.push(card({ kind: 'buildCheck', source: 'demo', status: 'done', items: check2 }))
    cards.push(card({ kind: 'verification', source: 'demo', status: 'done', items: verificationItems(lang, firstPatch.expected.verification), criteria: criteriaRows(firstPatch.expected.verification.results) }))
    cards.push(card({
      kind: 'activity',
      source: 'demo',
      status: 'done',
      title: t.acceptanceTitle,
      detail: t.acceptanceDetail(firstPatch.criteria.length, firstPatch.criteria.length),
      items: firstPatch.criteria.map((c) => t.acceptanceItem(c)),
    }))
    const v2Id = randomUUID()
    const v2: Version = {
      id: v2Id,
      number: 2,
      title: firstPatch.changeSpec[lang].summary.slice(0, 20),
      createdAt: iso(),
      source: 'demo',
      artifactRef: `v:${v2Id}`,
      sizeBytes: Buffer.byteLength(patchedHtml, 'utf8'),
      form: artifactForm(patchedHtml),
    }
    versions.push(v2)
    currentVersionId = v2.id
    cards.push(card({ kind: 'version', source: 'demo', status: 'done', versionId: v2.id, versionNumber: 2, title: v2.title }))
    cards.push(card({
      kind: 'report',
      source: 'demo',
      status: 'done',
      changed: firstPatch.report[lang].changed,
      verified: verifiedLines(lang, check2, firstPatch.expected.verification.results),
      unverified: firstPatch.report[lang].unverified,
    }))
  }

  await store.update(project.id, (p: Project) => {
    p.versions.push(...versions)
    p.currentVersionId = currentVersionId
    p.cards.push(...cards)
    p.updatedAt = iso()
    return null
  })
  await store.writeArtifact(`v:${v1.id}`, baseHtml)
  if (patchedHtml && versions[1]) await store.writeArtifact(`v:${versions[1].id}`, patchedHtml)
  return true
}

function criteriaCovered(criteria: string[], plan: { checks: { criterion: string; kind: string }[] }, results: VerificationResult[]): boolean {
  return criteria.every((c) => plan.checks.some((k) => k.criterion === c) && results.some((r) => r.criterion === c && r.passed))
}

function criteriaRows(results: VerificationResult[]) {
  return results.map((r) => ({ text: r.criterion, passed: r.passed, error: r.error }))
}

function verificationItems(lang: 'zh' | 'en', expected: { rendered: boolean; errors: string[]; results: VerificationResult[] }): CheckItem[] {
  const t = labels(lang)
  const interactions = expected.results.filter((r) => r.kind === 'interaction')
  const persistences = expected.results.filter((r) => r.kind === 'persistence')
  const group = (rows: VerificationResult[]): { passed: boolean; detail: string } => {
    if (rows.length === 0) return { passed: true, detail: t.detailNone }
    const failed = rows.filter((r) => !r.passed)
    return failed.length === 0
      ? { passed: true, detail: t.detailOk }
      : { passed: false, detail: failed.map((r) => `${r.criterion}：${r.error}`).join('；') }
  }
  const iGroup = group(interactions)
  const pGroup = group(persistences)
  return [
    { id: 'rendered', label: t.rendered, passed: expected.rendered, detail: expected.rendered ? t.detailOk : '渲染失败' },
    {
      id: 'noErrors',
      label: t.noErrors,
      passed: expected.errors.length === 0,
      detail: expected.errors.length === 0 ? t.detailOk : expected.errors.join('；'),
    },
    { id: 'interaction', label: t.interaction, passed: iGroup.passed, detail: iGroup.detail },
    { id: 'persistence', label: t.persistence, passed: pGroup.passed, detail: pGroup.detail },
  ]
}

function verifiedLines(lang: 'zh' | 'en', checks: CheckItem[], results: VerificationResult[]): string[] {
  return [...checks.filter((c) => c.passed).map((c) => `${c.label}：${c.detail}`), ...results.filter((r) => r.passed).map((r) => r.criterion)]
}
