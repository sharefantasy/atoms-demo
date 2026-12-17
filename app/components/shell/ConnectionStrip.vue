<script setup lang="ts">
// 连接状态条：连接中断时出现在过程区顶部（§4.7）。
import { useI18n } from '~/composables/useI18n'

const { t } = useI18n()
</script>

<template>
  <div
    class="flex items-start gap-2 border-b border-border bg-error/10 px-4 py-2 text-xs text-default"
    role="status"
    aria-live="polite"
  >
    <UIcon name="i-lucide-unplug" class="mt-0.5 size-4 shrink-0 text-error" />
    <p>{{ t('shell.connectionLost') }}</p>
  </div>
</template>
