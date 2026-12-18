// 服务端无头验证沙箱的单元测试（ADR-0032）：跑真 Chromium——产物经内存路由装载，存储桥进程内应答。
// 找不到浏览器二进制的环境显式 skip 并写明原因：skip 不是通过，是"此环境跑不了这一层"。
import { describe, expect, it } from 'vitest'
import { assembleReactHtml } from '../../server/agent/react-assemble'
import { injectRuntime } from '../../server/preview/runtime'
import { createVerifyRunner, findVerifyBrowser, type VerifyRunnerDeps, type VerifyRunnerTarget } from '../../server/verify/runner'
import type { VerificationPlan } from '../../shared/types/platform'

const browserPath = findVerifyBrowser('')
if (!browserPath) console.info('[verify-runner] 本机没有可用的 Chromium 二进制，真浏览器用例跳过（其余实现由流水线假 runner 用例覆盖）')

/** 与平台 readArtifactHtml 同口径的内存版：每次装载都按当前 verify: 数据重注入快照。 */
function memDeps(files: Record<string, string>, entry = 'src/main.jsx'): VerifyRunnerDeps & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    readArtifactHtml: async (_id, _ref, _mode) => {
      const snapshot: Record<string, string> = {}
      for (const [k, v] of data) if (k.startsWith('verify:')) snapshot[k.slice('verify:'.length)] = v
      const assembled = assembleReactHtml({ kind: 'react', entry, files })
      return { html: injectRuntime(assembled.html, { projectId: 't', ref: 'r:t', mode: 'verify', snapshot }) }
    },
    getAppData: async (_id, key) => data.get(key) ?? null,
    setAppData: async (_id, key, value) => {
      data.set(key, value)
    },
    deleteAppData: async (_id, target) => {
      if ('prefix' in target) {
        for (const k of [...data.keys()]) if (k.startsWith(target.prefix)) data.delete(k)
      } else data.delete(target.key)
    },
  }
}

const COUNTER_FILES: Record<string, string> = {
  'index.html': '<!doctype html>\n<html>\n<head><meta charset="utf-8"></head>\n<body><div id="root"></div></body>\n</html>',
  'src/main.jsx': `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')).render(<App />);`,
  'src/App.jsx': `import React, { useEffect, useState } from 'react';

export default function App() {
  const [n, setN] = useState(() => Number(window.localStorage.getItem('n') || '0'));
  useEffect(() => { window.localStorage.setItem('n', String(n)); }, [n]);
  return <button data-test="inc" onClick={() => setN(n + 1)}>{n}</button>;
}`,
}

function plan(checks: VerificationPlan['checks']): VerificationPlan {
  return { checks }
}

function makeRunner(deps: VerifyRunnerDeps) {
  return createVerifyRunner(deps, { browserPath: browserPath ?? '', runTimeoutMs: 15000, pageTimeoutMs: 10000 })
}

const target: VerifyRunnerTarget = { projectId: 't', runId: 'run-1', artifactRef: 'r:t', plan: plan([]) }

describe.skipIf(!browserPath)('服务端无头验证沙箱（真 Chromium）', () => {
  it('交互项在无头页里执行：连点两次计数到 2，报告标注 server', async () => {
    const deps = memDeps(COUNTER_FILES)
    const runner = makeRunner(deps)
    const report = await runner.execute({
      ...target,
      plan: plan([
        { criterion: '点两次到 2', kind: 'interaction', steps: [
          { type: 'click', selector: '[data-test=inc]' },
          { type: 'click', selector: '[data-test=inc]' },
          { type: 'expect', selector: '[data-test=inc]', text: '2', count: 1 },
        ] },
      ]),
    })
    expect(report.host).toBe('server')
    expect(report.rendered).toBe(true)
    expect(report.results).toHaveLength(1)
    expect(report.results[0]?.passed).toBe(true)
    await runner.dispose()
  }, 60000)

  it('持久化项走完整存储桥：点击落库、重装载读快照，after 在新页面上断言', async () => {
    const deps = memDeps(COUNTER_FILES)
    const runner = makeRunner(deps)
    const report = await runner.execute({
      ...target,
      plan: plan([
        {
          criterion: '刷新后仍在',
          kind: 'persistence',
          steps: [
            { type: 'click', selector: '[data-test=inc]' },
            { type: 'click', selector: '[data-test=inc]' },
            { type: 'click', selector: '[data-test=inc]' },
          ],
          after: [{ type: 'expect', selector: '[data-test=inc]', text: '3', count: 1 }],
        },
      ]),
    })
    expect(report.results[0]?.passed).toBe(true)
    // 验证结束清场：verify: 数据被清掉
    expect([...deps.data.keys()].filter((k) => k.startsWith('verify:'))).toHaveLength(0)
    await runner.dispose()
  }, 60000)

  it('断言不成立时失败信息带实际值；每条验证项从干净状态开始', async () => {
    const deps = memDeps(COUNTER_FILES)
    const runner = makeRunner(deps)
    const report = await runner.execute({
      ...target,
      plan: plan([
        { criterion: '第一条点一次', kind: 'interaction', steps: [
          { type: 'click', selector: '[data-test=inc]' },
          { type: 'expect', selector: '[data-test=inc]', text: '9', count: 1 },
        ] },
        { criterion: '第二条也从 0 开始', kind: 'interaction', steps: [
          { type: 'expect', selector: '[data-test=inc]', text: '0', count: 1 },
        ] },
      ]),
    })
    expect(report.results[0]?.passed).toBe(false)
    expect(report.results[0]?.error).toContain('实际')
    expect(report.results[1]?.passed).toBe(true)
    await runner.dispose()
  }, 60000)
})
