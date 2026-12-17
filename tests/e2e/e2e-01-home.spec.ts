// e2e-01 首页：输入框可见可输入、默认中文、三条示例能填入、三个预置示例在最近项目里。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, listProjects, nameOf } from './helpers'

test('首页：输入框、示例、演示横幅与预置项目', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')

  // 默认中文：标题与输入框占位
  await expect(page.getByText('把想法做成能跑的应用')).toBeVisible()
  await expect(page.getByText('说一句话，智能体把它做出来，当场预览、继续修改。')).toBeVisible()
  const input = page.getByPlaceholder('描述你想要的应用…')
  await expect(input).toBeVisible()
  await input.fill('测试输入')
  await expect(input).toHaveValue('测试输入')
  await input.fill('')

  // 模式切换三段可见（默认选中 Build 的样式断言等应用实现后核对，这里先断言三段都在）
  for (const m of ['Build', 'Plan', 'Race']) {
    await expect(page.getByRole('button', { name: m, exact: true })).toBeVisible()
  }

  // 演示模式：顶栏状态与提示条（本服务没有配置 Key）
  await expect(page.getByText('模型：不可用 · 演示模式')).toBeVisible()
  await expect(page.getByText('演示模式：服务端没有配置模型 Key。')).toBeVisible()

  // 三条示例能填入且不自动发送
  await expect(page.getByText('试试示例')).toBeVisible()
  for (const sentence of [examples.todo, examples.pomodoro, examples.habit]) {
    await page.getByRole('button', { name: sentence }).click()
    await expect(input).toHaveValue(sentence)
    await expect(page).not.toHaveURL(/\/p\//)
    await input.fill('')
  }

  // 最近的项目：三个预置示例
  await expect(page.getByText('最近的项目')).toBeVisible()
  const projects = await listProjects(request)
  const presets = projects.filter((p) => p.preset)
  // 项目名 = 第一句话的前 20 个字（BR-18）；预置项目回放的是示例句
  expect(presets.map((p) => p.name).sort()).toEqual(
    [examples.habit, examples.todo, examples.pomodoro].map(nameOf).sort(),
  )
  for (const p of presets) {
    expect(p.versionCount, `${p.name} 应该有 Version 2`).toBe(2)
    expect(p.currentVersionNumber).toBe(2)
  }
  for (const name of [nameOf(examples.todo), nameOf(examples.pomodoro), nameOf(examples.habit)]) {
    await expect(page.getByText(name, { exact: true })).toBeVisible()
  }
  await expect(page.getByText('预置示例').first()).toBeVisible()
})
