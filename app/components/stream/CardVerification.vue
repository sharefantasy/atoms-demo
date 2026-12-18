<script setup lang="ts">
// 行为层验证卡片：四项验证 + 每条完成标准的对照结果。
// 与活动卡片同一条规则：还在"进行中"却不属于当前运行的验证，是停止或重启之后留下的，按已停止显示——
// 没跑到的项写"已停止"，不写成"不通过"。
import type { CheckItem, VerificationCard } from '#shared/types/platform'

const props = defineProps<{ card: VerificationCard; currentRunId: string | null }>()
const { t } = useI18n()

const stale = computed(() => props.card.status === 'running' && !props.card.laneId && props.card.runId !== props.currentRunId)

const passedStyle = () => ({ icon: 'i-lucide-check', cls: 'text-success', label: t('stream.status.passed'), spin: false })
const stoppedStyle = () => ({ icon: 'i-lucide-square', cls: 'text-warning', label: t('stream.status.stopped'), spin: false })

const overall = computed(() =>
  stale.value ? stoppedStyle()
    : props.card.status === 'running'
    ? { icon: 'i-lucide-loader-circle', cls: 'text-info', label: t('stream.status.running') }
    : props.card.status === 'done'
      ? { icon: 'i-lucide-check', cls: 'text-success', label: t('stream.status.passed') }
      : { icon: 'i-lucide-x', cls: 'text-error', label: t('stream.status.notPassed') },
)

function row(item: CheckItem) {
  if (item.passed) return passedStyle()
  if (stale.value) return stoppedStyle()
  if (props.card.status === 'running') {
    return { icon: 'i-lucide-loader-circle', cls: 'text-info', label: t('stream.status.running'), spin: true }
  }
  return { icon: 'i-lucide-x', cls: 'text-error', label: t('stream.status.notPassed'), spin: false }
}

function criterionRow(passed: boolean) {
  if (passed) return passedStyle()
  return stale.value ? stoppedStyle() : { icon: 'i-lucide-x', cls: 'text-error', label: t('stream.verify.failed') }
}
</script>

<template>
  <div data-test="verification-card" class="card-enter rounded-lg border border-default bg-elevated p-3">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-xs text-muted">{{ t('stream.role.platform') }}</span>
      <UBadge class="rounded-2xl" v-if="card.source === 'demo'" variant="outline" color="warning" size="md">{{ t('stream.badge.demo') }}</UBadge>
      <UBadge class="rounded-2xl" v-if="card.host === 'server'" variant="outline" color="primary" size="md">{{ t('stream.verify.hostServer') }}</UBadge>
      <span class="ml-auto inline-flex items-center gap-1 text-xs font-medium" :class="overall.cls">
        <UIcon :key="overall.label" :name="overall.icon" class="xfade size-3.5 shrink-0" :class="overall.icon === 'i-lucide-loader-circle' ? 'animate-spin motion-reduce:animate-none' : ''" />{{ overall.label }}
      </span>
    </div>
    <p class="text-sm font-semibold">{{ t('stream.verify.title') }}</p>
    <div class="mt-1.5 flex flex-col gap-1">
      <div v-for="item in card.items" :key="item.id" class="flex items-start gap-1.5 text-sm">
        <UIcon
          :name="row(item).icon"
          class="mt-0.5 size-3.5 shrink-0"
          :class="[row(item).cls, row(item).spin ? 'animate-spin motion-reduce:animate-none' : '']"
        />
        <div class="min-w-0 flex-1">
          <span>{{ item.label }}</span>
          <p v-if="item.detail" class="text-xs text-muted">{{ item.detail }}</p>
        </div>
        <span class="shrink-0 text-xs font-medium" :class="row(item).cls">{{ row(item).label }}</span>
      </div>
    </div>

    <div v-if="card.criteria.length" class="mt-2 border-t border-default pt-2">
      <p class="text-xs font-semibold text-muted">{{ t('stream.spec.criteria') }}</p>
      <div class="mt-1 flex flex-col gap-1">
        <div v-for="c in card.criteria" :key="c.text" class="flex items-start gap-1.5 text-sm">
          <UIcon :name="criterionRow(c.passed).icon" class="mt-0.5 size-3.5 shrink-0" :class="criterionRow(c.passed).cls" />
          <div class="min-w-0 flex-1">
            <span>{{ c.text }}</span>
            <p v-if="c.error && !c.passed" class="text-xs text-muted">{{ c.error }}</p>
          </div>
          <span class="shrink-0 text-xs font-medium" :class="criterionRow(c.passed).cls">{{ criterionRow(c.passed).label }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.card-enter {
  animation: card-enter var(--motion-base, 160ms) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)) both;
}
.xfade {
  animation: xfade var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)) both;
}
@keyframes card-enter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@keyframes xfade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .card-enter, .xfade { animation: none; }
}
</style>
