// e2e-09 语言切换：首次打开是中文；切英文后界面文案全部切换、卡片内容不丢；再切回。
import { expect, test } from '@playwright/test'
import { examples, presetCard, waitServerReady } from './helpers'

test('语言切换：中文 → 英文 → 中文，卡片内容不丢', async ({ page }) => {
  await waitServerReady(page.request)
  await page.goto('/')

  // 默认中文
  await expect(page.getByText('一句话交办，全程有交代')).toBeVisible()

  // 切到英文：首页文案全部切换
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByText('Hand it off in one sentence. Every step accounted for.')).toBeVisible()
  await expect(page.getByText('Recent projects')).toBeVisible()
  await expect(page.getByText('Try an example')).toBeVisible()
  await expect(page.getByText('一句话交办，全程有交代')).toHaveCount(0)

  // 刷新后保持英文
  await page.reload()
  await expect(page.getByText('Hand it off in one sentence. Every step accounted for.')).toBeVisible({ timeout: 15_000 })

  // 打开一个预置项目（必须是带"预置示例"徽标的那张，别的项目可能同名）：
  // 界面是英文，卡片内容不丢（内容语言跟项目，还是中文）
  await presetCard(page, /待办清单/).click()
  await expect(page.getByRole('link', { name: 'Home' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Alice · Assistant · Spec').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Demo').first()).toBeVisible()
  // 卡片内容还是中文
  await expect(page.getByText('做一个单页待办清单：能添加任务、勾选完成、删除任务，数据保存在预览环境里，刷新后不丢。')).toBeVisible()

  // 版本入口、运行状态等固定文案
  await expect(page.getByRole('button', { name: 'Versions' })).toBeVisible()

  // 切回中文
  await page.getByRole('button', { name: '中文' }).click()
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible()
  await expect(page.getByText('Alice · 主助手 · 规格').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Assistant · Spec')).toHaveCount(0)
})
