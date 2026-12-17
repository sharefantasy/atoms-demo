// e2e-08 刷新：生成中刷新状态还在；生成后重开，项目、对话、版本都在。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, getProject, openWorkspace, sendFromHome, waitIdle } from './helpers'

test('刷新与重开：运行状态、对话、版本都在', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''

  // 生成中刷新：运行状态还在
  await expect(page.getByText(/第 \d\/8 步/).first()).toBeVisible({ timeout: 30_000 })
  await page.reload()
  await expect(page.getByText(/第 \d\/8 步/).first()).toBeVisible({ timeout: 30_000 })
  // 已出现的卡片还在
  await expect(page.getByText('Alice · 主助手 · 规格')).toBeVisible({ timeout: 15_000 })

  // 等跑完（页面在场，行为层验证由隐藏沙箱执行）
  await waitIdle(request, id, 1)

  // 重开（回到首页再进来）
  await page.goto('/')
  await openWorkspace(page, id)

  // 项目、对话、版本都在
  await expect(page.getByText('Alice · 主助手 · 规格')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('构建层检查')).toBeVisible()
  await expect(page.getByText('行为层验证')).toBeVisible()
  await expect(page.getByText('Version 1').first()).toBeVisible()
  await expect(page.getByText('收尾汇报')).toBeVisible()
  const done = await getProject(request, id)
  expect(done.versions.length).toBe(1)
  expect(done.versions[0]?.number).toBe(1)
})
