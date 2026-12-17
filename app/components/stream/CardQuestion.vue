<script setup lang="ts">
// 问题卡片：一个单选题；等待时可跳过或提交所选，之后显示已选并禁用。
import type { QuestionCard } from '#shared/types/platform'

const props = defineProps<{ card: QuestionCard; projectId: string }>()
const { t } = useI18n()
const actions = useProjectActions(props.projectId)

const chosen = ref<string>()
const busy = ref(false)
const options = computed(() => props.card.options.map(o => ({ label: o.label, value: o.id })))
const answeredLabel = computed(() => props.card.options.find(o => o.id === props.card.answerId)?.label ?? null)

async function submit(optionId: string | null) {
  if (busy.value) return
  busy.value = true
  try {
    await actions.answer(props.card.id, optionId)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <!-- 平台合成的"怎么实施"问题卡（ADR-0028）：来源是平台，不带角色头像；其余问题卡由主助手署名 -->
      <span v-if="card.purpose === 'impl-choice'" class="text-xs text-muted">{{ t('stream.role.platform') }}</span>
      <StreamAgentSignature v-else role="main" part="question" />
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium" :class="card.status === 'waiting' ? 'text-warning' : 'text-muted'">
        {{ card.status === 'waiting' ? t('stream.question.waiting') : card.status === 'answered' ? t('stream.question.answered') : t('stream.question.skipped') }}
      </span>
    </div>
    <p class="text-sm">{{ card.question }}</p>

    <URadioGroup
      v-if="card.status === 'waiting'"
      v-model="chosen"
      variant="card"
      :items="options"
      :ui="{ fieldset: 'gap-1', label: 'text-sm' }"
      class="mt-2"
    />
    <p v-else-if="card.status === 'answered'" class="mt-2 text-sm">
      <UIcon name="i-lucide-check" class="mr-1 inline size-4 align-text-bottom text-success" />{{ answeredLabel }}
    </p>

    <div v-if="card.status === 'waiting'" class="mt-3 flex items-center justify-end gap-2">
      <UButton
        variant="outline" color="neutral" size="lg"
        :label="t('stream.question.skip')" :disabled="busy"
        class="max-lg:min-h-11"
        @click="submit(null)"
      />
      <UButton
        color="primary" size="lg"
        :label="t('stream.question.continue')" :disabled="busy || !chosen"
        class="max-lg:min-h-11"
        @click="submit(chosen ?? null)"
      />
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
