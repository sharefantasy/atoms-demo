<script setup lang="ts">
// 回答卡片：回答正文 + 固定的一句说明。
import type { AnswerCard } from '#shared/types/platform'

defineProps<{ card: AnswerCard }>()
const { t } = useI18n()
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.answer') }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
    </div>
    <p class="text-sm">{{ card.text }}</p>
    <p class="mt-2 text-xs text-muted">{{ t('stream.answer.note') }}</p>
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
