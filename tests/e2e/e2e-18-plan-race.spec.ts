// e2e-18 计划赛马（ADR-0028）：同勾"先计划 + 赛马" → 答一次问题 → 两份计划并排（都不标"更好的一路"）
// → 选一份并确认 → 平台问"怎么实施"：单路直接出版本；两路赛马共用选中的计划、不再各写一份。
import { expect, test } from '@playwright/test'
import type { Project } from '../../shared/types/platform'
import { waitServerReady, examples, getProject, pollProject, previewFrame, projectIdFromUrl, sendFromHome } from './helpers'

test('计划赛马 → 选一份 → 单路直接实施 → Version 1', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.pomodoro, 'plan-race')
  const id = projectIdFromUrl(page.url())

  // 规格之后先问一个问题（与先计划同一步），答完才进计划赛马
  await expect(page.getByText('计时进行中刷新页面，计时器应该怎样表现？')).toBeVisible({ timeout: 30_000 })
  await page.getByText('回到初始 25:00，从新的一轮开始').click()
  await page.getByRole('button', { name: '继续' }).click()

  // 计划赛马态：两路并排、右栏是计划面板；计划没有可验证的结果，不标"更好的一路"
  await expect(page.getByText('第一路', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('第二路', { exact: true })).toBeVisible()
  await expect(page.getByText('计划赛马进行中').first()).toBeVisible()
  const choosing = await pollProject(request, id, (p) => p.race?.status === 'choosing')
  expect(choosing.race?.stage).toBe('plans')
  expect(choosing.race?.lanes.every((l) => !l.best), '两份计划都不标更好的一路').toBe(true)
  await expect(page.getByText('更好的一路')).toHaveCount(0)
  await expect(page.getByText('两份计划都完成了。选一份更符合的').first()).toBeVisible()
  // 每一路的右栏都是计划面板（四段标题在两路各出现一次）
  await expect(page.getByText('关键决定与理由').first()).toBeVisible()

  // 选第一份 → 确认框写明下一步是选实施方式
  const pick = page.getByRole('button', { name: '就选这一路' })
  await expect(pick).toBeDisabled()
  await page.getByText('第一路', { exact: true }).click()
  await expect(pick).toBeEnabled({ timeout: 10_000 })
  await pick.click()
  await expect(page.getByText('另一份计划会退出对话。确认后你再选：单路直接实施，还是两路赛马。')).toBeVisible()
  await page.getByRole('button', { name: '确认', exact: true }).click()

  // 平台合成"怎么实施"问题卡；升主的计划标已批准、不再有批准/拒绝按钮
  await expect(page.getByText('选中的这份计划怎么实施？')).toBeVisible({ timeout: 15_000 })
  const stream = page.locator('aside').first()
  await expect(stream.getByText('已批准').first()).toBeVisible({ timeout: 15_000 })
  await expect(stream.getByRole('button', { name: '批准', exact: true })).toHaveCount(0)
  await expect(stream.getByRole('button', { name: '拒绝', exact: true })).toHaveCount(0)

  // 单路直接实施 → 走完八步 → Version 1；计划只有升主的一张、不进草稿区
  await page.getByText('单路直接实施').click()
  await page.getByRole('button', { name: '继续' }).click()
  await expect(page.getByText('Version 1').first()).toBeVisible({ timeout: 30_000 })
  const done = await getProject(request, id)
  expect(done.versions.length).toBe(1)
  expect(done.drafts.length, '计划赛马不产生草稿').toBe(0)
  expect(done.cards.filter((c) => c.kind === 'plan' && !c.laneId)).toHaveLength(1)
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=count]')).toBeVisible({ timeout: 30_000 })
})

test('计划赛马 → 两路赛马再比一次：共用选中的计划出版本', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo, 'plan-race')
  const id = projectIdFromUrl(page.url())

  await expect(page.getByText('新添加的任务放在列表的哪一端？')).toBeVisible({ timeout: 30_000 })
  await page.getByText('最上面（最新的在前）').click()
  await page.getByRole('button', { name: '继续' }).click()

  await expect(page.getByText('第一路', { exact: true })).toBeVisible({ timeout: 30_000 })
  const choosing = await pollProject(request, id, (p) => p.race?.status === 'choosing')
  expect(choosing.race?.stage).toBe('plans')

  await page.getByText('第一路', { exact: true }).click()
  await page.getByRole('button', { name: '就选这一路' }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()

  // 实施也赛马：回到赛马视图，这次右栏是预览；两路共用选中的计划，各自只补一条"共用计划"说明
  await page.getByText('两路赛马再比一次').click()
  await page.getByRole('button', { name: '继续' }).click()
  await expect(page.getByText('赛马进行中').first()).toBeVisible({ timeout: 30_000 })
  const built = await pollProject(request, id, (p) => p.race?.status === 'choosing', 120_000) as Project
  expect(built.race?.stage).toBe('build')
  expect(built.race?.sharedPlanCardId, '实施赛马携带共用计划').toBeTruthy()
  // 两路都跳过计划调用：主对话只有升主的一张计划卡；未选一路的计划卡保留 laneId、不进主对话
  expect(built.cards.filter((c) => c.kind === 'plan' && !c.laneId)).toHaveLength(1)
  expect(built.cards.filter((c) => c.kind === 'plan' && c.laneId)).toHaveLength(1)
  const noteLanes = built.cards.filter((c) => c.laneId && JSON.stringify(c).includes('两路共用选中的计划'))
  expect(noteLanes).toHaveLength(2)

  // 与普通赛马一致：第一路标更好的一路，人选第一路 → Version 1
  await expect(page.getByText('更好的一路').first()).toBeVisible({ timeout: 30_000 })
  await page.getByText('第一路', { exact: true }).click()
  await page.getByRole('button', { name: '就选这一路' }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(page.getByText('Version 1').first()).toBeVisible({ timeout: 30_000 })
  const done = await getProject(request, id)
  expect(done.versions.length).toBe(1)
  const frame = previewFrame(page)
  await expect(frame.locator('[data-test=input]')).toBeVisible({ timeout: 30_000 })
})
