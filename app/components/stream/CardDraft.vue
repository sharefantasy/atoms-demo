<script setup lang="ts">
// 草稿卡片：原因、停在第几步、未通过项；操作只有看预览、从草稿继续、丢弃。
import type { DraftCard } from '#shared/types/platform'

const props = defineProps<{ card: DraftCard; projectId: string }>()
const emit = defineEmits<{ 'preview-draft': [draftId: string]; 'back-to-current': [] }>()
const { t } = useI18n()
const actions = useProjectActions(props.projectId)

const previewing = ref(false)
const discardOpen = ref(false)
const busy = ref(false)

const reasonText = computed(() => t(`stream.draft.reason.${props.card.reason}`))
const stateText = computed(() =>
  props.card.status === 'continuable' ? t('stream.draft.state.continuable')
    : props.card.status === 'viewOnly' ? t('stream.draft.state.viewOnly')
      : props.card.status === 'discarded' ? t('stream.draft.state.discarded')
        : t('stream.draft.state.continued'),
)
const stateClass = computed(() =>
  props.card.status === 'continuable' ? 'text-warning'
    : props.card.status === 'continued' ? 'text-success'
      : 'text-muted',
)

function preview() {
  previewing.value = true
  emit('preview-draft', props.card.draftId)
}
function backToCurrent() {
  previewing.value = false
  emit('back-to-current')
}

async function continueDraft() {
  if (busy.value) return
  busy.value = true
  try {
    await actions.continueDraft(props.card.draftId)
  } finally {
    busy.value = false
  }
}

async function discard() {
  if (busy.value) return
  busy.value = true
  try {
    await actions.discardDraft(props.card.draftId)
    discardOpen.value = false
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div aria-live="polite" class="card-enter rounded-lg border border-default bg-elevated p-3" :class="card.status === 'discarded' ? 'opacity-60' : ''">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.platform') }}</span>
      <UBadge class="rounded-2xl" variant="outline" color="warning" size="md">{{ t('stream.draft.badge') }}</UBadge>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium" :class="stateClass">{{ stateText }}</span>
    </div>
    <p class="text-sm">{{ reasonText }} · {{ t('stream.draft.stoppedAt', { n: card.stoppedAtStep }) }}</p>

    <UCollapsible v-if="card.failedItems.length" class="group">
      <UButton
        variant="ghost" color="neutral" size="sm"
        trailing-icon="i-lucide-chevron-down"
        :label="t('stream.draft.failedItems')"
        class="-ml-1 px-1 text-xs text-muted"
        :ui="{ trailingIcon: 'transition-none group-data-[state=open]:rotate-180' }"
      />
      <template #content>
        <div class="mt-1 flex flex-col gap-0.5 border-l-2 border-error pl-3 text-xs text-muted">
          <div v-for="f in card.failedItems" :key="f">{{ f }}</div>
        </div>
      </template>
    </UCollapsible>

    <div
      v-if="card.status === 'continuable' || card.status === 'viewOnly' || previewing"
      class="mt-3 flex flex-wrap items-center gap-2"
    >
      <UButton
        v-if="previewing"
        variant="outline" color="neutral" size="lg"
        :label="t('stream.draft.backToCurrent')"
        class="max-lg:min-h-11"
        @click="backToCurrent"
      />
      <UButton
        variant="outline" color="neutral" size="lg"
        :label="t('stream.draft.preview')"
        class="max-lg:min-h-11"
        @click="preview"
      />
      <UButton
        v-if="card.status === 'continuable'"
        variant="outline" color="neutral" size="lg"
        :label="t('stream.draft.continue')" :loading="busy"
        class="max-lg:min-h-11"
        @click="continueDraft"
      />
      <UButton
        variant="link" color="error" size="lg"
        :label="t('stream.draft.discard')"
        class="max-lg:min-h-11"
        @click="discardOpen = true"
      />
    </div>

    <UModal v-model:open="discardOpen" :title="t('stream.draft.discardTitle')" :description="t('stream.draft.discardBody')">
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="outline" color="neutral" size="lg" :label="t('stream.common.cancel')" class="max-lg:min-h-11" @click="discardOpen = false" />
          <UButton color="error" size="lg" :label="t('stream.draft.discardConfirm')" :loading="busy" class="max-lg:min-h-11" @click="discard" />
        </div>
      </template>
    </UModal>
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
