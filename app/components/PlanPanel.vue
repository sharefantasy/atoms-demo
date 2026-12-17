<script setup lang="ts">
// 右栏的只读计划面板：批准与拒绝只在计划卡片上，这里没有任何操作。
import type { Language, PlanCard, QuestionCard, SpecCard } from '#shared/types/platform'

defineProps<{
  plan: PlanCard | null
  spec: SpecCard | null
  question: QuestionCard | null
  language: Language
}>()
const { t } = useI18n()

const sectionHead = 'flex items-center gap-2 text-sm font-semibold'
const sectionBar = 'before:block before:h-3.5 before:w-[3px] before:rounded-sm before:bg-primary'
</script>

<template>
  <aside class="h-full min-h-0 overflow-y-auto p-6">
    <div class="mx-auto flex w-full max-w-[800px] flex-col gap-1">
      <div
        v-if="plan && question && question.status === 'waiting'"
        class="mb-3 flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-xs text-info"
      >
        <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />{{ t('stream.plan.answerFirst') }}
      </div>

      <template v-if="plan">
        <h2 class="mb-3 text-base font-semibold">{{ t('stream.plan.title') }}</h2>

        <h3 :class="[sectionHead, sectionBar]">{{ t('stream.plan.overview') }}</h3>
        <p class="mt-1 text-sm">{{ spec ? spec.goal : plan.summary }}</p>
        <template v-if="spec">
          <p class="mt-2 text-xs font-semibold text-muted">{{ t('stream.spec.points') }}</p>
          <p class="text-sm">{{ spec.points.join('；') }}</p>
          <p class="mt-2 text-xs font-semibold text-muted">{{ t('stream.spec.criteria') }}</p>
          <ul class="mt-1 flex flex-col gap-1">
            <li v-for="c in spec.criteria" :key="c" class="flex gap-1.5 text-sm">
              <UIcon name="i-lucide-circle" class="mt-1 size-3 shrink-0 text-dimmed" />{{ c }}
            </li>
          </ul>
          <p v-if="spec.outOfScope.length" class="mt-2 text-xs font-semibold text-muted">{{ t('stream.spec.outOfScope') }}</p>
          <ul v-if="spec.outOfScope.length" class="flex flex-col gap-0.5 text-xs text-muted">
            <li v-for="o in spec.outOfScope" :key="o">· {{ o }}</li>
          </ul>
        </template>

        <h3 class="mt-4" :class="[sectionHead, sectionBar]">{{ t('stream.plan.steps') }}</h3>
        <ol class="mt-1 flex list-decimal flex-col gap-1 pl-5 text-sm">
          <li v-for="s in plan.steps" :key="s.title">
            {{ s.title }}<span v-if="s.detail" class="text-xs text-muted"> · {{ s.detail }}</span>
          </li>
        </ol>

        <h3 class="mt-4" :class="[sectionHead, sectionBar]">{{ t('stream.plan.decisions') }}</h3>
        <div class="mt-1 grid grid-cols-[minmax(120px,160px)_1fr] gap-x-4 gap-y-1.5 text-sm">
          <template v-for="d in plan.decisions" :key="d.title">
            <span class="font-medium">{{ d.title }}</span>
            <span class="text-muted">{{ d.reason }}</span>
          </template>
        </div>

        <h3 class="mt-4" :class="[sectionHead, sectionBar]">{{ t('stream.plan.verification') }}</h3>
        <ol class="mt-1 flex list-decimal flex-col gap-1 pl-5 text-sm">
          <li v-for="v in plan.verification" :key="v.criterion">
            {{ v.criterion }}<span v-if="v.how" class="text-xs text-muted"> · {{ v.how }}</span>
          </li>
        </ol>
      </template>

      <p v-else class="flex items-center gap-2 text-sm text-muted">
        <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-dimmed" />{{ t('stream.plan.empty') }}
      </p>
    </div>
  </aside>
</template>
