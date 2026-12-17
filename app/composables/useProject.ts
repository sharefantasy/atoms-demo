// 项目状态：一条 SSE 事件流（架构设计 §4）。project 事件整体替换，cards 事件按 id 合并、保持原顺序；
// 断线自动重连（1s、2s、4s…上限 10s 循环）；一切状态以服务端为准，浏览器不持有自己的运行状态。
import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'
import type { Card, Project } from '#shared/types/platform'
import { apiFetch } from './useApiError'
import { withBase } from '../utils/withBase'

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 10000

export interface UseProject {
  project: Ref<Project | null>
  cards: ComputedRef<Card[]>
  connected: Ref<boolean>
  loaded: Ref<boolean>
  refresh: () => Promise<void>
}

export function useProject(projectId: string): UseProject {
  const project = ref<Project | null>(null)
  const cardList = ref<Card[]>([])
  const connected = ref(false)
  const loaded = ref(false)

  const cards = computed(() => cardList.value)

  let source: EventSource | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let closed = false

  function clearReconnect(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function applyCards(cards: Card[]): void {
    const byId = new Map<string, number>()
    cardList.value.forEach((card, index) => byId.set(card.id, index))
    const next = [...cardList.value]
    for (const card of cards) {
      const at = byId.get(card.id)
      if (at === undefined) {
        byId.set(card.id, next.length)
        next.push(card)
      } else {
        next[at] = card
      }
    }
    cardList.value = next
  }

  function connect(): void {
    clearReconnect()
    source?.close()
    const es = new EventSource(withBase(`/api/projects/${encodeURIComponent(projectId)}/events`))
    source = es

    es.addEventListener('open', () => {
      connected.value = true
      attempts = 0
    })
    es.addEventListener('project', (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as { type: 'project'; project: Project }
      project.value = data.project
      loaded.value = true
    })
    es.addEventListener('cards', (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as { type: 'cards'; cards: Card[] }
      applyCards(data.cards)
      loaded.value = true
    })
    es.addEventListener('ping', () => {
      connected.value = true
    })
    es.addEventListener('error', () => {
      // EventSource 自带重连，但它不封顶；关掉自己按 1s、2s、4s…10s 循环重连
      connected.value = false
      es.close()
      if (closed) return
      const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempts, RECONNECT_MAX_MS)
      attempts += 1
      reconnectTimer = setTimeout(connect, delay)
    })
  }

  // 直接打开链接或刷新时重取全量：项目接口一查，SSE 重开一遍
  async function refresh(): Promise<void> {
    const body = await apiFetch<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}`)
    project.value = body.project
    cardList.value = [...body.project.cards]
    loaded.value = true
    connect()
  }

  connect()

  onBeforeUnmount(() => {
    closed = true
    clearReconnect()
    source?.close()
    source = null
  })

  return { project, cards, connected, loaded, refresh }
}
