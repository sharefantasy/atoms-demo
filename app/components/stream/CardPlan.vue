<script setup lang="ts">
// 计划卡片：批准与拒绝的唯一入口；连接中断时按钮禁用并写明原因。
import type { PlanCard } from '#shared/types/platform'

const props = defineProps<{ card: PlanCard; projectId: string; connectionLost: boolean }>()
const { t } = useI18n()
const actions = useProjectActions(props.projectId)

const busy = ref(false)

const statusLabel = computed(() =>
  props.card.status === 'waiting'
    ? t('stream.plan.waiting')
    : props.card.status === 'approved'
      ? t('stream.plan.approved')
      : t('stream.plan.declined'),
)
const statusClass = computed(() =>
  props.card.status === 'waiting' ? 'text-warning' : props.card.status === 'approved' ? 'text-success' : 'text-muted',
)

async function decide(decision: 'approve' | 'decline') {
  if (busy.value || props.card.status !== 'waiting') return
  busy.value = true
  try {
    await actions.decide(props.card.id, decision)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <StreamAgentSignature role="main" part="plan" />
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium" :class="statusClass">
        <UIcon
          :name="card.status === 'waiting' ? 'i-lucide-clock' : card.status === 'approved' ? 'i-lucide-check' : 'i-lucide-circle-alert'"
          class="xfade size-3.5 shrink-0"
        />{{ statusLabel }}
      </span>
    </div>

    <div class="flex flex-col gap-2 text-sm">
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.plan.overview') }}</p>
        <p class="mt-0.5">{{ card.summary }}</p>
      </div>
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.plan.steps') }}</p>
        <ol class="mt-0.5 flex list-decimal flex-col gap-0.5 pl-5">
          <li v-for="s in card.steps" :key="s.title">
            {{ s.title }}<span v-if="s.detail" class="text-xs text-muted"> · {{ s.detail }}</span>
          </li>
        </ol>
      </div>
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.plan.decisions') }}</p>
        <div class="mt-0.5 grid grid-cols-[minmax(120px,160px)_1fr] gap-x-4 gap-y-1">
          <template v-for="d in card.decisions" :key="d.title">
            <span class="font-medium">{{ d.title }}</span>
            <span class="text-xs text-muted">{{ d.reason }}</span>
          </template>
        </div>
      </div>
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.plan.verification') }}</p>
        <ul class="mt-0.5 flex flex-col gap-0.5">
          <li v-for="v in card.verification" :key="v.criterion">
            {{ v.criterion }}<span v-if="v.how" class="text-xs text-muted"> · {{ v.how }}</span>
          </li>
        </ul>
      </div>
    </div>

    <!-- 批准与拒绝只在主对话的计划卡上；赛马里带 laneId 的计划卡由赛马视图负责选择 -->
    <template v-if="card.status === 'waiting' && !card.laneId">
      <p v-if="connectionLost" class="mt-3 flex items-center gap-1.5 text-xs text-warning">
        <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" />{{ t('stream.plan.reconnecting') }}
      </p>
      <div class="mt-3 flex items-center justify-end gap-2">
        <UButton
          variant="outline" color="neutral" size="lg"
          :label="t('stream.plan.decline')" :disabled="busy || connectionLost"
          class="max-lg:min-h-11"
          @click="decide('decline')"
        />
        <UButton
          color="primary" size="lg"
          :label="t('stream.plan.approve')" :disabled="busy || connectionLost"
          class="max-lg:min-h-11"
          @click="decide('approve')"
        />
      </div>
    </template>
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
