<script setup lang="ts">
// 签名：这张卡片是谁出的——头像加"名字 · 分工"，可以再跟这一张是哪一部分（规格、计划、回答…）。
// 名字集中定义在 shared/team.ts，可以整体替换（ADR-0022 第 3 条）。
import type { TeamRole } from '#shared/team'
import { TEAM_NAMES } from '#shared/team'

const props = defineProps<{ role: TeamRole; part?: 'spec' | 'change' | 'question' | 'plan' | 'answer' }>()
const { t } = useI18n()
const text = computed(() => {
  const head = `${TEAM_NAMES[props.role]} · ${t(`stream.team.${props.role}`)}`
  return props.part ? `${head} · ${t(`stream.agent.signed.${props.part}`)}` : head
})
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
    <StreamAgentAvatar :role="role" />
    <span class="truncate">{{ text }}</span>
  </span>
</template>
