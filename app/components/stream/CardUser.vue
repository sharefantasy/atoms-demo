<script setup lang="ts">
// 用户消息卡片：右对齐气泡 + 模式徽标；排队与删除有各自的标记。
import type { UserCard } from '#shared/types/platform'

defineProps<{ card: UserCard }>()
const { t } = useI18n()

const modeLabel: Record<UserCard['mode'], string> = {
  build: t('home.modeLabelBuild'),
  plan: t('home.modeLabelPlan'),
  race: t('home.modeLabelRace'),
  'plan-race': t('home.modeLabelPlanRace'),
}
</script>

<template>
  <div class="flex justify-end" :class="card.state === 'removed' ? 'opacity-50' : ''">
    <div class="max-w-[88%] rounded-xl bg-accented p-3 text-base leading-6 break-words">
      <UBadge variant="outline" color="neutral" size="md" class="mr-2 align-middle rounded-2xl">{{ modeLabel[card.mode] }}</UBadge>
      <UBadge v-if="card.state === 'queued'" variant="outline" color="warning" size="md" class="mr-2 align-middle rounded-2xl">
        {{ t('stream.user.queued') }}
      </UBadge>
      <span>{{ card.text }}</span>
      <span v-if="card.state === 'removed'" class="ml-2 text-xs text-muted">{{ t('stream.user.removed') }}</span>
      <span v-else-if="card.state === 'rejected'" class="ml-2 text-xs text-muted">{{ t('stream.user.rejected') }}</span>
    </div>
  </div>
</template>
