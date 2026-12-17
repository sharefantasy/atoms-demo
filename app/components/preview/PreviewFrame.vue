<script setup lang="ts">
// 职责：可见的预览沙箱。加载生成物，并充当存储桥：把沙箱发来的 get/set/del 转成接口调用后按协议回信。
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { z } from 'zod'
import { SANDBOX_PERMISSIONS } from '../../../shared/sandbox'
import { withBase } from '../../utils/withBase'

const props = defineProps<{ projectId: string; src: string; title?: string }>()
const emit = defineEmits<{ ready: []; error: [message: string] }>()

const frameRef = ref<HTMLIFrameElement | null>(null)
const loaded = ref(false)
const sandbox = SANDBOX_PERMISSIONS
const READY_TIMEOUT_MS = 15000
let readyTimer: ReturnType<typeof setTimeout> | null = null

// 沙箱消息的边界校验：只认本运行时发出的五种形状
const bridgeMessage = z.discriminatedUnion('atoms', [
  z.object({ atoms: z.literal('ready') }),
  z.object({ atoms: z.literal('get'), id: z.number(), key: z.string(), scope: z.string().optional() }),
  z.object({ atoms: z.literal('set'), id: z.number(), key: z.string(), value: z.string().optional(), scope: z.string().optional() }),
  z.object({ atoms: z.literal('del'), id: z.number(), key: z.string(), scope: z.string().optional() }),
])
type StorageMessage =
  | { atoms: 'get'; id: number; key: string; scope?: string }
  | { atoms: 'set'; id: number; key: string; value?: string; scope?: string }
  | { atoms: 'del'; id: number; key: string; scope?: string }

const valueResponse = z.object({ value: z.string().nullable() })
const okResponse = z.object({ ok: z.boolean() })

function scopedKey(scope: string | undefined, key: string): string {
  return scope === 'verify' ? 'verify:' + key : key
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.length > 200 ? text.slice(0, 200) : text
}

function reply(kind: 'value' | 'saved', id: number, extra: Record<string, unknown>): void {
  frameRef.value?.contentWindow?.postMessage({ atoms: kind, id, ...extra }, '*')
}

function appDataUrl(): string {
  return withBase('/api/projects/' + encodeURIComponent(props.projectId) + '/app-data')
}

async function bridgeStorage(msg: StorageMessage): Promise<void> {
  const key = scopedKey(msg.scope, msg.key)
  try {
    if (msg.atoms === 'get') {
      const raw: unknown = await $fetch(appDataUrl(), { query: { key } })
      const res = valueResponse.safeParse(raw)
      if (!res.success) throw new Error('应用数据接口的响应格式不对')
      reply('value', msg.id, { value: res.data.value })
      return
    }
    if (msg.atoms === 'set') {
      const raw: unknown = await $fetch(appDataUrl(), { method: 'PUT', body: { key, value: msg.value ?? '' } })
      const res = okResponse.safeParse(raw)
      if (!res.success || !res.data.ok) throw new Error('写入应用数据没有成功')
      reply('saved', msg.id, { ok: true })
      return
    }
    const raw: unknown = await $fetch(appDataUrl(), { method: 'DELETE', query: { key } })
    const res = okResponse.safeParse(raw)
    if (!res.success || !res.data.ok) throw new Error('删除应用数据没有成功')
    reply('saved', msg.id, { ok: true })
  } catch (err) {
    // 接口失败不抛到页面上：按协议回给沙箱，由生成物自己决定怎么办
    if (msg.atoms === 'get') reply('value', msg.id, { value: null, error: errorText(err) })
    else reply('saved', msg.id, { ok: false, error: errorText(err) })
  }
}

function onMessage(event: MessageEvent): void {
  const frame = frameRef.value
  // 只接受本沙箱发的、形状正确的消息；同页的其它沙箱互不干扰
  if (!frame || event.source !== frame.contentWindow) return
  const parsed = bridgeMessage.safeParse(event.data)
  if (!parsed.success) return
  if (parsed.data.atoms === 'ready') {
    loaded.value = true
    clearReadyTimer()
    emit('ready')
    return
  }
  void bridgeStorage(parsed.data)
}

function clearReadyTimer(): void {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = null
  }
}

function armReadyTimer(): void {
  clearReadyTimer()
  if (!props.src) return
  readyTimer = setTimeout(() => {
    if (!loaded.value) emit('error', '预览没有在 15 秒内加载出来。可点工具栏的刷新重试。')
  }, READY_TIMEOUT_MS)
}

watch(
  () => props.src,
  () => {
    loaded.value = false
    armReadyTimer()
  },
  { immediate: true },
)

/** 重新加载（给地址加一个参数，同一个 src 也会真正导航）。 */
function reload(): void {
  const frame = frameRef.value
  if (!frame || !props.src) return
  const url = new URL(props.src, window.location.href)
  url.searchParams.set('_t', String(Date.now()))
  frame.src = url.toString()
  loaded.value = false
  armReadyTimer()
}
defineExpose({ reload })

onMounted(() => window.addEventListener('message', onMessage))
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  clearReadyTimer()
})
</script>

<template>
  <div class="relative h-full w-full overflow-hidden">
    <iframe
      ref="frameRef"
      :src="src"
      :title="title ?? '生成物的预览'"
      class="h-full w-full border-0 bg-default transition-opacity"
      :class="loaded ? 'opacity-100' : 'opacity-0'"
      :style="{ transitionDuration: 'var(--motion-slow)' }"
      :sandbox="sandbox"
      referrerpolicy="no-referrer"
    />
    <!-- 加载态：三块静止的骨架条（不闪烁），内容就绪后 200 毫秒交叉淡入（§2.5） -->
    <div
      v-if="src"
      class="pointer-events-none absolute inset-0 flex flex-col gap-3 bg-default p-4 transition-opacity"
      :class="loaded ? 'opacity-0' : 'opacity-100'"
      :style="{ transitionDuration: 'var(--motion-slow)' }"
      aria-hidden="true"
    >
      <div class="h-4 w-2/3 rounded-sm bg-elevated" />
      <div class="h-4 w-full rounded-sm bg-elevated" />
      <div class="h-4 w-1/2 rounded-sm bg-elevated" />
    </div>
  </div>
</template>
