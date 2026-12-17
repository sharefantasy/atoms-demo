<script setup lang="ts">
// 收尾汇报卡片：固定三段——改了什么 / 已验证 / 未验证与建议下一步。
import type { ReportCard } from '#shared/types/platform'

defineProps<{ card: ReportCard }>()
const { t } = useI18n()
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.platform') }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
    </div>
    <p class="text-sm font-semibold">{{ t('stream.report.title') }}</p>
    <p v-if="card.source === 'demo'" class="mt-1 text-xs text-warning">{{ t('stream.report.demoLine') }}</p>

    <div class="mt-2 flex flex-col gap-2">
      <div>
        <p class="text-sm font-semibold">{{ t('stream.report.changed') }}</p>
        <ol class="mt-0.5 list-decimal pl-5 text-xs text-muted">
          <li v-for="c in card.changed" :key="c">{{ c }}</li>
        </ol>
      </div>
      <div>
        <p class="text-sm font-semibold">{{ t('stream.report.verified') }}</p>
        <ol class="mt-0.5 list-decimal pl-5 text-xs text-muted">
          <li v-for="v in card.verified" :key="v" class="flex items-center gap-1">
            <UIcon name="i-lucide-check" class="size-3 shrink-0 text-success" />{{ v }}
          </li>
        </ol>
      </div>
      <div>
        <p class="text-sm font-semibold">{{ t('stream.report.unverified') }}</p>
        <ol class="mt-0.5 list-decimal pl-5 text-xs text-muted">
          <li v-for="u in card.unverified" :key="u">{{ u }}</li>
        </ol>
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
