// e2e-12 沙箱：取生成物的响应带 Content-Security-Policy: sandbox allow-scripts allow-forms；预览的 iframe 恰为同一组权限。
// 放行脚本与表单提交，不放行同源、顶层跳转、弹窗（ADR-0019：不放行表单时模型的 <form> 加 submit 写法完全失效）。
import { expect, test } from '@playwright/test'
import { waitServerReady, examples, openWorkspace, sendFromHome, waitIdle } from './helpers'

const PERMISSIONS = 'allow-scripts allow-forms'

test('沙箱响应头与 iframe 属性', async ({ page, request }) => {
  await waitServerReady(request)
  await page.goto('/')
  await sendFromHome(page, examples.todo)
  const id = page.url().match(/\/p\/([^/?#]+)/)?.[1] ?? ''
  const done = await waitIdle(request, id, 1)
  const version = done.versions[0]
  expect(version).toBeTruthy()

  // 接口取生成物：带沙箱响应头，权限恰好是这两项
  const res = await request.get(`/api/projects/${id}/artifact`, { params: { ref: version.artifactRef } })
  expect(res.status()).toBe(200)
  const csp = res.headers()['content-security-policy'] ?? ''
  expect(csp.split(/\s+/), `Content-Security-Policy 应为 sandbox ${PERMISSIONS}，实际是：${csp}`).toEqual(['sandbox', ...PERMISSIONS.split(' ')])
  const html = await res.text()
  // HTML 的 doctype 大小写不敏感（React 工程的 index.html 常写小写，ADR-0031）
  expect(html.toLowerCase()).toContain('<!doctype html>')

  // 工作区里可见的预览 iframe：sandbox 恰为同一组权限
  await openWorkspace(page, id)
  const frame = page.locator('iframe[title="生成物的预览"]')
  await expect(frame).toBeVisible({ timeout: 30_000 })
  await expect(frame).toHaveAttribute('sandbox', PERMISSIONS)

  // 隐藏的验证沙箱同样如此（挂在页面上时）
  const verifier = page.locator('iframe[title="行为验证沙箱"]')
  if ((await verifier.count()) > 0) {
    await expect(verifier).toHaveAttribute('sandbox', PERMISSIONS)
  }
})
