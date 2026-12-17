// e2e-07 追加内置修改：变更规格卡片、Version 2、预览出现新功能（筛选按钮）。
import { expect, test } from '@playwright/test'
import type { ChangeSpecCard } from '../../shared/types/platform'
import { waitServerReady, composer, editFilter, examples, pollProject, previewFrame, sendFromHome, waitIdle } from './helpers'

test('追加内置修改：变更规格、Version 2、预览是新内容', async ({ page, request }) => {
  await waitServerReady(request)
  // 先走一遍首次生成（从首页发送：工作区在运行开始前挂载，行为层验证才有沙箱执行）
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const projectId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const first = await waitIdle(request, projectId, 1)
  expect(first.versions.length).toBe(1)

  // 追加内置修改
  await composer(page).fill(editFilter)
  await page.getByRole('button', { name: '发送' }).click()

  // 变更规格卡片
  await expect(page.getByText('这次改什么')).toBeVisible({ timeout: 30_000 })
  const done = await waitIdle(request, projectId, 2)

  // Version 2 进了版本库
  expect(done.versions.length).toBe(2)
  expect(done.versions[1]?.number).toBe(2)
  await expect(page.getByText('Version 2').first()).toBeVisible({ timeout: 30_000 })
  const changeSpec = done.cards.filter((c) => c.kind === 'changeSpec') as ChangeSpecCard[]
  expect(changeSpec.length).toBeGreaterThanOrEqual(1)

  // 预览是新内容：筛选按钮出现，且能真的筛选
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=filter-all]')).toBeVisible({ timeout: 30_000 })
  await frame.locator('[data-test=filter-done]').click()
  // 示例数据里有 2 条已完成
  await expect(frame.locator('[data-test=task]')).toHaveCount(2)
  await frame.locator('[data-test=filter-active]').click()
  await expect(frame.locator('[data-test=task]')).toHaveCount(2)
  await frame.locator('[data-test=filter-all]').click()
  await expect(frame.locator('[data-test=task]')).toHaveCount(4)

  // 预览工具栏指向 Version 2
  await expect(page.getByText('Version 2').first()).toBeVisible()
})
