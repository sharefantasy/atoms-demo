// e2e-15 真实模型通道（假上游）：正常、限流、截断、Key 失效四种剧本。
// 注意顺序：Key 失效的结论在服务端缓存 60 秒，所以这条放最后，避免污染后面的用例。
import { expect, test } from '@playwright/test'
import type { BuildCheckCard, NoticeCard } from '../../shared/types/platform'
import {
  fakeStats,
  previewFrame,
  sendFromHome,
  setFakeScenario,
  waitIdle,
  waitServerReady,
} from './helpers'

const SENTENCE = '做一个点击计数器，点击按钮数字加一，刷新后数字还在'

test('正常：走到 Version 1，来源不是演示，行为层验证现场执行', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'ok')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done = await waitIdle(request, createdId, 1)

  expect(done.versions.length).toBe(1)
  expect(done.versions[0]?.source).toBe('model')
  // 所有卡片都来自模型，没有切到演示的说明卡片
  const nonUser = done.cards.filter((c) => c.kind !== 'user')
  expect(nonUser.length).toBeGreaterThan(0)
  expect(nonUser.every((c) => c.source === 'model')).toBe(true)
  expect(done.cards.some((c) => c.kind === 'notice')).toBe(false)

  // 行为层验证是现场执行的：验证卡片四项来自规格并逐条通过
  const verify = done.cards.find((c) => c.kind === 'verification')
  expect(verify && verify.status === 'done').toBe(true)

  // 预览里真的可以点
  const frame = previewFrame(page)
  await frame.locator('[data-test=add]').click()
  await expect(frame.locator('[data-test=count]')).toHaveText('1')

  // 界面上没有"演示"徽标
  await expect(page.getByText('演示', { exact: true })).toHaveCount(0)
})

test('限流：界面出现"重试中"，最终成功，重试不超过 3 次', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'rate-limit')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''

  // 界面出现"重试中（第 N/3 次，…）"（顶栏运行状态后面）
  await expect(page.getByText(/重试中（第 \d\/3 次/).first()).toBeVisible({ timeout: 30_000 })

  // 最终成功
  const done = await waitIdle(request, createdId, 1)
  expect(done.versions.length).toBe(1)
  expect(done.versions[0]?.source).toBe('model')

  // 上游看到的调用数：首次构建共 3 次模型调用（规格、计划、代码），规格那次带 2 次 429 重试 → 共 5 次。
  // 重试不超过 3 次：rateLimited 应恰为 2（这是本条要验的重试上限）。
  // 上界放宽到 9：行为层验证偶发闪失时，ADR-0029 的自动恢复会合法地多花调用——每轮"路由 + 修复"各一次，
  // 两轮最多 4 次（轮次路由见 ADR-0029 补记二；假上游对路由固定回不请角色）；失控重试由 rateLimited===2 与界面断言守住。
  const stats = await fakeStats(request)
  expect(stats.calls).toBeGreaterThanOrEqual(5)
  expect(stats.calls).toBeLessThanOrEqual(9)
  expect(stats.rateLimited).toBe(2)
})

test('截断：构建层检查"输出完整"不通过、进草稿、不切演示模式', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'truncated')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done = await waitIdle(request, createdId, 0)

  // 没有版本，进了草稿（原因：构建层检查不通过）
  expect(done.versions.length).toBe(0)
  expect(done.drafts.length).toBeGreaterThanOrEqual(1)
  expect(done.drafts[0]?.reason).toBe('buildCheck')

  // 检查卡片里"输出完整"一项不通过
  const check = done.cards.find((c) => c.kind === 'buildCheck') as BuildCheckCard | undefined
  expect(check).toBeTruthy()
  const completeItem = check?.items.find((i) => i.label === '输出完整')
  expect(completeItem?.passed).toBe(false)

  // 不切演示模式：没有说明卡片，卡片都是模型来源
  expect(done.cards.some((c) => c.kind === 'notice')).toBe(false)
  const nonUser = done.cards.filter((c) => c.kind !== 'user')
  expect(nonUser.every((c) => c.source === 'model')).toBe(true)

  // 界面：草稿卡片写明原因；没有"演示"徽标
  await expect(page.getByText('构建层检查不通过').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('演示', { exact: true })).toHaveCount(0)
})

test('Key 失效：说明卡片出现，之后的内容带"演示"，流程走完出版本', async ({ page, request }) => {
  await waitServerReady(request)
  await setFakeScenario(request, 'key-invalid')
  await page.goto('/')
  await sendFromHome(page, SENTENCE)
  const createdId = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done = await waitIdle(request, createdId, 1)

  // 说明卡片（系统提示）：模型不可用，已切到演示
  const noticeIdx = done.cards.findIndex((c) => c.kind === 'notice')
  expect(noticeIdx, '应该有一张说明卡片').toBeGreaterThanOrEqual(0)
  const notice = done.cards[noticeIdx] as NoticeCard
  expect(notice.text).toContain('演示')

  // 之后的卡片带"演示"标记
  const after = done.cards.slice(noticeIdx + 1).filter((c) => c.kind !== 'user')
  expect(after.length).toBeGreaterThan(0)
  expect(after.every((c) => c.source === 'demo')).toBe(true)

  // 流程走完出 Version 1（演示来源），检查照常执行
  expect(done.versions.length).toBe(1)
  expect(done.versions[0]?.source).toBe('demo')
  const check = done.cards.find((c) => c.kind === 'buildCheck')
  expect(check && check.status === 'done').toBe(true)

  // 界面：说明文字与演示徽标、Version 1
  await expect(page.getByText('模型暂时不可用，已切换到演示模式').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('演示', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Version 1').first()).toBeVisible()
})
