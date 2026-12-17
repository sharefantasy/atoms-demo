<script setup lang="ts">
// 顶栏：通栏 64px，左中右三段由页面填；窄屏上中间段（运行状态）隐藏（§2.1、§8）。
</script>

<template>
  <header class="flex h-16 shrink-0 items-center gap-4 border-b border-border px-4">
    <div class="flex min-w-0 items-center gap-2">
      <slot />
    </div>
    <div class="grow hidden lg:flex min-w-0 items-center justify-center gap-2 empty:hidden">
      <slot name="center" />
    </div>
    <div class="grow lg:grow-0 flex items-center justify-end gap-3 empty:hidden">
      <slot name="right" />
    </div>
  </header>
</template>
