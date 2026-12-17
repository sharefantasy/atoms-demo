<script setup lang="ts">
// 规格卡片：目标、要点、完成标准（最醒目）、不做什么（默认折叠）。
import type { SpecCard } from '#shared/types/platform'

defineProps<{ card: SpecCard }>()
const { t } = useI18n()
const outOpen = ref(false)
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <StreamAgentSignature role="main" part="spec" />
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
    </div>
    <div class="flex flex-col gap-2 text-sm">
      <div class="flex gap-2">
        <span class="flex shrink-0 items-center gap-1 text-xs font-semibold text-muted"><UIcon name="i-lucide-target" class="size-3.5 text-dimmed" />{{ t('stream.spec.goal') }}</span>
        <span>{{ card.goal }}</span>
      </div>
      <div class="flex gap-2">
        <span class="flex shrink-0 items-center gap-1 text-xs font-semibold text-muted"><UIcon name="i-lucide-list" class="size-3.5 text-dimmed" />{{ t('stream.spec.points') }}</span>
        <span>{{ card.points.join('；') }}</span>
      </div>
      <div class="flex gap-2">
        <span class="flex shrink-0 items-center gap-1 pt-0.5 text-xs font-semibold text-muted"><UIcon name="i-lucide-list-checks" class="size-3.5 text-dimmed" />{{ t('stream.spec.criteria') }}</span>
        <ul class="min-w-0 flex-1 font-semibold">
          <li v-for="c in card.criteria" :key="c" class="flex gap-1.5 py-0.5">
            <UIcon name="i-lucide-circle" class="mt-1 size-3 shrink-0 text-dimmed" />
            <span>{{ c }}</span>
          </li>
        </ul>
      </div>
      <UCollapsible v-if="card.outOfScope.length" v-model:open="outOpen">
        <UButton
          variant="ghost"
          color="neutral"
          size="sm"
          icon="i-lucide-ban"
          trailing-icon="i-lucide-chevron-down"
          :label="t('stream.spec.outOfScope')"
          class="-ml-1 px-1 text-xs text-muted"
          :ui="{ trailingIcon: 'transition-none group-data-[state=open]:rotate-180' }"
        />
        <template #content>
          <ul class="flex flex-col gap-0.5 p-2 text-xs text-muted">
            <li v-for="o in card.outOfScope" :key="o">· {{ o }}</li>
          </ul>
        </template>
      </UCollapsible>
    </div>
  </div>
</template>

<style scoped>
.card-enter {
  animation: card-enter var(--motion-base, 160ms) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)) both;
}
@keyframes card-enter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .card-enter { animation: none; }
}
</style>
