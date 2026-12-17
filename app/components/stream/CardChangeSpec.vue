<script setup lang="ts">
// 变更规格卡片：摘要、这次改什么（编号清单）、这次要满足的标准。
import type { ChangeSpecCard } from '#shared/types/platform'

defineProps<{ card: ChangeSpecCard }>()
const { t } = useI18n()
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.spec') }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
    </div>
    <div class="flex flex-col gap-2 text-sm">
      <p>{{ card.summary }}</p>
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.changeSpec.title') }}</p>
        <ol class="mt-0.5 flex list-decimal flex-col gap-0.5 pl-5 font-semibold">
          <li v-for="c in card.changes" :key="c">{{ c }}</li>
        </ol>
      </div>
      <div>
        <p class="text-xs font-semibold text-muted">{{ t('stream.changeSpec.criteria') }}</p>
        <ul class="mt-0.5 flex flex-col gap-0.5">
          <li v-for="c in card.criteria" :key="c" class="flex gap-1.5">
            <UIcon name="i-lucide-circle" class="mt-1 size-3 shrink-0 text-dimmed" />
            <span>{{ c }}</span>
          </li>
        </ul>
      </div>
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
