<script setup lang="ts">
// 语言切换：中文与 EN 并排，当前项高亮；偏好由 useI18n 存在浏览器本地（ADR-0010）。
import type { AcceptableValue } from 'reka-ui'
import { useI18n } from '~/composables/useI18n'
import type { Language } from '#shared/types/platform'

const { lang, setLang } = useI18n()

const items = [
  { label: '中文', value: 'zh' },
  { label: 'EN', value: 'en' },
]

// 语言始终有一个：在当前语言上再点一下，分段控件会抛出"取消选中"，忽略它
function onChange(value: AcceptableValue): void {
  if (value === '' || value === null || value === undefined) return
  setLang(value as Language)
}
</script>

<template>
  <UToggleGroup
    type="single"
    variant="ghost"
    size="sm"
    :model-value="lang"
    :items="items"
    :ui="{
      item:
        'text-sm data-[state=on]:text-default data-[state=on]:font-semibold data-[state=on]:bg-transparent data-[state=on]:hover:bg-elevated data-[state=on]:[box-shadow:inset_0_-2px_0_var(--ui-primary)]',
    }"
    aria-label="Language"
    @update:model-value="onChange"
  />
</template>
