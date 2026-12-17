// e2e-10 排队：运行中追加两条消息，排队条显示位置与前 20 字、可删除；第一条结束后自动开始。
import { expect, test } from '@playwright/test'
import { waitServerReady, editFilter, examples, getProject, pollProject, sendFromHome } from './helpers'

test('排队：位置与前 20 字、可删除、自动开始', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''

  // 运行中立刻追加两条（都进队列）
  const textA = editFilter // 16 个字，不足 20 字，排队条应显示全文
  const textB = '改一下标题的颜色，换成深蓝色一点的样式并且加上圆角' // 超过 20 字，只显示前 20 字
  await request.post(`/api/projects/${id}/messages`, { data: { text: textA } })
  await request.post(`/api/projects/${id}/messages`, { data: { text: textB } })
  const queued = await pollProject(request, id, (p) => p.queue.length >= 2, 15_000)
  expect(queued.queue.map((q) => q.text)).toEqual([textA, textB])

  // 排队条：位置与前 20 字（锚在队列条上——团队研讨的角色卡也会写"排队中 · 第 N 位"）
  const strip = page.locator('[data-test=queue-strip]')
  await expect(strip.getByText('排队中 · 第 1 位')).toBeVisible({ timeout: 30_000 })
  await expect(strip.getByText('排队中 · 第 2 位')).toBeVisible()
  await expect(strip.getByText(textA)).toBeVisible()
  await expect(strip.getByText(textB.slice(0, 20))).toBeVisible()

  // 删除第二条（两条各带删除按钮）
  const removeButtons = page.getByRole('button', { name: '删除这条排队消息' })
  await expect(removeButtons).toHaveCount(2)
  await removeButtons.nth(1).click()
  const afterRemove = await pollProject(request, id, (p) => p.queue.length === 1, 15_000)
  expect(afterRemove.queue[0]?.text).toBe(textA)
  // 队列条里第 2 位消失；对话流里的用户卡片还在，标"已从队列删除"
  await expect(strip.getByText('排队中 · 第 2 位')).toHaveCount(0)
  await expect(page.getByText('已从队列删除').first()).toBeVisible({ timeout: 15_000 })

  // 第一条结束后自动开始（当前运行 → 出队 messageA → 再出一版）。
  // 注意不能拿界面上的 "Version 2" 文本当标志：收尾汇报的建议里也含这个词。
  const done = await pollProject(request, id, (p) => p.versions.length >= 2, 120_000)
  expect(done.versions.length).toBe(2)
  expect(done.queue.length).toBe(0)
})
