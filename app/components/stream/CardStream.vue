<script setup lang="ts">
// 对话流：按出现顺序渲染十四种卡片；跟随时内容一变高就贴到底部（新卡片、卡片展开、输入区变化都算），离开超过一屏出"回到底部"。
import type { Card, Draft, Language } from '#shared/types/platform'

const props = defineProps<{
  projectId: string
  cards: Card[]
  language: Language
  connectionLost: boolean
  /** 当前运行的编号：不属于它的"进行中"卡片是刷新或重启之后留下的，按已停止显示 */
  currentRunId: string | null
  /** 项目的全部草稿：草稿卡片据此数出"同一句需求已经进过几份草稿" */
  drafts: Draft[]
}>()
const emit = defineEmits<{ 'preview-draft': [draftId: string]; 'back-to-current': []; prefill: [text: string] }>()
const { t } = useI18n()

const scroller = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const follow = ref(true)
const showJump = ref(false)
// 上一次贴底时的 scrollTop：滚动事件里位置没变，说明是内容长高了，不是用户在翻
let stickTop = -1

function onScroll() {
  const el = scroller.value
  if (!el) return
  const dist = el.scrollHeight - el.scrollTop - el.clientHeight
  if (dist <= 80) {
    follow.value = true
    showJump.value = false
  } else if (dist > el.clientHeight && el.scrollTop !== stickTop) {
    // 往上滚超过一屏：不再自动跟随，浮出"回到底部"。
    follow.value = false
    showJump.value = true
  }
}

function toBottom() {
  const el = scroller.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  stickTop = el.scrollTop
  follow.value = true
  showJump.value = false
}

// 盯两处：内容的高度（卡片新增或自己变高，比如确认赛马后整条流换了一批卡片）和滚动区自身的高度
// （输入区变高、横幅出现都会挤占它）；用户往上翻过一屏后 follow 为 false，不再跟随
let observer: ResizeObserver | null = null
onMounted(() => {
  observer = new ResizeObserver(() => {
    if (follow.value) toBottom()
  })
  if (content.value) observer.observe(content.value)
  if (scroller.value) observer.observe(scroller.value)
  toBottom()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    class="relative flex min-h-0 flex-1 flex-col"
    style="--motion-fast: 150ms; --motion-base: 160ms; --ease-out: cubic-bezier(0.2, 0, 0, 1)"
  >
    <div
      ref="scroller"
      class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4"
      @scroll.passive="onScroll"
    >
      <div ref="content" class="flex shrink-0 flex-col gap-2">
        <template v-for="card in cards" :key="card.id">
          <StreamCardUser v-if="card.kind === 'user'" :card="card" />
          <StreamCardAgent v-else-if="card.kind === 'agent'" :card="card" :current-run-id="currentRunId" :connection-lost="connectionLost" />
          <StreamCardSpec v-else-if="card.kind === 'spec'" :card="card" />
          <StreamCardChangeSpec v-else-if="card.kind === 'changeSpec'" :card="card" />
          <StreamCardQuestion v-else-if="card.kind === 'question'" :card="card" :project-id="projectId" />
          <StreamCardPlan v-else-if="card.kind === 'plan'" :card="card" :project-id="projectId" :connection-lost="connectionLost" />
          <StreamCardAnswer v-else-if="card.kind === 'answer'" :card="card" />
          <StreamCardActivity v-else-if="card.kind === 'activity'" :card="card" />
          <StreamCardBuildCheck v-else-if="card.kind === 'buildCheck'" :card="card" />
          <StreamCardVerification v-else-if="card.kind === 'verification'" :card="card" :current-run-id="currentRunId" />
          <div v-else-if="card.kind === 'version'" aria-live="polite">
            <StreamCardVersion :card="card" />
          </div>
          <StreamCardReport v-else-if="card.kind === 'report'" :card="card" />
          <div v-else-if="card.kind === 'draft'" aria-live="polite">
            <StreamCardDraft
              :card="card"
              :project-id="projectId"
              :drafts="drafts"
              @preview-draft="id => emit('preview-draft', id)"
              @back-to-current="emit('back-to-current')"
              @prefill="text => emit('prefill', text)"
            />
          </div>
          <StreamCardNotice v-else-if="card.kind === 'notice'" :card="card" />
        </template>
      </div>
    </div>

    <UButton
      v-if="showJump"
      icon="i-lucide-arrow-down"
      size="sm"
      color="neutral"
      :label="t('stream.scroll.bottom')"
      class="absolute right-4 bottom-4 shadow-lg"
      @click="toBottom"
    />
  </div>
</template>
