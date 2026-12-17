<script setup lang="ts">
// 模式分段：Build / Plan / Race 三段，默认 Build；悬停或键盘聚焦时给一句说明（§3.3、§11）。
import { computed, ref } from 'vue'
import type { AcceptableValue } from 'reka-ui'
import type { Mode } from '#shared/types/platform'
import { useI18n } from '~/composables/useI18n'

const props = defineProps<{ modelValue: Mode }>()
const emit = defineEmits<{ 'update:modelValue': [mode: Mode] }>()

const { t } = useI18n()

const items = [
  { label: 'Build', value: 'build' },
  { label: 'Plan', value: 'plan' },
  { label: 'Race', value: 'race' },
]

const modeText: Record<Mode, string> = {
  build: 'home.modeBuild',
  plan: 'home.modePlan',
  race: 'home.modeRace',
}

// 悬停或聚焦哪一段就说明哪一段；都没有时说明当前选中的
const hoverMode = ref<Mode | null>(null)
const hintText = computed(() => t(modeText[hoverMode.value ?? props.modelValue]))

function pickMode(event: Event): void {
  const target = event.target as HTMLElement | null
  const button = target?.closest('button[data-slot="item"]')
  if (!button) {
    hoverMode.value = null
    return
  }
  const buttons = Array.from(button.parentElement?.querySelectorAll('button[data-slot="item"]') ?? [])
  const index = buttons.indexOf(button)
  hoverMode.value = (items[index]?.value as Mode | undefined) ?? null
}

function clearMode(): void {
  hoverMode.value = null
}

// 模式始终有一个：在已选中的那一段上再点一下，分段控件会抛出"取消选中"，忽略它
function onChange(value: AcceptableValue): void {
  if (value === '' || value === null || value === undefined) return
  emit('update:modelValue', value as Mode)
}
</script>

<template>
  <UTooltip :text="hintText" :delay-duration="200">
    <UToggleGroup
      type="single"
      size="md"
      :model-value="modelValue"
      :items="items"
      class="gap-0.5 rounded-sm bg-muted p-0.5"
      :ui="{ item: 'font-medium data-[state=on]:bg-accented data-[state=on]:text-highlighted data-[state=on]:hover:bg-accented' }"
      aria-label="Mode"
      @mouseover="pickMode"
      @mouseleave="clearMode"
      @focusin="pickMode"
      @focusout="clearMode"
      @update:model-value="onChange"
    />
  </UTooltip>
</template>
