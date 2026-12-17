// e2e-14 窄屏 375px：上下堆叠、预览在上；运行状态在过程区顶部；停止在输入卡片里；可点控件不小于 44px。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, previewFrame, sendFromHome, waitIdle } from './helpers'

test('窄屏：预览在上、运行状态在过程区顶部、停止在输入卡片', async ({ page, request }) => {
  await waitServerReady(request)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const projectId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''

  // ---- 生成中 ----
  const running = page.getByText(/第 \d\/8 步/).locator('visible=true').first()
  await expect(running).toBeVisible({ timeout: 30_000 })
  const runningBox = await running.boundingBox()
  expect(runningBox).toBeTruthy()

  // 还没有版本：预览区是空状态，它应该在运行状态（过程区顶部）的上面
  const emptyPreview = page.getByText('版本出现后，这里就是预览。')
  await expect(emptyPreview).toBeVisible()
  const emptyBox = await emptyPreview.boundingBox()
  expect(emptyBox).toBeTruthy()
  expect(emptyBox!.y).toBeLessThan(runningBox!.y)

  // 停止与发送在吸底的输入卡片里，高度不小于 44px
  const stop = page.getByRole('button', { name: '停止' })
  await expect(stop).toBeVisible()
  const stopBox = await stop.boundingBox()
  expect(stopBox).toBeTruthy()
  expect(stopBox!.height).toBeGreaterThanOrEqual(44)
  expect(stopBox!.y).toBeGreaterThan(runningBox!.y)
  const send = page.getByRole('button', { name: '发送' })
  await expect(send).toBeVisible()
  const sendBox = await send.boundingBox()
  expect(sendBox).toBeTruthy()
  expect(sendBox!.height).toBeGreaterThanOrEqual(44)

  // ---- 走完之后：预览 iframe 在上、输入卡片在下 ----
  await waitIdle(request, projectId, 1)
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=input]')).toBeVisible({ timeout: 30_000 })
  const iframeBox = await page.locator('iframe[title="生成物的预览"]').boundingBox()
  expect(iframeBox).toBeTruthy()
  const composerBox = await page.getByPlaceholder('追加一句修改，或问一个问题…').boundingBox()
  expect(composerBox).toBeTruthy()
  expect(iframeBox!.y).toBeLessThan(composerBox!.y)

  // 版本按钮在窄屏下只剩图标，但必须有无障碍名称——读屏软件要能念出"版本"，键盘也能打开
  const versions = page.getByRole('button', { name: '版本' })
  await expect(versions).toBeEnabled()
  await versions.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Version 1').first()).toBeVisible()
  await page.keyboard.press('Escape')
})
