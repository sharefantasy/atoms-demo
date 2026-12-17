// e2e-03 生成中停止：草稿卡片可继续、能看预览；丢弃后版本数不变；界面上没有"转为版本"。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, getProject, pollProject, projectIdFromUrl, sendFromHome } from './helpers'

test('生成中点停止：草稿、看预览、丢弃、无转正入口', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = projectIdFromUrl(page.url())

  // 顶栏出现运行状态
  await expect(page.getByText(/第 \d\/8 步/).first()).toBeVisible({ timeout: 30_000 })

  // 等构建走完第 5 步（产物已存在、验证进行中），再点停止——这样草稿能带出预览。
  // 若不幸运行已结束则本轮失败，重跑即可（用例窗口有几秒，正常情况停得下来）。
  await pollProject(request, id, (p) => p.run !== null && (p.run.step >= 6 || p.run.waitingFor === 'verification'))
  const stopButton = page.getByRole('button', { name: '停止' })
  await expect(stopButton).toBeVisible()
  await stopButton.click()

  // 草稿卡片出现，运行结束
  const withDraft = await pollProject(request, id, (p) => p.run === null && p.drafts.length >= 1, 30_000)
  expect(withDraft.versions.length, '停止不产生版本').toBe(0)
  const draft = withDraft.drafts[0]
  expect(draft.reason).toBe('stopped')

  // 草稿卡片的原因与操作
  await expect(page.getByText('草稿', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('已停止').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '从草稿继续' })).toBeVisible()
  await expect(page.getByText(/停在第 \d 步/).first()).toBeVisible()

  // 看预览：右栏出现草稿丝带
  await expect(page.getByRole('button', { name: '看预览' })).toBeVisible()
  await page.getByRole('button', { name: '看预览' }).click()
  await expect(page.getByText('草稿预览 · 没有通过检查，不是版本')).toBeVisible()
  const back = page.getByRole('main').getByRole('button', { name: '返回当前版本' })
  await expect(back).toBeVisible()
  await back.click()

  // 丢弃：确认框 → 已丢弃
  await page.getByRole('button', { name: '丢弃', exact: true }).click()
  await expect(page.getByText('丢弃这份草稿？')).toBeVisible()
  await expect(page.getByText('不会影响任何版本。')).toBeVisible()
  await page.getByRole('button', { name: '确认丢弃' }).click()
  await expect(page.getByText('已丢弃').first()).toBeVisible({ timeout: 15_000 })

  // 版本数不变；草稿不能转正
  const after = await getProject(request, id)
  expect(after.versions.length).toBe(0)
  await expect(page.getByText('转为版本')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /转为版本/ })).toHaveCount(0)
})
