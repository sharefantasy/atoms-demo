<script setup lang="ts">
// 队列条：队列不空时列出每条排队消息（前 20 个字）与删除按钮。
import type { QueueItem } from '#shared/types/platform'

const props = defineProps<{ projectId: string; items: QueueItem[] }>()
const emit = defineEmits<{ remove: [itemId: string] }>()
const { t } = useI18n()
const actions = useProjectActions(props.projectId)

function preview(text: string) {
  return text.length > 20 ? `${text.slice(0, 20)}…` : text
}

async function removeQueued(itemId: string) {
  emit('remove', itemId)
  await actions.removeQueued(itemId)
}
</script>

<template>
  <div v-if="items.length" class="flex flex-col gap-1 px-4 pb-1" role="list" data-test="queue-strip">
    <div
      v-for="(item, i) in items"
      :key="item.id"
      role="listitem"
      class="flex min-h-11 items-center gap-2 rounded-sm bg-muted px-3 py-1.5 text-xs"
    >
      <UIcon name="i-lucide-clock" class="size-3.5 shrink-0 text-muted" />
      <span class="shrink-0 font-medium text-muted tabular-nums">{{ t('stream.queue.position', { n: i + 1 }) }}</span>
      <span class="min-w-0 truncate text-default">{{ preview(item.text) }}</span>
      <UButton
        class="ml-auto max-lg:min-h-11 max-lg:min-w-11"
        variant="ghost"
        color="neutral"
        square
        size="sm"
        icon="i-lucide-trash-2"
        :aria-label="t('stream.queue.remove')"
        @click="removeQueued(item.id)"
      />
    </div>
  </div>
</template>
