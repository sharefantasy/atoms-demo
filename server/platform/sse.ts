import type { H3Event } from 'h3'
import type { Project, ProjectEvent } from '../../shared/types/platform'

// SSE：把订阅变成 text/event-stream；连接建立先推全量，之后推增量，15 秒一次 ping，断开时取消订阅。
export function streamProjectEvents(
  event: H3Event,
  project: Project,
  subscribe: (listener: (e: ProjectEvent) => void) => () => void,
): Promise<void> {
  event.node.res.setHeader('Content-Type', 'text/event-stream')
  event.node.res.setHeader('Cache-Control', 'no-store')
  event.node.res.setHeader('Connection', 'keep-alive')
  event.node.res.setHeader('X-Accel-Buffering', 'no')

  const format = (e: ProjectEvent) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`

  return new Promise<void>((resolve) => {
    let active = true
    let unsubscribe: () => void = () => {}
    let timer: ReturnType<typeof setInterval> | undefined

    const cleanup = () => {
      if (!active) return
      active = false
      if (timer) clearInterval(timer)
      unsubscribe()
      resolve()
    }

    const write = (e: ProjectEvent) => {
      if (!active) return
      try {
        event.node.res.write(format(e))
      } catch {
        cleanup()
      }
    }

    // 连接建立：先推一条 project，再推一条带全部卡片的 cards（§4）
    write({ type: 'project', project })
    write({ type: 'cards', cards: project.cards })

    unsubscribe = subscribe(write)
    timer = setInterval(() => write({ type: 'ping' }), 15_000)
    event.node.req.on('close', cleanup)
  })
}
