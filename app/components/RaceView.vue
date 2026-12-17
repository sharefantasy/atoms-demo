<script setup lang="ts">
// 赛马视图：同一份规格两路并排；过程与预览并排显示在候选卡片里，底部条负责选择。
// 不预先选中"更好的一路"；没通过的一路不可选。
// 计划赛马（stage='plans'）复用同一骨架：右栏是这一路的计划面板，而不是预览。
import type {
  ActivityCard,
  BuildCheckCard,
  Card,
  LaneState,
  Language,
  PlanCard,
  RaceState,
  SpecCard,
  VerificationCard,
} from '#shared/types/platform'
import PlanPanel from './PlanPanel.vue'
import PreviewFrame from './preview/PreviewFrame.vue'

const props = defineProps<{
  projectId: string
  race: RaceState
  cards: Card[]
  language: Language
}>()
const emit = defineEmits<{ stop: []; zoom: [laneId: string] }>()
const { t } = useI18n()
const actions = useProjectActions(props.projectId)
const { artifact } = useArtifactUrl(props.projectId)

const specOpen = ref(false)
const localSel = ref<string | null>(null)
const confirmOpen = ref(false)
const confirming = ref(false)

const lanes = computed(() => props.race.lanes)
const isPlans = computed(() => props.race.stage === 'plans')
const selectedId = computed(() => props.race.selectedLaneId ?? localSel.value)
const specCard = computed<SpecCard | null>(() => {
  const byId = props.cards.find(c => c.id === props.race.specCardId)
  if (byId && byId.kind === 'spec') return byId
  const fallback = props.cards.find(c => c.kind === 'spec' && !c.laneId)
  return fallback && fallback.kind === 'spec' ? fallback : null
})
const bothPassed = computed(() => lanes.value.length > 0 && lanes.value.every(l => l.status === 'passed'))
const anyBest = computed(() => lanes.value.some(l => l.best))

function laneTitle(lane: LaneState) {
  return lane.index === 0 ? t('stream.race.lane1') : t('stream.race.lane2')
}
function lanePlan(lane: LaneState): PlanCard | null {
  const c = props.cards.find(c => c.laneId === lane.id && c.kind === 'plan')
  return c && c.kind === 'plan' ? c : null
}
function canSelect(lane: LaneState) {
  return props.race.status === 'choosing' && lane.status === 'passed'
}
function onSelect(lane: LaneState) {
  if (!canSelect(lane)) return
  localSel.value = lane.id
  void actions.selectLane(lane.id)
}

type StepState = 'pending' | 'running' | 'done' | 'failed' | 'stopped'
interface LaneStep {
  key: 'plan' | 'setup' | 'code' | 'buildCheck' | 'verification' | 'acceptance'
  state: StepState
  count: string | null
}

const STEP_LABELS = {
  plan: 'stream.race.step.plan',
  setup: 'stream.race.step.setup',
  code: 'stream.race.step.code',
  buildCheck: 'stream.race.step.buildCheck',
  verification: 'stream.race.step.verification',
  acceptance: 'stream.race.step.acceptance',
} as const

const STEP_ICONS: Record<StepState, string> = {
  pending: 'i-lucide-circle',
  running: 'i-lucide-loader-circle',
  done: 'i-lucide-check',
  failed: 'i-lucide-x',
  stopped: 'i-lucide-square',
}
const STEP_COLORS: Record<StepState, string> = {
  pending: 'text-dimmed',
  running: 'text-info',
  done: 'text-success',
  failed: 'text-error',
  stopped: 'text-muted',
}

function checkCount(items: { passed: boolean }[]) {
  const total = items.length
  if (total === 0) return null
  const passed = items.filter(i => i.passed).length
  return `${passed}/${total}`
}

function laneSteps(lane: LaneState): LaneStep[] {
  // 计划赛马：这一路只有"写计划"一步，状态跟路走（计划卡在调用完成后才出现）
  if (isPlans.value) {
    const state: StepState = lane.status === 'passed' ? 'done' : lane.status === 'failed' ? 'failed' : lane.status === 'stopped' ? 'stopped' : 'running'
    return [{ key: 'plan', state, count: null }]
  }
  const laneCards = props.cards.filter(c => c.laneId === lane.id)
  const acts = laneCards.filter((c): c is ActivityCard => c.kind === 'activity')
  const bc = laneCards.find((c): c is BuildCheckCard => c.kind === 'buildCheck')
  const vc = laneCards.find((c): c is VerificationCard => c.kind === 'verification')

  const lastAct = acts.length > 1 ? acts[acts.length - 1] : undefined
  const cardState = (s: 'running' | 'done' | 'failed' | undefined): StepState =>
    s === 'running' ? 'running' : s === 'done' ? 'done' : s === 'failed' ? 'failed' : 'pending'

  let acceptance: StepState = 'pending'
  let acceptanceCount: string | null = null
  if (vc && vc.criteria.length > 0) {
    acceptance = cardState(vc.status === 'done' && vc.criteria.every(c => c.passed) ? 'done' : vc.status === 'done' ? 'failed' : vc.status)
    acceptanceCount = checkCount(vc.criteria)
  } else if (vc && vc.status === 'failed') {
    acceptance = 'failed'
  }

  const bcState = cardState(bc?.status)
  const vcState = cardState(vc?.status)
  // 构建层检查与行为层验证没跑时，验收也不会先跑：跟随前面的进度保持 pending。
  if (acceptance === 'pending' && (bcState === 'running' || vcState === 'running')) acceptance = 'pending'

  return [
    { key: 'setup', state: acts[0]?.status ?? 'pending', count: null },
    { key: 'code', state: lastAct?.status ?? 'pending', count: null },
    { key: 'buildCheck', state: bcState, count: bc && bc.status !== 'running' ? checkCount(bc.items) : null },
    { key: 'verification', state: vcState, count: vc && vc.status !== 'running' ? checkCount(vc.items) : null },
    { key: 'acceptance', state: acceptance, count: acceptanceCount },
  ]
}

const runStatus = computed(() => {
  if (props.race.status === 'racing') {
    return { icon: 'i-lucide-loader-circle', spin: true, cls: 'text-info', label: t(isPlans.value ? 'stream.race.plansRacing' : 'stream.race.racing') }
  }
  if (props.race.status === 'choosing') {
    return { icon: 'i-lucide-circle', spin: false, cls: 'text-warning', label: t('stream.race.choosing') }
  }
  return { icon: 'i-lucide-circle', spin: false, cls: 'text-error', label: t('stream.race.nonePassed') }
})

const bottomText = computed(() => {
  if (props.race.status === 'racing') return t(isPlans.value ? 'stream.race.plansWaiting' : 'stream.race.waiting')
  if (props.race.status === 'nonePassed') return t('stream.race.nonePassedHint')
  if (isPlans.value) return t('stream.race.pickPlan')
  const base = t('stream.race.pickDone')
  return bothPassed.value && !anyBest.value ? `${base} · ${t('stream.race.equal')}` : base
})

const confirmEnabled = computed(() =>
  props.race.status === 'choosing'
    && selectedId.value !== null
    && (lanes.value.find(l => l.id === selectedId.value)?.status === 'passed'),
)

async function confirmLane() {
  if (confirming.value) return
  confirming.value = true
  try {
    await actions.confirmLane()
    confirmOpen.value = false
  } finally {
    confirming.value = false
  }
}

async function dismissRace() {
  await actions.dismissRace()
}
</script>

<template>
  <section class="flex h-full min-h-0 flex-col gap-3 p-4">
    <!-- 规格行：可展开看要点与完成标准 -->
    <UCollapsible v-if="specCard" v-model:open="specOpen" class="group flex-none">
      <UButton
        variant="ghost"
        color="neutral"
        size="sm"
        trailing-icon="i-lucide-chevron-down"
        class="-ml-1 h-auto w-full justify-start px-1 py-1 text-sm font-normal text-muted"
        :ui="{ trailingIcon: 'transition-none group-data-[state=open]:rotate-180' }"
      >
        <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-dimmed" />
        <span class="shrink-0">{{ t('stream.race.sameSpec') }}</span>
        <span class="truncate font-medium text-default">{{ specCard.title }}</span>
        <span class="ml-auto inline-flex shrink-0 items-center gap-1 text-xs">
          {{ specOpen ? t('stream.race.collapse') : t('stream.race.expand') }}
        </span>
      </UButton>
      <template #content>
        <div class="mt-1 flex flex-col gap-1 rounded-lg bg-muted p-3 text-xs text-muted">
          <p><span class="font-semibold">{{ t('stream.spec.goal') }}</span> {{ specCard.goal }}</p>
          <p><span class="font-semibold">{{ t('stream.spec.points') }}</span> {{ specCard.points.join('；') }}</p>
          <ul class="flex flex-col gap-0.5">
            <li v-for="c in specCard.criteria" :key="c" class="flex gap-1.5">
              <UIcon name="i-lucide-circle" class="mt-0.5 size-3 shrink-0 text-dimmed" />{{ c }}
            </li>
          </ul>
        </div>
      </template>
    </UCollapsible>

    <!-- 运行状态 + 停止 -->
    <div class="flex flex-none items-center gap-2 text-sm font-medium" :class="runStatus.cls">
      <UIcon :name="runStatus.icon" class="size-4 shrink-0" :class="runStatus.spin ? 'animate-spin motion-reduce:animate-none' : ''" />
      <span>{{ runStatus.label }}</span>
      <UButton
        v-if="race.status === 'racing'"
        class="ml-auto max-lg:min-h-11"
        variant="outline"
        color="primary"
        size="lg"
        icon="i-lucide-square"
        :label="t('stream.composer.stop')"
        @click="emit('stop')"
      />
    </div>

    <!-- 候选卡片：桌面并排，窄屏堆叠并整体滚动 -->
    <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-2 lg:overflow-hidden">
      <label v-for="lane in lanes" :key="lane.id" class="block">
        <input
          type="radio"
          name="race-lane"
          class="peer sr-only"
          :value="lane.id"
          :checked="selectedId === lane.id"
          :disabled="!canSelect(lane)"
          @change="onSelect(lane)"
        >
        <div
          class="flex h-full min-h-[420px] flex-col overflow-hidden rounded-lg border bg-elevated"
          :class="[
            selectedId === lane.id ? 'border-primary ring-1 ring-primary' : 'border-default',
            canSelect(lane) ? '' : 'cursor-not-allowed',
            race.status === 'choosing' && lane.status !== 'passed' ? 'opacity-60' : '',
            'peer-focus-visible:ring-2 peer-focus-visible:ring-primary',
          ]"
        >
          <!-- 头部：单选点 · 第 N 路 · 标记 · 放大 -->
          <div class="flex flex-none items-center gap-2 border-b border-default p-3 text-sm font-semibold">
            <span aria-hidden="true" class="grid size-[18px] shrink-0 place-items-center rounded-full border" :class="selectedId === lane.id ? 'border-primary' : 'border-(--ui-text-dimmed)'">
              <span class="size-2 rounded-full" :class="selectedId === lane.id ? 'bg-primary' : 'bg-transparent'" />
            </span>
            <span>{{ laneTitle(lane) }}</span>
            <UBadge class="rounded-2xl" v-if="lane.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
            <UBadge class="rounded-2xl" v-if="lane.best" variant="outline" color="primary" size="md">{{ t('stream.race.best') }}</UBadge>
            <UBadge class="rounded-2xl" v-if="lane.status === 'failed'" variant="outline" color="error" size="md">{{ t('stream.race.failedCount', { n: lane.failedCount }) }}</UBadge>
            <UButton
              v-if="!isPlans"
              class="ml-auto"
              variant="ghost"
              color="neutral"
              square
              size="sm"
              icon="i-lucide-maximize-2"
              :aria-label="t('stream.race.zoom')"
              @click="emit('zoom', lane.id)"
            />
          </div>

          <!-- 身体：左过程 · 右预览；计划赛马只有"写计划"一步，过程横排在顶上，计划面板占满卡片宽度 -->
          <div
            class="grid min-h-0 flex-1 grid-cols-1"
            :class="isPlans ? 'grid-rows-[auto_minmax(0,1fr)]' : 'max-lg:grid-rows-[auto_200px] lg:grid-cols-2'"
          >
            <div
              class="flex min-h-0 gap-2 overflow-y-auto border-default p-3"
              :class="isPlans ? 'flex-row flex-wrap items-center border-b' : 'flex-col max-lg:border-b lg:border-r'"
            >
              <div v-for="step in laneSteps(lane)" :key="step.key" class="flex items-center gap-2 text-sm">
                <UIcon
                  :name="STEP_ICONS[step.state]"
                  class="size-4 shrink-0"
                  :class="[STEP_COLORS[step.state], step.state === 'running' ? 'animate-spin motion-reduce:animate-none' : '']"
                />
                <span :class="step.state === 'pending' ? 'text-muted' : ''">{{ t(STEP_LABELS[step.key]) }}</span>
                <span v-if="step.count" class="ml-auto text-xs text-muted tabular-nums">{{ step.count }}</span>
              </div>
            </div>
            <div class="flex min-h-0 items-center justify-center p-3">
              <PlanPanel
                v-if="isPlans && lanePlan(lane)"
                :plan="lanePlan(lane)"
                :spec="null"
                :question="null"
                :language="language"
                class="h-full w-full"
              />
              <PreviewFrame
                v-else-if="lane.artifactRef"
                :project-id="projectId"
                :src="artifact(lane.artifactRef)"
                :title="laneTitle(lane)"
                class="h-full w-full"
              />
              <div v-else class="size-full rounded-lg bg-default" aria-hidden="true" />
            </div>
          </div>
        </div>
      </label>
    </div>

    <!-- 底部条 -->
    <div class="flex flex-none items-center justify-between gap-4 rounded-lg border border-default bg-elevated px-4 py-3">
      <p class="text-sm text-muted">{{ bottomText }}</p>
      <UButton
        v-if="race.status !== 'nonePassed'"
        color="primary"
        size="lg"
        :label="t('stream.race.confirmBtn')"
        :disabled="race.status === 'racing' || !confirmEnabled"
        class="max-lg:min-h-11"
        @click="confirmOpen = true"
      />
      <UButton
        v-else
        variant="outline"
        color="neutral"
        size="lg"
        :label="t('stream.race.back')"
        class="max-lg:min-h-11"
        @click="dismissRace"
      />
    </div>

    <!-- 确认框：另一路（或另一份计划）的去向写清楚，取消在前 -->
    <UModal v-model:open="confirmOpen" :title="t('stream.race.confirmTitle')" :description="t(isPlans ? 'stream.race.confirmBodyPlans' : 'stream.race.confirmBody')">
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="outline" color="neutral" size="lg" :label="t('stream.common.cancel')" class="max-lg:min-h-11" @click="confirmOpen = false" />
          <UButton color="primary" size="lg" :label="t('stream.common.confirm')" :loading="confirming" :disabled="confirming" class="max-lg:min-h-11" @click="confirmLane" />
        </div>
      </template>
    </UModal>
  </section>
</template>
