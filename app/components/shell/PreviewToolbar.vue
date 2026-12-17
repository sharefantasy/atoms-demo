<script setup lang="ts">
// 预览工具栏：48px。三种样子——版本标签（Version N / 占位）、草稿丝带（警告色）、历史丝带（主色）；右端是刷新。
import { useI18n } from '~/composables/useI18n'

defineProps<{
  /** 当前显示的版本号；null 表示还没有版本（占位）。 */
  versionNumber: number | null
  /** 来源是演示数据时显示"演示数据"标记。 */
  demo: boolean
  ribbon: 'none' | 'draft' | 'history'
  /** 丝带里的历史版本号。 */
  ribbonVersionNumber?: number
}>()

const emit = defineEmits<{ 'back-to-current': []; reload: [] }>()

const { t } = useI18n()
</script>

<template>
  <!-- 草稿丝带：横贯的警告色（§4.6） -->
  <div
    v-if="ribbon === 'draft'"
    class="flex h-12 shrink-0 items-center gap-2 bg-warning px-4 text-sm font-medium text-inverted"
  >
    <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0" />
    <span>{{ t('shell.draftPreview') }}</span>
    <span class="grow" />
    <UButton
      variant="ghost"
      color="neutral"
      size="sm"
      class="text-inverted hover:bg-inverted/10 hover:text-inverted"
      :label="t('shell.backToCurrent')"
      @click="emit('back-to-current')"
    />
  </div>

  <!-- 历史版本丝带：主色 -->
  <div
    v-else-if="ribbon === 'history' && ribbonVersionNumber"
    class="flex h-12 shrink-0 items-center gap-2 bg-primary px-4 text-sm font-medium text-inverted"
  >
    <UIcon name="i-lucide-history" class="size-4 shrink-0" />
    <span class="tabular-nums">{{ t('shell.viewingVersion', { n: ribbonVersionNumber }) }}</span>
    <span class="grow" />
    <UButton
      variant="ghost"
      color="neutral"
      size="sm"
      class="text-inverted hover:bg-inverted/10 hover:text-inverted"
      :label="t('shell.backToLatest')"
      @click="emit('back-to-current')"
    />
  </div>

  <!-- 默认工具栏：版本标签 + 来源标记 + 刷新 -->
  <div v-else class="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 text-sm">
    <span v-if="versionNumber !== null" class="font-semibold tabular-nums">Version {{ versionNumber }}</span>
    <span v-else class="text-muted">Version —</span>
    <UBadge v-if="demo && versionNumber !== null" variant="outline" size="md" color="warning">
      {{ t('shell.demoData') }}
    </UBadge>
    <span class="grow" />
    <UButton
      variant="ghost"
      color="neutral"
      size="sm"
      icon="i-lucide-rotate-ccw"
      :aria-label="t('shell.reload')"
      :disabled="versionNumber === null"
      @click="emit('reload')"
    />
  </div>
</template>
