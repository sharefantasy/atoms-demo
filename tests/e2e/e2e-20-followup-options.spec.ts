// e2e-20 跟进轮的组合选项（ADR-0028 B5–B7）：跟进输入区的两个开关；先计划出变更计划、批准后才打补丁；赛马两路各出各的补丁。
import { expect, test } from '@playwright/test'
import { composer, editFilter, examples, getProject, pollProject, previewFrame, projectIdFromUrl, sendFromHome, waitIdle, waitServerReady } from './helpers'

test.beforeEach(async ({ request }) => {
  await waitServerReady(request)
})

test('跟进轮先计划：变更计划批准后出 Version 2，批准前没有构建层检查', async ({ page, request }) => {
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = projectIdFromUrl(page.url())
  await waitIdle(request, id)

  // 跟进输入区勾"先计划"，发一句修改
  const plan = page.getByRole('checkbox', { name: '先计划' })
  await expect(plan).toBeVisible()
  await plan.check()
  await composer(page).fill(editFilter)
  await composer(page).press('Enter')

  // 变更规格 + 变更计划都在等批准（两卡各写一遍摘要）；批准之前没有构建层检查、没有新版本
  await expect(page.getByText('等待你的批准')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('在待办清单里加一个筛选', { exact: false }).first()).toBeVisible()
  const waiting = await pollProject(request, id, (p) => p.run?.waitingFor === 'approval')
  expect(waiting.cards.some((c) => c.kind === 'buildCheck' && c.runId === waiting.run?.id)).toBe(false)
  expect(waiting.versions.length).toBe(1)
  // 刷新停在等待批准
  await page.reload()
  await expect(page.getByText('等待你的批准')).toBeVisible({ timeout: 15_000 })

  // 批准 → 打补丁 → Version 2，预览出现筛选按钮（exact：选项的 ⓘ 说明 aria 里也含"批准"）
  await page.getByRole('button', { name: '批准', exact: true }).click()
  const done = await pollProject(request, id, (p) => p.run === null && p.race === null && p.versions.length >= 2)
  expect(done.versions.length).toBe(2)
  expect(done.cards.some((c) => c.kind === 'buildCheck' && c.runId === waiting.run?.id)).toBe(true)
  await expect(page.getByText('Version 2').first()).toBeVisible({ timeout: 30_000 })
  await expect(previewFrame(page).locator('[data-test=filter-all]')).toBeVisible({ timeout: 30_000 })
})

test('跟进轮赛马：两路各出各的补丁并排，选一路确认出 Version 2', async ({ page, request }) => {
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = projectIdFromUrl(page.url())
  await waitIdle(request, id)

  const race = page.getByRole('checkbox', { name: '赛马' })
  await race.check()
  await composer(page).fill(editFilter)
  await composer(page).press('Enter')

  // 变更规格共用一次判定（赛马期间过程区由候选并排占着，规格以落库为准）；两路并排
  const choosing = await pollProject(request, id, (p) => p.race?.status === 'choosing', 120_000)
  expect(choosing.cards.some((c) => c.kind === 'changeSpec')).toBe(true)
  const lanes = choosing.race?.lanes ?? []
  expect(lanes).toHaveLength(2)
  // 两路产物的补丁不同（第二路是变体），都通过后按大小标"更好的一路"
  const best = lanes.find((l) => l.best)
  expect(best, '两路都通过时应标出更好的一路').toBeTruthy()
  await expect(page.getByText('更好的一路')).toBeVisible()
  await expect(page.getByText('赛马已结束 · 请选择一个方案').first()).toBeVisible()

  const pick = page.getByRole('button', { name: '就选这一路' })
  await page.getByText(best!.index === 0 ? '第一路' : '第二路', { exact: true }).click()
  await expect(pick).toBeEnabled({ timeout: 10_000 })
  await pick.click()
  await page.getByRole('button', { name: '确认', exact: true }).click()

  const done = await pollProject(request, id, (p) => p.race === null && p.versions.length >= 2)
  expect(done.versions.length).toBe(2)
  expect(done.versions[1]?.title).toBe('在待办清单里加一个筛选：全部、未完成、已完成。')
  await expect(page.getByText('Version 2').first()).toBeVisible({ timeout: 30_000 })
  await expect(previewFrame(page).locator('[data-test=filter-all]')).toBeVisible({ timeout: 30_000 })
})
