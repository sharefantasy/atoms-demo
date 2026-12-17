<script setup lang="ts">
// 顶栏的模型状态一行：可用 / 正在检测（转圈）/ 不可用 · 演示模式；只显示类别，不显示任何 Key 的信息。
import { computed } from 'vue'
import { useI18n } from '~/composables/useI18n'
import { useModelStatus } from '~/composables/useModelStatus'

const { t } = useI18n()
const { status } = useModelStatus()

const look = computed(() => {
  switch (status.value.status) {
    case 'ready':
      return { icon: 'i-lucide-circle-check', cls: 'text-success', text: t('shell.modelReady'), spin: false }
    case 'checking':
      return { icon: 'i-lucide-loader-circle', cls: 'text-info', text: t('shell.modelChecking'), spin: true }
    default:
      return { icon: 'i-lucide-triangle-alert', cls: 'text-warning', text: t('shell.modelDemo'), spin: false }
  }
})
</script>

<template>
  <span
    class="inline-flex items-center gap-1.5 text-sm font-medium"
    :class="look.cls"
    role="status"
    aria-live="polite"
  >
    <UIcon :name="look.icon" class="size-4 shrink-0" :class="{ 'animate-spin': look.spin }" />
    <span class="whitespace-nowrap">{{ look.text }}</span>
  </span>
</template>
