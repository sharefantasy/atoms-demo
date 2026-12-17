// e2e-02 Build 主流程：卡片按序出现、沙箱里真的添加一条任务、刷新预览后还在、平台落库、收尾汇报三段。
import { expect, test } from '@playwright/test'
import type { BuildCheckCard, ReportCard, SpecCard, VerificationCard, VersionCard } from '../../shared/types/platform'
import { waitServerReady, examples, getAppData, getProject, nthIndexOf, pollProject, previewFrame, projectIdFromUrl, sendFromHome } from './helpers'

test('Build 主流程：卡片顺序、沙箱加任务、刷新仍在、汇报三段', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = projectIdFromUrl(page.url())

  // 等跑完：出 Version 1
  const done = await pollProject(request, id, (p) => p.run === null && p.race === null && p.versions.length >= 1)

  // ---- 卡片顺序（以接口落库的卡片为准）：user → spec → … → buildCheck → verification → version → report ----
  const kinds = done.cards.map((c) => c.kind)
  expect(kinds[0]).toBe('user')
  expect(nthIndexOf(kinds, 'spec')).toBeGreaterThanOrEqual(0)
  expect(nthIndexOf(kinds, 'spec')).toBeLessThan(nthIndexOf(kinds, 'buildCheck'))
  expect(nthIndexOf(kinds, 'buildCheck')).toBeLessThan(nthIndexOf(kinds, 'verification'))
  expect(nthIndexOf(kinds, 'verification')).toBeLessThan(nthIndexOf(kinds, 'version'))
  expect(nthIndexOf(kinds, 'version')).toBeLessThan(nthIndexOf(kinds, 'report'))

  // 检查与验证真的通过（现场执行的证据）
  const check = done.cards.find((c) => c.kind === 'buildCheck') as BuildCheckCard | undefined
  expect(check?.status).toBe('done')
  const verify = done.cards.find((c) => c.kind === 'verification') as VerificationCard | undefined
  expect(verify?.status).toBe('done')
  expect(verify?.items.every((i) => i.passed)).toBe(true)

  // ---- 界面上各卡片按序出现 ----
  await expect(page.getByText('Alice · 主助手 · 规格')).toBeVisible()
  await expect(page.getByText('构建层检查')).toBeVisible()
  await expect(page.getByText('行为层验证')).toBeVisible()
  await expect(page.getByText('Version 1').first()).toBeVisible()
  await expect(page.getByText('收尾汇报')).toBeVisible()

  // ---- 在预览沙箱里添加一条任务 ----
  const frame = previewFrame(page)
  await frame.locator('[data-test=input]').fill('E2E 添加的任务')
  await frame.locator('[data-test=add]').click()
  await expect(frame.locator('[data-test=task]', { hasText: 'E2E 添加的任务' })).toBeVisible()

  // ---- 刷新预览后任务还在 ----
  await page.getByRole('button', { name: '刷新' }).click()
  await expect(frame.locator('[data-test=task]', { hasText: 'E2E 添加的任务' })).toBeVisible({ timeout: 30_000 })

  // ---- 数据确实落到了平台 ----
  const value = await getAppData(request, id, 'todo.tasks')
  expect(value).toContain('E2E 添加的任务')

  // ---- 收尾汇报固定三段；已验证段逐条对照完成标准 ----
  await expect(page.getByText('改了什么')).toBeVisible()
  await expect(page.getByText('已验证')).toBeVisible()
  await expect(page.getByText('未验证与建议下一步')).toBeVisible()
  const spec = done.cards.find((c) => c.kind === 'spec') as SpecCard | undefined
  expect(spec).toBeTruthy()
  const report = done.cards.find((c) => c.kind === 'report') as ReportCard | undefined
  expect(report?.verified.length).toBe(spec?.criteria.length)
  for (const criterion of spec?.criteria ?? []) {
    await expect(page.getByText(criterion).first()).toBeVisible()
  }

  // 版本卡片与版本库一致
  const versionCard = done.cards.find((c) => c.kind === 'version') as VersionCard | undefined
  const project = await getProject(request, id)
  expect(versionCard?.versionId).toBe(project.versions[0]?.id)
})
