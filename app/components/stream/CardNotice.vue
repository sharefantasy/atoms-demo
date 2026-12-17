<script setup lang="ts">
// 系统提示卡片：一行文字，tone 决定图标与颜色。
import type { NoticeCard } from '#shared/types/platform'

const props = defineProps<{ card: NoticeCard }>()

const tone = computed(() =>
  props.card.tone === 'info'
    ? { icon: 'i-lucide-info', cls: 'text-info' }
    : props.card.tone === 'warning'
      ? { icon: 'i-lucide-triangle-alert', cls: 'text-warning' }
      : { icon: 'i-lucide-circle-alert', cls: 'text-error' },
)
</script>

<template>
  <div class="card-enter flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted">
    <UIcon :name="tone.icon" class="size-3.5 shrink-0" :class="tone.cls" />
    <span class="min-w-0">{{ card.text }}</span>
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
