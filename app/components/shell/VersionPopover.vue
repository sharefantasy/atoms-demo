<script setup lang="ts">
// 版本入口：顶栏的"版本"按钮，点开是浮层。每行可导出；历史版可恢复（version-restore / export PRD §2.2）。
import { computed } from 'vue'
import { useI18n } from '~/composables/useI18n'
import { useTimeText } from '~/composables/useTimeText'
import type { Version } from '#shared/types/platform'

const props = defineProps<{
  versions: Version[]
  /** 当前版本 id；列表里标"当前"。 */
  currentVersionId: string | null
  /** 运行或排队中：恢复禁用并说明原因（VR-4，与输入卡片同一份判定）。 */
  busy?: boolean
}>()

const emit = defineEmits<{
  select: [version: Version]
  restore: [version: Version]
  export: [version: Version]
}>()

const { t } = useI18n()
const timeOf = useTimeText()

const ordered = computed(() => [...props.versions].sort((a, b) => b.number - a.number))
</script>

<template>
  <UPopover :content="{ side: 'bottom', align: 'end' }">
    <UButton variant="outline" color="neutral" size="md" icon="i-lucide-layers" :aria-label="t('shell.versions')" :disabled="versions.length === 0">
      <span class="max-lg:hidden">{{ t('shell.versions') }}</span>
    </UButton>

    <template #content>
      <div class="flex w-80 flex-col p-2">
        <div v-for="version in ordered" :key="version.id" class="flex items-center gap-1">
          <UButton
            variant="ghost"
            color="neutral"
            size="md"
            class="min-w-0 grow justify-start px-2"
            :class="version.id === currentVersionId ? 'bg-accented' : ''"
            @click="emit('select', version)"
          >
            <span class="font-semibold tabular-nums">Version {{ version.number }}</span>
            <UBadge v-if="version.id === currentVersionId" variant="outline" size="sm" color="primary">
              {{ t('shell.current') }}
            </UBadge>
            <span v-if="version.restoredFrom" class="truncate text-xs text-muted">
              {{ t('shell.restoredFrom', { n: version.restoredFrom }) }}
            </span>
            <span class="ms-auto shrink-0 text-xs" :class="version.id === currentVersionId ? 'text-toned' : 'text-muted'">
              {{ timeOf(version.createdAt) }}
            </span>
          </UButton>
          <UButton
            variant="ghost"
            color="neutral"
            size="xs"
            icon="i-lucide-download"
            :title="t('shell.export')"
            :aria-label="t('shell.export')"
            @click="emit('export', version)"
          />
          <UButton
            v-if="version.id !== currentVersionId"
            variant="ghost"
            color="neutral"
            size="xs"
            icon="i-lucide-rotate-ccw"
            :disabled="busy"
            :title="busy ? t('shell.restoreBusy') : t('shell.restore')"
            :aria-label="t('shell.restore')"
            @click="emit('restore', version)"
          />
        </div>
        <p v-if="busy" class="px-2 pt-1 text-xs text-muted">{{ t('shell.restoreBusy') }}</p>
      </div>
    </template>
  </UPopover>
</template>
