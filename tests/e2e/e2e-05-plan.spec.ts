// e2e-05 Plan 的闸门：问题卡片 → 计划卡片；批准之前没有写代码的卡片、没有版本；批准后 Version 1；拒绝则无版本无草稿。
import { expect, test } from '@playwright/test'
import type { QuestionCard } from '../../shared/types/platform'
import { waitServerReady, composer, examples, getProject, openWorkspace, pollProject, projectIdFromUrl, sendFromHome } from './helpers'

test('Plan：回答 → 批准 → Version 1；跳过 → 拒绝 → 无版本无草稿', async ({ page, request }) => {
  await waitServerReady(request)
  // ---- 批准一路：走界面 ----
  await page.goto('/')
  await sendFromHome(page, examples.pomodoro, 'plan')
  const idA = projectIdFromUrl(page.url())

  // 问题卡片出现（等待回答），输入框禁用
  await expect(page.getByText('计时进行中刷新页面，计时器应该怎样表现？')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('待回答').first()).toBeVisible()
  // 等待用户期间输入框禁用，原因写在输入框下方（Composer 的 reason 行）
  await expect(composer(page)).toBeDisabled()
  await expect(page.getByText('先回答上面的问题')).toBeVisible()

  // 刷新停在原地等用户
  await page.reload()
  await expect(page.getByText('计时进行中刷新页面，计时器应该怎样表现？')).toBeVisible({ timeout: 15_000 })

  // 批准之前：没有活动卡片、没有版本（以落库为准）
  const before = await getProject(request, idA)
  expect(before.cards.some((c) => c.kind === 'activity')).toBe(false)
  expect(before.versions.length).toBe(0)

  // 回答问题（选第一项）→ 继续
  await page.getByText('回到初始 25:00，从新的一轮开始').click()
  await page.getByRole('button', { name: '继续' }).click()

  // 计划卡片出现（等待批准），右栏是计划面板四段；输入框仍禁用
  await expect(page.getByText('等待你的批准')).toBeVisible({ timeout: 30_000 })
  for (const t of ['项目概览', '步骤', '关键决定与理由', '验证项']) {
    await expect(page.getByText(t).first()).toBeVisible()
  }
  await expect(composer(page)).toBeDisabled()
  await expect(page.getByText('先批准或拒绝这份计划')).toBeVisible()

  // 刷新仍停在等待批准
  await page.reload()
  await expect(page.getByText('等待你的批准')).toBeVisible({ timeout: 15_000 })

  // 批准 → 走完八步 → Version 1
  await page.getByRole('button', { name: '批准', exact: true }).click()
  const doneA = await pollProject(request, idA, (p) => p.run === null && p.versions.length >= 1)
  expect(doneA.versions.length).toBe(1)
  expect(doneA.cards.some((c) => c.kind === 'activity')).toBe(true)
  await expect(page.getByText('Version 1').first()).toBeVisible({ timeout: 30_000 })

  // ---- 拒绝一路：用接口推进到等待批准，再在界面上拒绝 ----
  const b = await createPlanProject(request)
  const idB = b.id
  await openWorkspace(page, idB)
  await expect(page.getByText('等待你的批准')).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: '拒绝' }).click()
  await expect(page.getByText('已拒绝 · 没有构建')).toBeVisible({ timeout: 15_000 })
  const afterB = await pollProject(request, idB, (p) => p.run === null, 15_000)
  expect(afterB.versions.length, '拒绝后没有版本').toBe(0)
  expect(afterB.drafts.length, '拒绝后没有草稿').toBe(0)
  expect(afterB.cards.some((c) => c.kind === 'activity')).toBe(false)

  // 右栏空状态、输入框恢复
  await expect(page.getByText('版本出现后，这里就是预览。')).toBeVisible()
  await expect(composer(page)).toBeEnabled()
})

/** 建一个 Plan 项目并跳过问题，停在等待批准。 */
async function createPlanProject(request: Parameters<typeof getProject>[0]): Promise<{ id: string }> {
  const res = await request.post('/api/projects', { data: { text: examples.pomodoro, mode: 'plan' } })
  expect(res.status()).toBe(200)
  const { project } = (await res.json()) as { project: { id: string } }
  const q = await pollProject(request, project.id, (p) => p.run?.waitingFor === 'question')
  const qCard = q.cards.find((c) => c.kind === 'question') as QuestionCard | undefined
  expect(qCard).toBeTruthy()
  const ans = await request.post(`/api/projects/${project.id}/answer`, { data: { cardId: qCard!.id, optionId: null } })
  expect(ans.status()).toBe(200)
  await pollProject(request, project.id, (p) => p.run?.waitingFor === 'approval')
  return project
}
