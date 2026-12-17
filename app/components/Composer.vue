<script setup lang="ts">
// 吸底的输入卡片：多行自增高（最多 8 行），回车发送、Shift+回车换行；发送与停止是两个按钮。
// 顶部带每轮可换的组合选项（ADR-0028）：跟进消息也按这一轮的先计划 × 赛马走。
import type { Mode } from '#shared/types/platform'

const props = defineProps<{
  disabled: boolean
  reason: string | null
  running: boolean
  maxChars: number
  mode: Mode
}>()
const emit = defineEmits<{ send: [text: string]; stop: []; 'update:mode': [mode: Mode] }>()
const { t } = useI18n()

const text = ref('')
const ta = ref<HTMLTextAreaElement | null>(null)

const LINE = 24
const MAX_HEIGHT = 8 * LINE
const nearLimit = computed(() => text.value.length >= Math.floor(props.maxChars * 0.8))

function resize() {
  const el = ta.value
  if (!el) return
  el.style.height = 'auto'
  const h = Math.min(el.scrollHeight, MAX_HEIGHT)
  el.style.height = `${h}px`
  el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
}

function submit() {
  const value = text.value.trim()
  if (!value || props.disabled) return
  emit('send', value)
  text.value = ''
  nextTick(resize)
}

// 发送被拒绝时由父组件把原文放回来：被拒绝的消息在原位说明，内容不丢
function restore(value: string) {
  text.value = value
  nextTick(resize)
}

defineExpose({ restore })

function onKeydown(e: KeyboardEvent) {
  // 中文输入法组合中的回车不发送。
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    submit()
  }
}

watch(text, () => nextTick(resize))
onMounted(resize)
</script>

<template>
  <div class="p-4">
    <div
      class="flex flex-col gap-2 rounded-xl border p-3 bg-elevated"
      :class="disabled ? 'border-muted bg-muted' : 'border-(--ui-text-dimmed)'"
    >
      <textarea
        ref="ta"
        v-model="text"
        rows="3"
        :maxlength="maxChars"
        :disabled="disabled"
        :placeholder="t('stream.composer.placeholder')"
        class="min-h-[72px] w-full resize-none bg-transparent text-base leading-6 text-default outline-none placeholder:text-muted disabled:cursor-not-allowed disabled:text-dimmed disabled:placeholder:text-dimmed focus-visible:ring-0"
        @keydown="onKeydown"
      />

      <ShellModeToggle :model-value="mode" @update:model-value="emit('update:mode', $event)" />

      <p v-if="disabled && reason" class="text-sm text-muted">{{ reason }}</p>
      <p v-else-if="text.length >= maxChars" class="text-sm text-error">{{ t('stream.composer.tooLong') }}</p>

      <div class="flex items-center gap-2">
        <span class="grow" />
        <span
          v-if="nearLimit"
          class="text-xs tabular-nums"
          :class="text.length >= maxChars ? 'text-error' : 'text-muted'"
        >{{ text.length }} / {{ maxChars }}</span>
        <UButton
          v-if="running"
          variant="outline"
          color="primary"
          size="lg"
          icon="i-lucide-square"
          :label="t('stream.composer.stop')"
          class="max-lg:min-h-11"
          @click="emit('stop')"
        />
        <UButton
          color="primary"
          size="lg"
          icon="i-lucide-arrow-up"
          :label="t('stream.composer.send')"
          :disabled="disabled || !text.trim()"
          class="max-lg:min-h-11"
          @click="submit"
        />
      </div>
    </div>

    <p class="pt-1 text-xs text-muted">{{ t('stream.composer.note') }}</p>
  </div>
</template>
