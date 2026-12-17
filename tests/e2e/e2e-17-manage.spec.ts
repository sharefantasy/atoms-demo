// e2e-17 项目管理（ADR-0027）：归档进"已归档"分组、最近的项目可收起且记住、删除要确认；预置示例不参与管理。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, sendFromHome, pollProject, projectIdFromUrl, presetCard } from './helpers'

test('项目管理：归档、收起、删除', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')

  // 先造一个自己的项目（演示模式跑完八步）
  await sendFromHome(page, examples.pomodoro)
  const id = projectIdFromUrl(page.url())
  await pollProject(request, id, (p) => p.run === null && p.race === null && p.versions.length >= 1)

  // 回首页；我们的卡片在"最近的项目"里
  await page.goto('/')
  const myCard = page.locator(`[data-test=project-card]:has(a[href="/p/${id}"])`)
  await expect(myCard).toBeVisible({ timeout: 15_000 })

  // 预置示例不带管理按钮
  const preset = presetCard(page, /番茄计时器/)
  await expect(preset).toBeVisible({ timeout: 15_000 })
  await expect(preset.locator('[data-test=project-archive]')).toHaveCount(0)
  await expect(preset.locator('[data-test=project-delete]')).toHaveCount(0)

  // 收起与展开：收起后活动卡片消失；刷新后仍是收起的（记在本机）
  await page.locator('[data-test=recent-collapse]').click()
  await expect(page.locator('[data-test=project-card]')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-test=recent-collapse]')).toHaveText(/展开/)
  await page.locator('[data-test=recent-collapse]').click()
  await expect(myCard).toBeVisible({ timeout: 15_000 })

  // 归档：卡片从"最近的项目"消失，进"已归档"分组
  await myCard.hover()
  await myCard.locator('[data-test=project-archive]').click()
  await expect(myCard).toBeHidden({ timeout: 15_000 })

  await page.locator('[data-test=archived-toggle]').click()
  const archivedCard = page.locator(`[data-test=project-card-archived]:has(a[href="/p/${id}"])`)
  await expect(archivedCard).toBeVisible()

  // 归档状态在刷新后仍在
  await page.reload()
  await expect(page.getByText(/已归档（1）/)).toBeVisible()
  await page.locator('[data-test=archived-toggle]').click()
  await expect(archivedCard).toBeVisible()

  // 删除：确认弹窗 → 确认后卡片消失，接口里也没有这个项目了
  await archivedCard.hover()
  await archivedCard.locator('[data-test=project-delete]').click()
  await expect(page.getByText('删除这个项目？')).toBeVisible()
  await page.locator('[data-test=delete-confirm]').click()

  await expect(archivedCard).toBeHidden({ timeout: 15_000 })
  await expect(page.getByText(/已归档/)).toHaveCount(0)
  const listRes = await request.get('/api/projects')
  const { projects } = (await listRes.json()) as { projects: { id: string }[] }
  expect(projects.find((p) => p.id === id)).toBeUndefined()
})
