// e2e-13 上限（独立服务：LIMIT_GENERATIONS_PER_HOUR=2、LIMIT_QUEUE_LENGTH=2）：
// 字数到上限原位说明；超过每小时次数原位说明多久后再试；空输入发送禁用。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples } from './helpers'

test('上限：字数原位说明、次数超限原位说明', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  const input = page.getByPlaceholder('描述你想要的应用…')
  const send = page.getByRole('button', { name: '发送' })

  // 空输入时发送禁用（界面设计 §3.3：空时发送禁用）
  await expect(send).toBeDisabled()

  // ---- 字数上限：粘贴 2001 字 ----
  await input.fill('长'.repeat(2001))
  await expect(input).toHaveValue(/^(长){2000}$/)
  await expect(page.getByText('已经到字数上限。')).toBeVisible()
  // 多出来的部分没有进去（maxlength 截断），输入内容保持
  await input.fill('')

  // ---- 用接口消耗掉每小时 2 次的额度 ----
  const first = await request.post('/api/projects', { data: { text: examples.todo, mode: 'build' } })
  expect(first.status()).toBe(200)
  const second = await request.post('/api/projects', { data: { text: examples.habit, mode: 'build' } })
  expect(second.status()).toBe(200)

  // 接口上的第三次也应该被拒：429 rate-limited，带几分钟后再试的参数
  const rejected = await request.post('/api/projects', { data: { text: examples.pomodoro, mode: 'build' } })
  expect(rejected.status()).toBe(429)
  const rejBody = (await rejected.json()) as { error: { code: string; params: { minutes?: number } } }
  expect(rejBody.error.code).toBe('rate-limited')
  expect(rejBody.error.params.minutes).toBeGreaterThanOrEqual(1)

  // ---- 界面上的发送同样被拒：原位说明，输入保留 ----
  await input.fill('再来一个应用')
  await send.click()
  await expect(page).not.toHaveURL(/\/p\//)
  await expect(page.getByText(/发起太频繁，请 \d+ 分钟后再试/).first()).toBeVisible({ timeout: 15_000 })
  await expect(input).toHaveValue('再来一个应用')
})
