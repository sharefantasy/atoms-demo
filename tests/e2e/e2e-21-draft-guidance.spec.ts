// e2e-21 草稿卡片：每种原因有一句说明，三个操作各有一句含义；同一句需求第二次进草稿时写出次数，
// "换个说法重新提"把原句放回输入框，不会自己发出去。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, getProject, pollProject, projectIdFromUrl, sendFromHome, composer } from './helpers'

test('草稿卡片说清原因与操作；第二次进草稿提示换个说法重新提', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = projectIdFromUrl(page.url())
  await expect(page.getByText(/第 \d\/8 步/).first()).toBeVisible({ timeout: 30_000 })

  // 第一次停止：与 e2e-03 同样的时机——构建走完第 5 步再停，草稿能带出预览。
  // 必须等到验证卡片已经出现再停（React 场景下步骤推进比卡片的落库更快，只看步数会停在卡片出现之前）
  await pollProject(request, id, (p) => p.run !== null && (p.run.step >= 6 || p.run.waitingFor === 'verification') && p.cards.some((c) => c.kind === 'verification'))
  await page.getByRole('button', { name: '停止' }).click()
  const first = await pollProject(request, id, (p) => p.run === null && p.drafts.length >= 1, 30_000)
  expect(first.drafts[0].reason).toBe('stopped')

  // 停止之后，这一轮的行为层验证卡片不再转圈：写"已停止"，没跑到的项也写"已停止"而不是"不通过"
  const verify = page.locator('[data-test=verification-card]').last()
  await expect(verify.getByText('已停止').first()).toBeVisible()
  await expect(verify.locator('.animate-spin')).toHaveCount(0)
  await expect(verify.getByText('不通过')).toHaveCount(0)

  // 原因有一句说明，三个操作各有一句含义；第一次进草稿不提示次数
  await expect(page.getByText('你点了停止，做到一半的内容留在这里，可以接着做。')).toBeVisible()
  await expect(page.getByText('从草稿继续：让智能体从停下的那一步接着做，沿用同一份完成标准。')).toBeVisible()
  await expect(page.getByText('看预览：看这份没有通过的内容现在是什么样子。')).toBeVisible()
  await expect(page.getByText('丢弃：只丢掉这份草稿，现有版本不受影响。')).toBeVisible()
  const attempts = page.locator('[data-test=draft-attempts]')
  await expect(attempts).toHaveCount(0)
  await expect(page.getByRole('button', { name: '换个说法重新提' })).toHaveCount(0)

  // 从草稿继续，运行一开始就再停一次：同一句需求的第二份草稿
  await page.getByRole('button', { name: '从草稿继续' }).click()
  await pollProject(request, id, (p) => p.run !== null)
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible()
  await page.getByRole('button', { name: '停止' }).click()
  const second = await pollProject(request, id, (p) => p.run === null && p.drafts.length >= 2, 30_000)
  expect(second.drafts[1].messageText).toBe(first.drafts[0].messageText)

  // 次数提示；"换个说法重新提"只把原句放回输入框，不发起运行
  await expect(attempts).toHaveText('这句话已经进过 2 次草稿。继续会沿用同一份完成标准；也可以换一种说法重新提。')
  await page.getByRole('button', { name: '换个说法重新提' }).click()
  await expect(composer(page)).toHaveValue(examples.todo)
  const after = await getProject(request, id)
  expect(after.run).toBeNull()
  expect(after.drafts).toHaveLength(2)
})
