// e2e-16 团队研讨（演示模式，ADR-0022、0023）：一次发言一张卡片，带头像与分工徽标，带"演示"标记；
// 没有调用模型，所以不出现"每位角色各自调用了一次模型"的说明；规格卡片跟在研讨之后；
// 刷新后都在；界面语言切换时固定文案跟着换；系统"减少动效"打开时入场不动。
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AgentCard, Project } from '../../shared/types/platform'
import { examples, getProject, projectIdFromUrl, sendFromHome, waitIdle, waitServerReady } from './helpers'

const agentsOf = (p: Project): AgentCard[] => p.cards.filter((c): c is AgentCard => c.kind === 'agent')

async function runTodo(page: Page, request: Parameters<typeof waitIdle>[0]): Promise<Project> {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  return waitIdle(request, projectIdFromUrl(page.url()), 1)
}

const top = async (locator: Locator): Promise<number> => (await locator.boundingBox())!.y

test.describe('团队研讨（演示模式）', () => {
  test('一次发言一张卡片：简报 → 四位角色 → 汇总，带头像、徽标与演示标记；之后才是规格', async ({ page, request }) => {
    const done = await runTodo(page, request)

    // ---- 数据层：顺序、状态与来源 ----
    const agents = agentsOf(done)
    expect(agents.map((c) => `${c.part}:${c.role}:${c.status}`)).toEqual([
      'brief:main:done',
      'perspective:product:done',
      'perspective:design:done',
      'perspective:engineer:done',
      'perspective:verifier:done',
      'assembly:main:done',
    ])
    expect(agents.every((c) => c.source === 'demo')).toBe(true)
    expect(agents[0]?.invited).toEqual(['product', 'design', 'engineer', 'verifier'])
    expect(agents.at(-1)?.dispositions).toHaveLength(4)
    // 一开始就是演示模式：没有失败的卡片，也没有"已切换到演示模式"的说明
    expect(agents.some((c) => c.status !== 'done')).toBe(false)
    expect(done.cards.some((c) => c.kind === 'notice')).toBe(false)
    const kinds = done.cards.map((c) => c.kind)
    expect(kinds.indexOf('spec')).toBeGreaterThan(kinds.lastIndexOf('agent'))

    // ---- 界面：每张发言卡片是一个带名字的组 ----
    const brief = page.getByRole('group', { name: 'Alice · 主助手 · 简报' })
    await expect(brief).toBeVisible()
    await expect(brief.getByText('简报', { exact: true })).toBeVisible()
    await expect(brief.getByText('演示', { exact: true })).toBeVisible()
    await expect(brief.getByText('完成', { exact: true })).toBeVisible()
    await expect(brief.getByText('请大家一起看：')).toBeVisible()
    for (const name of ['Bob', 'Carol', 'Dave', 'Eve']) await expect(brief.getByText(name, { exact: true })).toBeVisible()

    const bob = page.getByRole('group', { name: 'Bob · 产品 · 意见' })
    const carol = page.getByRole('group', { name: 'Carol · 设计 · 意见' })
    const dave = page.getByRole('group', { name: 'Dave · 工程 · 意见' })
    const eve = page.getByRole('group', { name: 'Eve · 验证 · 意见' })
    for (const card of [bob, carol, dave, eve]) {
      await expect(card).toBeVisible()
      await expect(card.getByText('意见', { exact: true })).toBeVisible()
      await expect(card.getByText('演示', { exact: true })).toBeVisible()
    }
    await expect(bob.getByText(agents[1]!.text)).toBeVisible()

    const assembly = page.getByRole('group', { name: 'Alice · 主助手 · 汇总' })
    await expect(assembly).toBeVisible()
    await expect(assembly.getByText('汇总', { exact: true })).toBeVisible()
    await expect(assembly.getByText('采纳', { exact: true }).first()).toBeVisible()
    // 演示模式没有调用模型：说明行写的是演示数据，不是"每位角色各自调用了一次模型"（收尾汇报的演示说明是另一句，不重复）
    await expect(assembly.getByText('演示数据：这些发言来自内置的示例，没有调用模型。')).toBeVisible()
    await expect(page.getByText('每位角色各自调用了一次模型')).toHaveCount(0)
    await expect(page.getByText('思考中')).toHaveCount(0)

    // 签名：规格卡片与活动卡片也带头像与名字
    await expect(page.getByText('Alice · 主助手 · 规格')).toBeVisible()
    await expect(page.getByText('Dave · 工程', { exact: true }).first()).toBeVisible()

    // 先后顺序：简报在最上，角色依次，汇总之后才是规格
    const spec = page.getByText('Alice · 主助手 · 规格')
    expect(await top(brief)).toBeLessThan(await top(bob))
    expect(await top(bob)).toBeLessThan(await top(carol))
    expect(await top(carol)).toBeLessThan(await top(dave))
    expect(await top(dave)).toBeLessThan(await top(eve))
    expect(await top(eve)).toBeLessThan(await top(assembly))
    expect(await top(assembly)).toBeLessThan(await top(spec))

    // ---- 刷新后都在 ----
    await page.reload()
    await expect(page.getByRole('group', { name: 'Alice · 主助手 · 简报' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('group', { name: 'Eve · 验证 · 意见' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Alice · 主助手 · 汇总' })).toBeVisible()
  })

  test('界面语言切换：分工、徽标、处置与说明行跟着换，卡片内容不换', async ({ page, request }) => {
    await runTodo(page, request)
    const id = projectIdFromUrl(page.url())
    const briefText = agentsOf(await getProject(request, id))[0]!.text

    // 切到英文
    await page.getByRole('button', { name: 'EN', exact: true }).click()
    const brief = page.getByRole('group', { name: 'Alice · Assistant · Brief' })
    await expect(brief).toBeVisible()
    await expect(brief.getByText('Brief', { exact: true })).toBeVisible()
    await expect(brief.getByText('Demo', { exact: true })).toBeVisible()
    await expect(brief.getByText('Asking: ')).toBeVisible()
    const assembly = page.getByRole('group', { name: 'Alice · Assistant · Summary' })
    await expect(assembly.getByText('Adopted', { exact: true }).first()).toBeVisible()
    await expect(assembly.getByText('Demo data: these remarks come from the built-in example; no model was called.')).toBeVisible()
    await expect(page.getByText('每位角色各自调用了一次模型')).toHaveCount(0)
    // 卡片内容是数据带的，不随界面语言变
    await expect(brief.getByText(briefText)).toBeVisible()
    await expect(page.getByText('Alice · Assistant · Spec')).toBeVisible()

    // 切回中文
    await page.getByRole('button', { name: '中文', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Alice · 主助手 · 汇总' })).toBeVisible()
    await expect(page.getByText('Assistant · Spec')).toHaveCount(0)
  })
})

test.describe('团队研讨：减少动效', () => {
  test.use({ reducedMotion: 'reduce' })

  test('系统要求减少动效时，发言卡片入场不动', async ({ page, request }) => {
    await runTodo(page, request)
    const brief = page.getByRole('group', { name: 'Alice · 主助手 · 简报' })
    await expect(brief).toBeVisible()
    expect(await brief.evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
  })
})
