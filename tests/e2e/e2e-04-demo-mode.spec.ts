// e2e-04 演示模式：首页与工作区的横幅、卡片的"演示"标记、版本的"演示数据"标记、汇报第一行。
import { expect, test } from '@playwright/test'
import type { SpecCard, VersionCard } from '../../shared/types/platform'
import { waitServerReady, examples, getProject, pollProject, projectIdFromUrl, sendFromHome } from './helpers'

test('演示模式：横幅、演示标记、演示数据版本、汇报写明没有经过模型', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await expect(page.getByText('演示模式：服务端没有配置模型 Key。')).toBeVisible()

  await sendFromHome(page, examples.pomodoro)
  const id = projectIdFromUrl(page.url())

  // 工作区左栏也有提示条
  await expect(page.getByText('演示模式：服务端没有配置模型 Key。').first()).toBeVisible()

  // 走完八步，出 Version 1
  const done = await pollProject(request, id, (p) => p.run === null && p.race === null && p.versions.length >= 1)

  // 卡片带"演示"（数据层面），界面按它标出来
  const spec = done.cards.find((c) => c.kind === 'spec') as SpecCard | undefined
  expect(spec?.source).toBe('demo')
  await expect(page.getByText('演示', { exact: true }).first()).toBeVisible()
  const demoBadges = await page.getByText('演示', { exact: true }).count()
  expect(demoBadges, '多张卡片都应带"演示"标记').toBeGreaterThanOrEqual(3)

  // 版本带"演示数据"
  const versionCard = done.cards.find((c) => c.kind === 'version') as VersionCard | undefined
  expect(versionCard?.source).toBe('demo')
  const version = (await getProject(request, id)).versions[0]
  expect(version?.source).toBe('demo')
  await expect(page.getByText('演示数据').first()).toBeVisible()

  // 收尾汇报第一行（团队研讨的汇总卡也会带同一句演示说明，出现多处时任意一处可见即可）
  await expect(page.getByText('本次由内置的演示数据生成，没有经过模型。').first()).toBeVisible()

  // 模型状态接口如实报告三态
  const statusRes = await request.get('/api/model-status')
  const status = (await statusRes.json()) as { status: string; reason: string | null }
  expect(status.status).toBe('demo')
  expect(status.reason).toBe('no-key')
})
