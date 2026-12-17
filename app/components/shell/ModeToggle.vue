<script setup lang="ts">
// 本轮选项：先计划与赛马是两个可同勾的复选框，都不勾即直接做；勾选组合出四种模式（ADR-0028）。
// 每个选项是一枚带图标的选项块：勾上后描边、图标换成强调色，说明句收在信息图标的悬停提示里；
// 底下一行是随组合变化的短句——永远只有一行（放不下时行尾省略，不换行），布局不漂移。
import { computed } from 'vue'
import type { Mode } from '#shared/types/platform'
import { useI18n } from '~/composables/useI18n'

const props = defineProps<{ modelValue: Mode }>()
const emit = defineEmits<{ 'update:modelValue': [mode: Mode] }>()

const { t } = useI18n()

const plan = computed(() => props.modelValue === 'plan' || props.modelValue === 'plan-race')
const race = computed(() => props.modelValue === 'race' || props.modelValue === 'plan-race')

const comboText: Record<Mode, string> = {
  build: 'home.optNoneHint',
  plan: 'home.comboPlan',
  race: 'home.comboRace',
  'plan-race': 'home.comboPlanRace',
}

function toggle(side: 'plan' | 'race', value: boolean): void {
  const p = side === 'plan' ? value : plan.value
  const r = side === 'race' ? value : race.value
  emit('update:modelValue', p && r ? 'plan-race' : p ? 'plan' : r ? 'race' : 'build')
}
</script>

<template>
  <div class="flex min-w-0 grow flex-col gap-1">
    <div class="flex flex-wrap items-center gap-2">
      <div
        class="flex items-center rounded-lg border px-2 py-1"
        :class="plan ? 'border-primary ring-1 ring-primary' : 'border-default'"
      >
        <UCheckbox
          :model-value="plan"
          data-test="opt-plan"
          @update:model-value="toggle('plan', $event === true)"
        >
          <template #label>
            <span class="inline-flex items-center gap-1.5" :class="plan ? 'text-highlighted' : 'text-muted'">
              <UIcon name="i-lucide-map" class="size-4 shrink-0" :class="plan ? 'text-primary' : 'text-dimmed'" aria-hidden="true" />
              {{ t('home.modeLabelPlan') }}
            </span>
          </template>
        </UCheckbox>
        <UTooltip :text="t('home.optPlanDesc')" :delay-duration="200">
          <UButton icon="i-lucide-info" variant="ghost" color="neutral" size="xs" class="size-6 text-dimmed" :aria-label="t('home.optPlanDesc')" />
        </UTooltip>
      </div>
      <div
        class="flex items-center rounded-lg border px-2 py-1"
        :class="race ? 'border-primary ring-1 ring-primary' : 'border-default'"
      >
        <UCheckbox
          :model-value="race"
          data-test="opt-race"
          @update:model-value="toggle('race', $event === true)"
        >
          <template #label>
            <span class="inline-flex items-center gap-1.5" :class="race ? 'text-highlighted' : 'text-muted'">
              <UIcon name="i-lucide-git-fork" class="size-4 shrink-0" :class="race ? 'text-primary' : 'text-dimmed'" aria-hidden="true" />
              {{ t('home.modeLabelRace') }}
            </span>
          </template>
        </UCheckbox>
        <UTooltip :text="t('home.optRaceDesc')" :delay-duration="200">
          <UButton icon="i-lucide-info" variant="ghost" color="neutral" size="xs" class="size-6 text-dimmed" :aria-label="t('home.optRaceDesc')" />
        </UTooltip>
      </div>
    </div>
    <p class="min-h-4 truncate text-xs" :class="modelValue === 'build' ? 'text-muted' : 'text-default'" data-test="opt-combo">
      {{ t(comboText[modelValue]) }}
    </p>
  </div>
</template>
