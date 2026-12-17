// 工作区的动作：把用户的每个操作转成一次接口调用；出错抛 ApiError，由调用方决定在哪个原位说明。
import type { Mode } from '#shared/types/platform'
import { apiFetch } from './useApiError'

export function useProjectActions(projectId: string) {
  const base = `/api/projects/${encodeURIComponent(projectId)}`

  function send(text: string, mode: Mode): Promise<void> {
    return apiFetch(`${base}/messages`, { method: 'POST', body: { text, mode } }).then(() => undefined)
  }

  function stop(): Promise<void> {
    return apiFetch(`${base}/stop`, { method: 'POST' }).then(() => undefined)
  }

  function answer(cardId: string, optionId: string | null): Promise<void> {
    return apiFetch(`${base}/answer`, { method: 'POST', body: { cardId, optionId } }).then(() => undefined)
  }

  function decide(cardId: string, decision: 'approve' | 'decline'): Promise<void> {
    return apiFetch(`${base}/plan`, { method: 'POST', body: { cardId, decision } }).then(() => undefined)
  }

  function continueDraft(draftId: string, note?: string): Promise<void> {
    return apiFetch(`${base}/drafts/${encodeURIComponent(draftId)}/continue`, {
      method: 'POST',
      body: note ? { note } : {},
    }).then(() => undefined)
  }

  function discardDraft(draftId: string): Promise<void> {
    return apiFetch(`${base}/drafts/${encodeURIComponent(draftId)}/discard`, { method: 'POST' }).then(() => undefined)
  }

  function removeQueued(itemId: string): Promise<void> {
    return apiFetch(`${base}/queue/${encodeURIComponent(itemId)}`, { method: 'DELETE' }).then(() => undefined)
  }

  function selectLane(laneId: string): Promise<void> {
    return apiFetch(`${base}/race/select`, { method: 'POST', body: { laneId } }).then(() => undefined)
  }

  function confirmLane(): Promise<void> {
    return apiFetch(`${base}/race/confirm`, { method: 'POST' }).then(() => undefined)
  }

  function dismissRace(): Promise<void> {
    return apiFetch(`${base}/race/dismiss`, { method: 'POST' }).then(() => undefined)
  }

  function create(text: string, mode: Mode): Promise<string> {
    return apiFetch<{ project: { id: string } }>('/api/projects', { method: 'POST', body: { text, mode } }).then(
      (body) => body.project.id,
    )
  }

  return { send, stop, answer, decide, continueDraft, discardDraft, removeQueued, selectLane, confirmLane, dismissRace, create }
}
