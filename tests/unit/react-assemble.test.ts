// 职责：react 产物清单与装配器的单元测试（ADR-0031；预登记判据 RA-1、RA-2 的一部分）。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { isAllowedArtifactPath, parseReactArtifact, reactArtifactBytes, reactFilesText, serializeReactArtifact } from '../../server/agent/artifact-files'
import { assembleReactHtml } from '../../server/agent/react-assemble'

const FILES: Record<string, string> = {
  'index.html': `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>计数</title>
<script type="module" src="/src/main.jsx"></script>
</head>
<body>
<div id="root"></div>
</body>
</html>`,
  'src/main.jsx': `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')).render(<App />);`,
  'src/App.jsx': `import React, { useState } from 'react';

export default function App() {
  const [n, setN] = useState(0);
  return <button data-test="inc" onClick={() => setN(n + 1)}>{n}</button>;
}`,
  'src/styles.css': 'button { font-size: 16px; }',
}

describe('react 产物清单（artifact-files）', () => {
  it('路径白名单：index.html 与 src/ 下的 jsx/js/css 放行，越界拒绝', () => {
    expect(isAllowedArtifactPath('index.html')).toBe(true)
    expect(isAllowedArtifactPath('src/App.jsx')).toBe(true)
    expect(isAllowedArtifactPath('src/a/b.js')).toBe(true)
    expect(isAllowedArtifactPath('src/styles.css')).toBe(true)
    expect(isAllowedArtifactPath('../etc/passwd')).toBe(false)
    expect(isAllowedArtifactPath('src/../x.jsx')).toBe(false)
    expect(isAllowedArtifactPath('package.json')).toBe(false)
    expect(isAllowedArtifactPath('src/')).toBe(false)
    expect(isAllowedArtifactPath('src/x.ts')).toBe(false)
  })

  it('往返：序列化确定性、解析还原；HTML 字符串与坏 JSON 都按 null（旧产物）处理', () => {
    const raw = serializeReactArtifact(FILES)
    const back = parseReactArtifact(raw)
    expect(back?.entry).toBe('src/main.jsx')
    expect(back?.files['src/App.jsx']).toBe(FILES['src/App.jsx'])
    expect(parseReactArtifact('<!doctype html><html></html>')).toBeNull()
    expect(parseReactArtifact('{"kind":"react",')).toBeNull()
    // 缺入口、路径越界都拒绝
    expect(parseReactArtifact(serializeReactArtifact({ 'src/App.jsx': 'x' }))).toBeNull()
    expect(parseReactArtifact('{"kind":"react","entry":"src/main.jsx","files":{"../evil.jsx":"x"}}')).toBeNull()
  })

  it('拼接文本与体积口径', () => {
    expect(reactFilesText(FILES)).toContain('data-test="inc"')
    expect(reactArtifactBytes({ 'a.js': 'x' })).toBe(1)
  })
})

describe('react 装配器（react-assemble）', () => {
  it('装配出单个自包含 HTML：vendored React、模块注册表、CSS 进 style、壳里的脚本被移除', () => {
    const res = assembleReactHtml({ kind: 'react', entry: 'src/main.jsx', files: FILES })
    expect(res.errors).toEqual([])
    expect(res.ok).toBe(true)
    expect(res.html).toContain('window.ReactDOM')
    expect(res.html).toContain('__atomsDefine("src/main.jsx"')
    expect(res.html).toContain('<style>')
    expect(res.html).toContain('font-size: 16px')
    expect(res.html).not.toContain('src="/src/main.jsx"')
    expect(res.html).toContain('window.React')
  })

  it('sucrase 变换失败给出带文件名的错误（RA-2）', () => {
    const bad = { ...FILES, 'src/App.jsx': 'export default function App( { return <div>' }
    const res = assembleReactHtml({ kind: 'react', entry: 'src/main.jsx', files: bad })
    expect(res.ok).toBe(false)
    expect(res.errors.join(' ')).toContain('src/App.jsx')
  })

  it('代码里的 </script> 写法被转义，不会截断脚本块', () => {
    const tricky = {
      ...FILES,
      'src/App.jsx': `export default function App(){ return <div>{'</script>'}</div> }`,
    }
    const res = assembleReactHtml({ kind: 'react', entry: 'src/main.jsx', files: tricky })
    expect(res.errors).toEqual([])
    const app = res.html.slice(res.html.indexOf('__atomsDefine'))
    expect(app).not.toContain('</script>\n});')
  })

  it('子目录用 ../ 回退到父目录（栈式解析）：跨层引入解析到真实文件', () => {
    // 2026-12-18 实测（2048 案例）：src/components/Board.jsx 引 '../logic.js'，src/logic.js 存在，
    // 旧解析把中段 .. 丢弃而不是回退目录，报"找不到模块"，应用在模块加载时崩掉。
    const files: Record<string, string> = {
      'index.html': FILES['index.html']!,
      'src/main.jsx': `import React from 'react';
import { createRoot } from 'react-dom/client';
import Board from './components/Board.jsx';

createRoot(document.getElementById('root')).render(<Board />);`,
      'src/components/Board.jsx': `import React from 'react';
import { SIZE } from '../logic.js';

export default function Board() {
  return <div data-test="board">{SIZE}</div>;
}`,
      'src/logic.js': 'export const SIZE = 4;',
    }
    const res = assembleReactHtml({ kind: 'react', entry: 'src/main.jsx', files })
    expect(res.errors).toEqual([])
    const start = res.html.indexOf('var __atomsModules')
    const end = res.html.indexOf('</script>', start)
    const appScript = res.html.slice(start, end)
    const rendered: unknown[] = []
    const ReactFake = {
      createElement: (tag: unknown, props: Record<string, unknown>, ...children: unknown[]) => ({ tag, props, children }),
    }
    const renderEl = (el: unknown): unknown => {
      if (typeof el === 'object' && el !== null && 'tag' in (el as Record<string, unknown>)) {
        const node = el as { tag: unknown; children: unknown[] }
        if (typeof node.tag === 'function') return renderEl(node.tag({}))
        return el
      }
      return el
    }
    const win = {
      React: ReactFake,
      ReactDOM: { createRoot: () => ({ render: (el: unknown) => rendered.push(renderEl(el)) }) },
      document: { getElementById: () => ({}) },
    } as unknown as Record<string, unknown>
    const fn = new Function('window', 'document', appScript)
    expect(() => fn(win, win['document'])).not.toThrow()
    const el = rendered[0] as { tag: string; props: Record<string, unknown>; children: unknown[] }
    expect(el.props['data-test']).toBe('board')
    expect(el.children[0]).toBe(4)
  })

  it('装配产物里的应用代码可执行：注册表 + React 在 node 里跑到渲染（RA-1 的行为面）', async () => {
    const res = assembleReactHtml({ kind: 'react', entry: 'src/main.jsx', files: FILES })
    // 取出应用脚本（注册表 + 入口），配假的 window/document/React，验证模块系统与 JSX 产物真的能跑
    const start = res.html.indexOf('var __atomsModules')
    const end = res.html.indexOf('</script>', start)
    const appScript = res.html.slice(start, end)
    const rendered: unknown[] = []
    const ReactFake = {
      createElement: (tag: unknown, props: Record<string, unknown>, ...children: unknown[]) => ({ tag, props, children }),
      useState: (init: number) => [init, () => {}],
    }
    // 迷你渲染：函数组件调用一次，拿到真实 JSX 产物
    const renderEl = (el: unknown): unknown => {
      if (typeof el === 'object' && el !== null && 'tag' in (el as Record<string, unknown>)) {
        const node = el as { tag: unknown; children: unknown[] }
        if (typeof node.tag === 'function') return renderEl(node.tag({}))
        return el
      }
      return el
    }
    const rootEl = { render: (el: unknown) => rendered.push(renderEl(el)) }
    const win = {
      React: ReactFake,
      ReactDOM: { createRoot: () => rootEl },
      document: { getElementById: () => ({}) },
    } as unknown as Record<string, unknown>
    const fn = new Function('window', 'document', appScript)
    fn(win, win['document'])
    expect(rendered).toHaveLength(1)
    const el = rendered[0] as { tag: string; props: Record<string, unknown>; children: unknown[] }
    expect(el.tag).toBe('button')
    expect(el.props['data-test']).toBe('inc')
  })
})
