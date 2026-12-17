// e2e-06 Race：两路并排；第二路标"N 项未通过"且不可选；第一路标"更好的一路"；确认后 Version 1；第二路进草稿区只能看和丢弃。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, getProject, pollProject, previewFrame, projectIdFromUrl, sendFromHome } from './helpers'

test('Race：两路并排、第二路不可选、确认后出版本、未选一路进草稿', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo, 'race')
  const id = projectIdFromUrl(page.url())

  // 两张候选并排出现
  await expect(page.getByText('第一路', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('第二路', { exact: true })).toBeVisible()

  // 等两路结束、进入选择
  const choosing = await pollProject(request, id, (p) => p.race?.status === 'choosing')

  // 第二路真的没通过（数据只在内存里），标"N 项未通过"；第一路标"更好的一路"
  const lanes = choosing.race?.lanes ?? []
  const failedLane = lanes.find((l) => l.failedCount > 0)
  const bestLane = lanes.find((l) => l.best)
  expect(failedLane, '第二路应有未通过项').toBeTruthy()
  expect(bestLane, '第一路应标"更好的一路"').toBeTruthy()
  expect(failedLane?.id).not.toBe(bestLane?.id)
  await expect(page.getByText('更好的一路')).toBeVisible()
  await expect(page.getByText(/\d+ 项未通过/)).toBeVisible()
  await expect(page.getByText('赛马已结束 · 请选择一个方案').first()).toBeVisible()
  await expect(page.getByText('两路都结束了。选一个你喜欢的方案').first()).toBeVisible()

  // 未选中一路之前按钮禁用
  const pick = page.getByRole('button', { name: '就选这一路' })
  await expect(pick).toBeDisabled()

  // 没通过的第二路：单选点直接是禁用的（不变量 2：它已经是草稿），按钮保持禁用
  const lane2Radio = page.locator('label', { hasText: '第二路' }).locator('input[type=radio]')
  await expect(lane2Radio).toBeDisabled()
  await expect(pick).toBeDisabled()

  // 选第一路 → 确认框 → 确认
  await page.getByText('第一路', { exact: true }).click()
  await expect(pick).toBeEnabled({ timeout: 10_000 })
  await pick.click()
  await expect(page.getByText('就选这一路？')).toBeVisible()
  await expect(page.getByText('另一路会进入草稿区，只能看和丢弃。')).toBeVisible()
  await page.getByRole('button', { name: '确认', exact: true }).click()

  // 回到工作区：Version 1；版本数 1、草稿数 1（不变量 2：没通过的一路不进版本库）
  await expect(page.getByText('Version 1').first()).toBeVisible({ timeout: 30_000 })
  const done = await getProject(request, id)
  expect(done.versions.length).toBe(1)
  expect(done.drafts.length).toBe(1)
  // 选定之后另一路只能看和丢弃（BR-10）：原因改记"赛马未选中"、不再可继续；它没通过的项留着
  expect(done.drafts[0]?.reason).toBe('raceUnselected')
  expect(done.drafts[0]?.continuable).toBe(false)
  expect(done.drafts[0]?.failedItems.length).toBeGreaterThan(0)

  // 界面断言：按界面设计 §6.4，另一路的草稿卡片出现在对话流最后，只有"看预览"与"丢弃"
  const stream = page.locator('aside').first()
  await expect(stream.getByText('赛马未选中').first()).toBeVisible({ timeout: 10_000 })
  await expect(stream.getByRole('button', { name: '从草稿继续' })).toHaveCount(0)
  await expect(stream.getByRole('button', { name: '看预览' })).toHaveCount(1)
  await expect(stream.getByRole('button', { name: '丢弃' })).toHaveCount(1)

  // 第一路的版本仍可预览：接口取得到、沙箱可交互
  const version = done.versions[0]
  const res = await request.get(`/api/projects/${id}/artifact?ref=${version.artifactRef}`)
  expect(res.status()).toBe(200)
  expect(await res.text()).toContain('</html>')
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=input]')).toBeVisible({ timeout: 30_000 })
})
