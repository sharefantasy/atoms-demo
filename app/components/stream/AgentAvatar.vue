<script setup lang="ts">
// 团队成员的头像：身份标记，用强调色（ADR-0016 补记、ADR-0022 第 10 条）；不按角色分颜色，角色靠图标与名字区分。
// 进行中时外圈亮一圈，与状态行的转圈是同一个信号。
import type { TeamRole } from '#shared/team'

const props = defineProps<{ role: TeamRole; size?: 'sm' | 'md'; active?: boolean }>()

const ICONS: Record<TeamRole, string> = {
  main: 'i-lucide-compass',
  product: 'i-lucide-user',
  design: 'i-lucide-pen',
  engineer: 'i-lucide-code',
  verifier: 'i-lucide-shield',
}
const icon = computed(() => ICONS[props.role])
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center justify-center rounded-full border border-muted bg-accented text-primary transition-shadow duration-150 ease-out motion-reduce:transition-none"
    :class="[size === 'sm' ? 'size-5' : 'size-6', active ? 'ring-2 ring-info' : '']"
    aria-hidden="true"
  >
    <UIcon :name="icon" :class="size === 'sm' ? 'size-3' : 'size-3.5'" />
  </span>
</template>
