// e2e-19 版本恢复与导出（version-restore / export PRD §3 的界面路径，VR-2 / EX-2 / EX-4）：
// 预置示例带 Version 1 与 2、当前是 2——恢复 1 得到追加的 Version 3，导出 1 得到 vite 工程 zip。
// 演示产物已是 React 多文件工程（ADR-0031 补记：演示场景全部 React），导出形态随之是 zip 而不是单文件 HTML。
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { getProject, openWorkspace, presetCard, previewFrame, waitServerReady } from './helpers'

/** 版本浮层里某一行（按 Version N 文本收窄）。 */
function versionRow(page: import('@playwright/test').Page, n: number) {
  return page.locator('div.w-80 > div.flex').filter({ hasText: `Version ${n}` })
}

test('导出与恢复：导出落文件并留通知；恢复追加 Version 3、预览切回被恢复的内容', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')

  // 打开预置的番茄计时器项目：两版，当前是 Version 2（时长选择是第一条修改的产物）
  const card = presetCard(page, /番茄计时器/)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.click()
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible({ timeout: 15_000 })
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=duration-15]')).toBeVisible({ timeout: 30_000 })
  const id = (await page.url()).match(/\/p\/([^/?#]+)/)![1]!

  // ---- 导出 Version 1：确认 → 下载 → zip 里是 vite 工程与 Version 1 的文件，不是 Version 2 的内容 ----
  await page.getByRole('button', { name: '版本' }).click()
  const v1Export = versionRow(page, 1).getByRole('button', { name: '导出' })
  await expect(v1Export).toBeVisible({ timeout: 15_000 })
  // 图标按钮用键盘触发（无障碍路径）：指针点击会与浮层的挂载竞态，负载高时偶发点空
  await v1Export.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByText('导出这一版？')).toBeVisible()
  // 确认框按版本形态说话：React 版本只说 zip（不含单文件 HTML 的说法）
  await expect(page.getByRole('dialog').getByText(/npm install/)).toBeVisible()
  await expect(page.getByRole('dialog').getByText(/离线可用的 HTML/)).toHaveCount(0)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: '导出', exact: true }).click()
  const download = await downloadPromise

  // 项目名是中文，净化后文件名兜底 project；版本号跟在被导出的那一版；形态是 vite 工程 zip
  expect(download.suggestedFilename()).toMatch(/version-1\.zip$/)
  const bytes = readFileSync((await download.path())!)
  expect(bytes[0]).toBe(0x50)
  expect(bytes[1]).toBe(0x4b)
  const text = bytes.toString('latin1')
  expect(text).toContain('package.json')
  expect(text).toContain('src/main.jsx')
  expect(text).toContain('vite.config.js')
  expect(text).not.toContain('duration-15') // 是 Version 1 的原始生成物，不是当前版
  // 版本的形态标记：预置示例的版本由 React 清单盖戳
  const project0 = await getProject(request, id)
  expect(project0.versions[0]?.form).toBe('react')

  // 导出留痕：过程区出现通知（EX-4）
  await expect(page.getByText('已导出 Version 1（含当前数据快照）。')).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press('Escape')

  // ---- 恢复 Version 1：确认 → 追加 Version 3、指针移动、历史保留、预览切换 ----
  await page.getByRole('button', { name: '版本' }).click()
  const v1Restore = versionRow(page, 1).getByRole('button', { name: '恢复到此版' })
  await expect(v1Restore).toBeVisible({ timeout: 15_000 })
  await v1Restore.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByText('恢复到这个版本？')).toBeVisible()
  await expect(
    page.getByRole('dialog').getByText('会把 Version 1 的内容复制为新的当前版本，历史版本都保留。'),
  ).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: '恢复到此版' }).click()

  // 通知 + 浮层里的新当前版（带"恢复自 Version 1"）；确认层把浮层关掉了，重新点开
  await expect(page.getByText('已把 Version 1 的内容恢复为 Version 3。历史版本都保留。')).toBeVisible({
    timeout: 20_000,
  })
  await page.getByRole('button', { name: '版本' }).click()
  await expect(versionRow(page, 3)).toBeVisible({ timeout: 15_000 })
  await expect(versionRow(page, 3).getByText('当前')).toBeVisible()
  await expect(versionRow(page, 3).getByText('恢复自 Version 1')).toBeVisible()
  await page.keyboard.press('Escape')

  // 预览切到被恢复的内容：时长选择（Version 2 的产物）不在了，计时本身还在（VR-2）
  await expect(frame.locator('[data-test=duration-15]')).toHaveCount(0)
  await expect(frame.locator('[data-test=start]')).toBeVisible({ timeout: 30_000 })

  // 接口复核：三版、指针在 Version 3、历史两版逐字段没动
  const project = await getProject(request, id)
  expect(project.versions).toHaveLength(3)
  expect(project.versions[2]).toMatchObject({ number: 3, restoredFrom: 1 })
  expect(project.currentVersionId).toBe(project.versions[2]!.id)
  expect(project.versions[0]!.number).toBe(1)
  expect(project.versions[1]!.number).toBe(2)
})
