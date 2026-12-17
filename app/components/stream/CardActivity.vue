<script setup lang="ts">
// 活动卡片：标题 + 状态（进行中/完成/失败/已停止）+ 可折叠的细节。
import type { ActivityCard } from '#shared/types/platform'

const props = defineProps<{ card: ActivityCard }>()
const { t } = useI18n()

const statusText = computed(() =>
  props.card.status === 'running' ? t('stream.status.running')
    : props.card.status === 'done' ? t('stream.status.done')
      : props.card.status === 'failed' ? t('stream.status.failed')
        : t('stream.status.stopped'),
)
const statusIcon = computed(() =>
  props.card.status === 'running' ? 'i-lucide-loader-circle'
    : props.card.status === 'done' ? 'i-lucide-check'
      : props.card.status === 'failed' ? 'i-lucide-x'
        : 'i-lucide-square',
)
const statusClass = computed(() =>
  props.card.status === 'running' ? 'text-info'
    : props.card.status === 'done' ? 'text-success'
      : props.card.status === 'failed' ? 'text-error'
        : 'text-muted',
)
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.engineer') }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium" :class="statusClass">
        <UIcon :key="card.status" :name="statusIcon" class="xfade size-3.5 shrink-0" :class="card.status === 'running' ? 'animate-spin motion-reduce:animate-none' : ''" />{{ statusText }}
      </span>
    </div>
    <p class="text-sm">{{ card.title }}</p>

    <UCollapsible v-if="card.items.length" class="group">
      <UButton
        variant="ghost" color="neutral" size="sm"
        trailing-icon="i-lucide-chevron-down"
        :label="t('stream.activity.detail')"
        class="-ml-1 px-1 text-xs text-muted"
        :ui="{ trailingIcon: 'transition-none group-data-[state=open]:rotate-180' }"
      />
      <template #content>
        <div class="mt-1 flex flex-col gap-0.5 border-l-2 border-accented pl-3 text-xs text-muted">
          <div v-for="it in card.items" :key="it">{{ it }}</div>
        </div>
      </template>
    </UCollapsible>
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
