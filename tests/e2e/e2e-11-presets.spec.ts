// e2e-11 预置示例：打开预置项目，Version 2 可预览、可交互。
import { expect, test } from '@playwright/test'
import { waitServerReady, openWorkspace, presetCard, previewFrame } from './helpers'

test('预置示例：Version 2 可预览、可交互', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')

  // 首页点开"番茄计时器"预置项目（项目名是示例句的前 20 字，卡片里有完整文字）
  const card = presetCard(page, /番茄计时器/)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.click()
  // 工作区顶栏项目名旁带"预置示例"标记
  await expect(page.getByText('预置示例').first()).toBeVisible({ timeout: 15_000 })

  // 进了工作区，项目带"预置示例"标记
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('预置示例').first()).toBeVisible()

  // 预置示例带着商量过的记录：规格之前是简报、三位被请到角色的意见与汇总（内容取自场景记录，带演示标记）
  const agentGroups = page.getByRole('group', { name: /Alice · 主助手 · (简报|汇总)$| · 意见$/ })
  await expect(agentGroups).toHaveCount(5)
  await expect(agentGroups.first()).toHaveAttribute('aria-label', 'Alice · 主助手 · 简报')
  await expect(agentGroups.last()).toHaveAttribute('aria-label', 'Alice · 主助手 · 汇总')
  await expect(agentGroups.first().getByText('演示', { exact: true })).toBeVisible()

  // 版本入口：版本列表有 Version 1 与 Version 2，当前是 Version 2
  await page.getByRole('button', { name: '版本' }).click()
  await expect(page.getByText('Version 1').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Version 2').first()).toBeVisible()
  await expect(page.getByText('当前').first()).toBeVisible()
  await page.keyboard.press('Escape')

  // 预览是 Version 2（时长选择是第一条内置修改的产物）
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=duration-15]')).toBeVisible({ timeout: 30_000 })

  // 真的可以交互：开始 → ● → 暂停 → ◐ → 重置 → ○
  await frame.locator('[data-test=start]').click()
  await expect(frame.locator('[data-test=status]')).toHaveText('●')
  await frame.locator('[data-test=pause]').click()
  await expect(frame.locator('[data-test=status]')).toHaveText('◐')
  await frame.locator('[data-test=reset]').click()
  await expect(frame.locator('[data-test=status]')).toHaveText('○')

  // 用接口再确认一次版本库
  const listRes = await request.get('/api/projects')
  const { projects } = (await listRes.json()) as { projects: { name: string; id: string; versionCount: number; preset: boolean }[] }
  const pomodoro = projects.find((p) => p.preset && p.name.includes('番茄计时器'))
  expect(pomodoro?.versionCount).toBe(2)
})
