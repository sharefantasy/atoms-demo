<script setup lang="ts">
// 版本卡片：主色描边，Version N 最醒目；新版本进入礼貌的实时区域。
import type { VersionCard } from '#shared/types/platform'

defineProps<{ card: VersionCard }>()
const { t } = useI18n()
</script>

<template>
  <div aria-live="polite" class="card-enter rounded-lg border border-primary bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.platform') }}</span>
    </div>
    <div class="flex items-center gap-2">
      <span class="text-base font-semibold text-primary tabular-nums">Version {{ card.versionNumber }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.version.demo') }}</UBadge>
    </div>
    <p class="mt-0.5 text-sm">{{ card.title }}</p>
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
