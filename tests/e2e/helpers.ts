// 端到端测试的公共辅助：接口的取数与等待、页面的定位（定位优先用文档写明的文案与角色）。
// 用例清单见 docs/design/test-plan.md §2.2、§2.3。
import { expect, type APIRequestContext, type FrameLocator, type Page } from '@playwright/test'
import type { Project, ProjectSummary } from '../../shared/types/platform'

// ---------- 演示场景的句子（server/agent/demo/scenarios.ts 的 example.zh，逐字一致） ----------

export const examples = {
  todo: '做一个待办清单：能添加、勾选完成、删除，刷新后数据还在',
  pomodoro: '做一个番茄计时器：25 分钟倒计时，可以开始、暂停、重置，记下今天完成了几个',
  habit: '做一个习惯打卡表：列出每天要做的几件事，点一下打卡，显示连续天数',
} as const

/** 待办清单场景的内置修改（match 词：筛选 / 只看 / 过滤 / filter）。 */
export const editFilter = '加一个筛选：全部、未完成、已完成'

/** 一次演示生成从发起到落库的常规时长之内，等待的上限。 */
export const idleTimeout = 90_000

/** 假上游的地址（e2e-15 / e2e-22 切剧本用）。生产构建那套配置把上游挪到 3399（见 playwright.prod.config.cjs），
 *  用 E2E_UPSTREAM 覆盖；开发配置不动，仍是 3199。 */
export const FAKE_UPSTREAM = process.env.E2E_UPSTREAM ?? 'http://127.0.0.1:3199'

// ---------- 接口 ----------

/**
 * Nuxt dev 在编译期间会对所有路由返回 200 的"启动中"页面，webServer 的 url 探测会提前通过。
 * 每个用例开始时先等 /api/model-status 返回真正的 JSON，再动手。
 */
export async function waitServerReady(request: APIRequestContext): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const res = await request.get('/api/model-status', { failOnStatusCode: false })
          if (res.status() !== 200) return false
          const body = (await res.json()) as { status?: string }
          return body.status === 'ready' || body.status === 'demo' || body.status === 'checking'
        } catch {
          return false
        }
      },
      { timeout: 240_000, intervals: [500, 1_000] },
    )
    .toBe(true)
}

export async function getProject(request: APIRequestContext, id: string): Promise<Project> {
  const res = await request.get(`/api/projects/${id}`)
  expect(res.status(), `GET /api/projects/${id} 应该是 200`).toBe(200)
  const body = (await res.json()) as { project: Project }
  return body.project
}

/** 轮询项目直到条件满足；把最后看到的项目带回去。 */
export async function pollProject(
  request: APIRequestContext,
  id: string,
  until: (p: Project) => boolean,
  timeout = idleTimeout,
): Promise<Project> {
  const seen: { value: Project | null } = { value: null }
  await expect
    .poll(
      async () => {
        seen.value = await getProject(request, id)
        return until(seen.value)
      },
      { timeout, intervals: [100, 250, 500] },
    )
    .toBe(true)
  return seen.value as Project
}

/** 等项目空闲：没有运行、没有赛马（可以再要求版本数至少 n）。 */
export async function waitIdle(request: APIRequestContext, id: string, atLeastVersions = 1): Promise<Project> {
  return pollProject(
    request,
    id,
    (p) => p.run === null && p.race === null && p.versions.length >= atLeastVersions,
  )
}

export async function createProject(
  request: APIRequestContext,
  text: string,
  mode: 'build' | 'plan' | 'race',
): Promise<Project> {
  const res = await request.post('/api/projects', { data: { text, mode } })
  expect(res.status(), `POST /api/projects 应该是 200：${JSON.stringify(await res.json().catch(() => null))}`).toBe(200)
  const body = (await res.json()) as { project: Project }
  return body.project
}

export async function postMessage(request: APIRequestContext, id: string, text: string): Promise<void> {
  const res = await request.post(`/api/projects/${id}/messages`, { data: { text } })
  expect(res.status(), `POST messages 应该是 200：${JSON.stringify(await res.json().catch(() => null))}`).toBe(200)
}

export async function listProjects(request: APIRequestContext): Promise<ProjectSummary[]> {
  const res = await request.get('/api/projects')
  expect(res.status()).toBe(200)
  const body = (await res.json()) as { projects: ProjectSummary[] }
  return body.projects
}

export async function getAppData(request: APIRequestContext, id: string, key: string): Promise<string | null> {
  const res = await request.get(`/api/projects/${id}/app-data`, { params: { key } })
  expect(res.status()).toBe(200)
  const body = (await res.json()) as { value: string | null }
  return body.value
}

export function nthIndexOf<T>(items: T[], value: T, occurrence = 1): number {
  let seen = 0
  for (let i = 0; i < items.length; i++) {
    if (items[i] === value) {
      seen += 1
      if (seen === occurrence) return i
    }
  }
  return -1
}

// ---------- 页面 ----------

/** 项目名 = 第一句话的前 20 个字（BR-18）。 */
export function nameOf(text: string): string {
  return Array.from(text).slice(0, 20).join('')
}

/** 首页最近项目里的一张预置卡片：必须带"预置示例"徽标，再用场景名收窄（别的项目可能同名）。 */
export function presetCard(page: Page, scenario: RegExp) {
  // 徽标文案有中英两份（预置示例 / Built-in example），按当前界面语言出现其一
  return page
    .locator('a', { hasText: /预置示例|Built-in example/ })
    .filter({ hasText: scenario })
    .first()
}

export function projectIdFromUrl(url: string): string {
  const m = url.match(/\/p\/([^/?#]+)/)
  if (!m) throw new Error(`不在项目地址上：${url}`)
  return decodeURIComponent(m[1])
}

/** 工作区输入卡片（空闲态占位文字；等待用户时是另一个占位，用例里单独取）。 */
export function composer(page: Page) {
  return page.getByPlaceholder('追加一句修改，或问一个问题…')
}

/** 可见的预览沙箱（页面上另有一只隐藏的验证沙箱，title 不同）。 */
export function previewFrame(page: Page): FrameLocator {
  return page.frameLocator('iframe[title="生成物的预览"]')
}

export async function openWorkspace(page: Page, id: string): Promise<void> {
  await page.goto(`/p/${id}`)
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible({ timeout: 30_000 })
}

/**
 * 先进一次某个预置项目，把工作区页面的代码块加载好，再回首页。
 * dev 服务第一次访问 /p/<id> 要现场编译页面，不预热的话运行可能先于页面挂载走到"等待验证"。
 */
export async function warmWorkspace(page: Page): Promise<void> {
  const back = page.getByRole('link', { name: '首页' })
  if (await back.count()) {
    // 已经在工作区里：直接回首页
    await back.click()
    await expect(page.getByPlaceholder('描述你想要的应用…')).toBeVisible({ timeout: 15_000 })
    return
  }
  const presetLink = page.locator('a', { hasText: '预置示例' }).first()
  if ((await presetLink.count()) === 0) return
  await presetLink.click()
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('link', { name: '首页' }).click()
  await expect(page.getByPlaceholder('描述你想要的应用…')).toBeVisible({ timeout: 15_000 })
}

/** 首页发送一句话（可选本轮组合），等到跳进工作区。 */
export async function sendFromHome(
  page: Page,
  text: string,
  mode?: 'build' | 'plan' | 'race' | 'plan-race',
): Promise<void> {
  await expect(page).toHaveURL(/\/$|\/index|\/$/)
  await warmWorkspace(page)
  const input = page.getByPlaceholder('描述你想要的应用…')
  await expect(input).toBeVisible()
  // 本轮选项是两个可同勾的复选框：先计划 / 赛马；都不勾即直接做（ADR-0028）
  if (mode === 'plan' || mode === 'plan-race') await page.getByRole('checkbox', { name: '先计划' }).click()
  if (mode === 'race' || mode === 'plan-race') await page.getByRole('checkbox', { name: '赛马' }).click()
  await input.fill(text)
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page).toHaveURL(/\/p\//, { timeout: 15_000 })
}

// ---------- 假上游（e2e-15 专用） ----------

export interface FakeStats {
  calls: number
  rateLimited: number
  unauthorized: number
  truncated: number
  scenario: string
}

export async function setFakeScenario(
  request: APIRequestContext,
  name: 'ok' | 'rate-limit' | 'key-invalid' | 'truncated',
): Promise<void> {
  const res = await request.post(`${FAKE_UPSTREAM}/__scenario`, { data: { name } })
  expect(res.status(), '切换剧本应该是 200').toBe(200)
}

export async function fakeStats(request: APIRequestContext): Promise<FakeStats> {
  const res = await request.get(`${FAKE_UPSTREAM}/__stats`)
  expect(res.status()).toBe(200)
  return (await res.json()) as FakeStats
}
