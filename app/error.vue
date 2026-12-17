<script setup lang="ts">
// 全局错误页：只处理页面没建起来的意外情况；不做语言切换，跟随浏览器里记的语言偏好。
import type { NuxtError } from '#app'

const props = defineProps<{ error: NuxtError }>()

const lang = ref<'zh' | 'en'>('zh')
onMounted(() => {
  lang.value = localStorage.getItem('atoms.lang') === 'en' ? 'en' : 'zh'
})

const copy = computed(() => {
  const isZh = lang.value === 'zh'
  return {
    title: props.error.statusCode === 404
      ? (isZh ? '找不到这个页面。' : 'This page does not exist.')
      : (isZh ? '页面出了问题。' : 'Something went wrong.'),
    action: isZh ? '回到首页' : 'Back to Home',
  }
})

function backHome() {
  clearError({ redirect: '/' })
}
</script>

<template>
  <div class="flex h-dvh flex-col items-center justify-center gap-4 bg-default p-4 text-default">
    <p class="text-sm text-muted tabular-nums">{{ error.statusCode }}</p>
    <p class="text-base">{{ copy.title }}</p>
    <UButton color="neutral" variant="outline" :label="copy.action" @click="backHome" />
  </div>
</template>
