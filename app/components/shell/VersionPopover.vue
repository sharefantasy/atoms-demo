<script setup lang="ts">
// 版本入口：顶栏的"版本"按钮，点开是浮层；没有版本时禁用。列表里没有恢复按钮（P2 没做之前不出现）。
import { computed } from 'vue'
import { useI18n } from '~/composables/useI18n'
import { useTimeText } from '~/composables/useTimeText'
import type { Version } from '#shared/types/platform'

const props = defineProps<{
  versions: Version[]
  /** 当前版本 id；列表里标"当前"。 */
  currentVersionId: string | null
}>()

const emit = defineEmits<{ select: [version: Version] }>()

const { t } = useI18n()
const timeOf = useTimeText()

const ordered = computed(() => [...props.versions].sort((a, b) => b.number - a.number))
</script>

<template>
  <UPopover :content="{ side: 'bottom', align: 'end' }">
    <UButton variant="outline" color="neutral" size="md" icon="i-lucide-layers" :disabled="versions.length === 0">
      <span class="max-lg:hidden">{{ t('shell.versions') }}</span>
    </UButton>

    <template #content>
      <div class="flex w-80 flex-col p-2">
        <UButton
          v-for="version in ordered"
          :key="version.id"
          variant="ghost"
          color="neutral"
          size="md"
          class="justify-start px-2"
          :class="version.id === currentVersionId ? 'bg-accented' : ''"
          @click="emit('select', version)"
        >
          <span class="font-semibold tabular-nums">Version {{ version.number }}</span>
          <UBadge v-if="version.id === currentVersionId" variant="outline" size="sm" color="primary">
            {{ t('shell.current') }}
          </UBadge>
          <span class="ms-auto text-xs" :class="version.id === currentVersionId ? 'text-toned' : 'text-muted'">
            {{ timeOf(version.createdAt) }}
          </span>
        </UButton>
      </div>
    </template>
  </UPopover>
</template>
