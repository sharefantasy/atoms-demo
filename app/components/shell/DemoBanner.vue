<script setup lang="ts">
// 演示模式提示条：模型在演示模式时说明原因与接下来会发生什么；项目带演示内容而模型可用时只说明内容来源（如实）。
// 文案逐字取自《限量、限流与演示数据》§6。
import { computed } from 'vue'
import type { ModelStatus } from '#shared/types/platform'
import { useI18n } from '~/composables/useI18n'

const props = defineProps<{ reason: NonNullable<ModelStatus['reason']> | null; flush?: boolean }>()

const { t } = useI18n()

const text = computed(() => {
  switch (props.reason) {
    case 'no-key':
      return t('shell.banner.noKey')
    case 'key-invalid':
      return t('shell.banner.keyInvalid')
    case 'quota':
      return t('shell.banner.quota')
    case 'upstream':
      return t('shell.banner.upstream')
    default:
      return t('shell.demoContentNote')
  }
})
</script>

<template>
  <div
    class="flex items-start gap-3 bg-warning/10 text-sm leading-normal text-default"
    :class="flush ? 'px-4 py-2' : 'rounded-lg p-3 px-4'"
  >
    <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0 text-warning" />
    <p>
      {{ text }}
      <template v-if="reason">
        <br />
        {{ t('shell.banner.tail') }}
      </template>
    </p>
  </div>
</template>
