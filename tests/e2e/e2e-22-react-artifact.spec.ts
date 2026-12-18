// e2e-22 React 多文件工程全链路（ADR-0031，预登记判据 RA-3 / RA-4 / RA-5）：
// 假上游回 React 文件清单 → Version 1 落库 → 预览可交互、刷新后 localStorage 数据仍在（垫片组合，ADR-0030）
// → 跟进补丁带 path 精确改文件 → Version 2 → 导出 zip，解包是 vite 标准工程。
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Project } from '../../shared/types/platform'
import { getProject, previewFrame, sendFromHome, setFakeScenario, waitIdle, waitServerReady } from './helpers'

const SENTENCE = '做一个 React 计数器，点击按钮数字加一，刷新后数字还在'

function versionRow(page: import('@playwright/test').Page, n: number) {
  return page.locator('div.w-80 > div.flex').filter({ hasText: `Version ${n}` })
}

test('React 工程：生成、预览与持久化、补丁改文件、导出 zip', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'react')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done: Project = await waitIdle(request, createdId, 1)

  // Version 1：模型来源；生成卡片按 React 工程汇报
  expect(done.versions).toHaveLength(1)
  expect(done.versions[0]?.source).toBe('model')
  const gen = done.cards.find((c) => c.kind === 'activity' && c.items.join(' ').includes('React 工程'))
  expect(gen).toBeTruthy()

  // 预览里可交互；localStorage 经垫片按项目落库，重载预览后数据仍在（RA-3）
  const frame = previewFrame(page)
  await frame.locator('[data-test=add]').click()
  await frame.locator('[data-test=add]').click()
  await expect(frame.locator('[data-test=count]')).toHaveText('2')
  await page.reload()
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible({ timeout: 15_000 })
  const frame2 = previewFrame(page)
  await expect(frame2.locator('[data-test=count]')).toHaveText('2', { timeout: 20_000 })

  // 跟进修改：补丁带 path，精确改 src/App.jsx → Version 2（RA-4）
  await page.getByPlaceholder('追加一句修改，或问一个问题…').fill('在计数器下面加一行说明文字')
  await page.getByRole('button', { name: '发送' }).click()
  const done2: Project = await waitIdle(request, createdId, 2)
  expect(done2.versions).toHaveLength(2)
  const frame3 = previewFrame(page)
  await expect(frame3.locator('[data-test=note]')).toBeVisible({ timeout: 20_000 })
  await expect(frame3.locator('[data-test=count]')).toBeVisible()

  // 导出 Version 2：zip 落文件，解包含 vite 标准工程（RA-5）
  await page.getByRole('button', { name: '版本' }).click()
  const v2Export = versionRow(page, 2).getByRole('button', { name: '导出' })
  await expect(v2Export).toBeVisible({ timeout: 15_000 })
  await v2Export.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByText(/打包下载/)).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: '导出', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/version-2\.zip$/)
  const bytes = readFileSync((await download.path())!)
  // zip 魔数 PK\x03\x04；条目名以明文出现在 store 段
  expect(bytes[0]).toBe(0x50)
  expect(bytes[1]).toBe(0x4b)
  const text = bytes.toString('latin1')
  expect(text).toContain('package.json')
  expect(text).toContain('src/main.jsx')
  expect(text).toContain('vite.config.js')
  // 通知留痕
  await expect(page.getByText('已导出 Version 2（含当前数据快照）。')).toBeVisible({ timeout: 20_000 })
})

test('React 工程的行为层验证照常执行：验证卡片四项通过、无演示标记', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'react')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done = await waitIdle(request, createdId, 1)
  const verify = done.cards.find((c) => c.kind === 'verification')
  expect(verify && verify.status).toBe('done')
  expect(done.cards.some((c) => c.kind === 'notice')).toBe(false)
  const project = await getProject(request, createdId)
  expect(project.versions[0]?.source).toBe('model')
})
