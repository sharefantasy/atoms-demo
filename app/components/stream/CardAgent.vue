<script setup lang="ts">
// 团队研讨的一次发言（ADR-0023）：简报、意见、汇总各一种。头像与分工徽标是身份（强调色），
// 考虑与说明性图标用次要文字色，状态单独一行；颜色不是唯一的信号，每种状态同时有文字与图标。
// 不属于当前运行的"进行中"卡片按已停止显示：那是刷新或重启之后留下的。
import type { AgentCard, DispositionVerdict } from '#shared/types/platform'
import { TEAM_NAMES } from '#shared/team'

const props = defineProps<{ card: AgentCard; currentRunId: string | null; connectionLost: boolean }>()
const { t } = useI18n()

// 正在进行 = 卡片属于当前这次运行；不属于的"进行中"卡片是刷新或重启之后留下的，按已停止显示。
// 正在进行的卡片上：重试 → 排队 → 进行中，谁在前显示谁（团队研讨架构设计 §7.2）
const active = computed(() => props.card.status === 'running' && props.card.runId === props.currentRunId)
const queued = computed(() => props.card.status === 'queued' || (active.value && props.card.queuePosition !== null))
const stateKey = computed(() =>
  active.value && props.card.retry ? 'retry' : queued.value ? 'queued' : props.card.status === 'running' && !active.value ? 'stopped' : props.card.status,
)
const retry = computed(() => (stateKey.value === 'retry' ? props.card.retry : null))

// 重试倒计时用的一秒一格的时钟：只在重试期间走
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
watch(retry, (value) => {
  if (clock) clearInterval(clock)
  clock = undefined
  now.value = Date.now()
  if (value) clock = setInterval(() => (now.value = Date.now()), 1000)
}, { immediate: true })
onBeforeUnmount(() => {
  if (clock) clearInterval(clock)
})

const statusText = computed(() => {
  if (stateKey.value === 'retry' && retry.value) {
    const seconds = Math.max(0, Math.ceil((new Date(retry.value.nextAt).getTime() - now.value) / 1000))
    return t('shell.retry', { n: retry.value.attempt, max: retry.value.max, s: seconds })
  }
  if (stateKey.value === 'queued') return t('stream.queue.position', { n: props.card.queuePosition ?? 0 })
  // 等模型的时候写"思考中"；演示模式没有模型，写"进行中"
  if (stateKey.value === 'running') return t(props.card.source === 'demo' ? 'stream.agent.working' : 'stream.agent.thinking')
  return t(`stream.status.${stateKey.value}`)
})

// 实时思路：只在进行中的卡片上显示；排队与重试时不显示，连接中断时也不显示（免得停在一段过期的文字上）
const thoughtLine = computed<string | null>(() => {
  const thought = props.card.thought
  if (!thought || stateKey.value !== 'running' || props.connectionLost) return null
  if (thought.phase === 'writing') return t('stream.agent.writing', { n: thought.chars })
  return thought.tail ? t('stream.agent.thought', { tail: thought.tail }) : null
})
const statusIcon = computed(() =>
  stateKey.value === 'retry'
    ? 'i-lucide-refresh-cw'
    : stateKey.value === 'running'
      ? 'i-lucide-loader-circle'
      : stateKey.value === 'done'
        ? 'i-lucide-check'
        : stateKey.value === 'failed'
          ? 'i-lucide-x'
          : stateKey.value === 'queued'
            ? 'i-lucide-clock'
            : 'i-lucide-square',
)
const statusClass = computed(() =>
  stateKey.value === 'retry'
    ? 'text-warning'
    : stateKey.value === 'running'
      ? 'text-info'
      : stateKey.value === 'done'
        ? 'text-success'
        : stateKey.value === 'failed'
          ? 'text-error'
          : stateKey.value === 'queued'
            ? 'text-warning'
            : 'text-muted',
)

const PART_ICONS: Record<AgentCard['part'], string> = {
  brief: 'i-lucide-notebook-pen',
  perspective: 'i-lucide-quote',
  assembly: 'i-lucide-merge',
}
const VERDICT_ICONS: Record<DispositionVerdict, string> = {
  adopted: 'i-lucide-check',
  partial: 'i-lucide-circle-dashed',
  outOfScope: 'i-lucide-ban',
  rejected: 'i-lucide-minus',
}
const VERDICT_CLASSES: Record<DispositionVerdict, string> = {
  adopted: 'text-success',
  partial: 'text-default',
  outOfScope: 'text-muted',
  rejected: 'text-muted',
}
const who = computed(() => `${TEAM_NAMES[props.card.role]} · ${t(`stream.team.${props.card.role}`)}`)
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3" role="group" :aria-label="`${who} · ${t(`stream.agent.part.${card.part}`)}`">
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <span class="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
        <StreamAgentAvatar :role="card.role" :active="active" />
        <span>{{ who }}</span>
      </span>
      <UBadge
        class="rounded-2xl"
        :icon="PART_ICONS[card.part]"
        variant="outline"
        color="primary"
        size="md"
        :label="t(`stream.agent.part.${card.part}`)"
      />
      <UBadge v-if="card.source === 'demo'" class="rounded-2xl" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium tabular-nums" :class="statusClass">
        <UIcon
          :key="stateKey"
          :name="statusIcon"
          class="xfade size-3.5 shrink-0"
          :class="stateKey === 'running' ? 'animate-spin motion-reduce:animate-none' : ''"
        />{{ statusText }}
      </span>
    </div>

    <!-- 思路行：出现与换阶段（思考 → 写出）时淡入；字数在变的时候不动，免得每半秒闪一次 -->
    <p v-if="thoughtLine" class="mb-2 flex items-start gap-1.5 text-xs leading-relaxed text-info" aria-hidden="true">
      <UIcon name="i-lucide-brain" class="mt-0.5 size-3.5 shrink-0" />
      <span :key="card.thought?.phase ?? 'reasoning'" class="xfade line-clamp-2 min-w-0 break-words">{{ thoughtLine }}</span>
    </p>

    <div v-if="card.part === 'brief'" class="flex flex-col gap-2 text-sm">
      <p v-if="card.text">{{ card.text }}</p>
      <div v-if="card.status === 'done' && card.invited?.length" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span class="inline-flex items-center gap-1">
          <UIcon name="i-lucide-at-sign" class="size-3.5 shrink-0 text-dimmed" />{{ t('stream.agent.asking') }}
        </span>
        <span v-for="role in card.invited" :key="role" class="inline-flex items-center gap-1 text-default">
          <StreamAgentAvatar :role="role" size="sm" />{{ TEAM_NAMES[role] }}
        </span>
      </div>
    </div>

    <div v-else-if="card.part === 'perspective'" class="flex flex-col gap-2 text-sm">
      <p v-if="card.text">{{ card.text }}</p>
      <div v-if="card.note" class="flex items-start gap-1.5 rounded-md border border-muted p-2 text-xs leading-relaxed text-muted">
        <UIcon name="i-lucide-lightbulb" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
        <span>{{ card.note }}</span>
      </div>
    </div>

    <div v-else class="flex flex-col gap-2 text-sm">
      <p v-if="card.text">{{ card.text }}</p>
      <p v-else-if="card.status === 'done'" class="text-xs text-muted">{{ t('stream.agent.noAssembly') }}</p>
      <ul v-if="card.dispositions?.length" class="flex flex-col gap-1.5">
        <li
          v-for="d in card.dispositions"
          :key="d.role"
          class="grid grid-cols-[7rem_1fr] items-start gap-2 text-xs leading-relaxed"
        >
          <span class="inline-flex items-center gap-1.5 text-default">
            <StreamAgentAvatar :role="d.role" size="sm" />{{ TEAM_NAMES[d.role] }}
          </span>
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="inline-flex flex-wrap items-center gap-1 font-medium" :class="VERDICT_CLASSES[d.verdict]">
              <UIcon :name="VERDICT_ICONS[d.verdict]" class="size-3.5 shrink-0" />
              <span>{{ t(`stream.agent.verdict.${d.verdict}`) }}</span>
              <template v-if="d.into">
                <UIcon name="i-lucide-arrow-right" class="ml-0.5 size-3.5 shrink-0 text-dimmed" />
                <span class="font-normal text-default">{{ d.into }}</span>
              </template>
            </span>
            <span v-if="d.reason" class="text-muted">{{ d.reason }}</span>
          </span>
        </li>
      </ul>
      <p v-else-if="card.status === 'done'" class="text-xs text-muted">{{ t('stream.agent.noDispositions') }}</p>
      <p v-if="card.status === 'done'" class="flex items-start gap-1.5 border-t border-muted pt-2 text-xs leading-relaxed text-muted">
        <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
        <span>{{ t(card.source === 'demo' ? 'stream.agent.demoFoot' : 'stream.agent.foot') }}</span>
      </p>
    </div>
  </div>
</template>

<style scoped>
.card-enter {
  animation: card-enter var(--motion-base, 160ms) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)) both;
}
.xfade {
  animation: xfade var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)) both;
}
@keyframes card-enter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@keyframes xfade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .card-enter, .xfade { animation: none; }
}
</style>
