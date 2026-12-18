// 职责：工程导出 zip 的单元测试（ADR-0031；预登记判据 RA-5）。
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { assembleExportProject, buildZip } from '../../server/platform/export-zip'
import { parseReactArtifact, serializeReactArtifact } from '../../server/agent/artifact-files'

const FILES: Record<string, string> = {
  'index.html': '<!doctype html>\n<html>\n<head></head>\n<body><div id="root"></div>\n<script type="module" src="/src/main.jsx"></script>\n</body>\n</html>',
  'src/main.jsx': "import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')).render(<App />);",
  'src/App.jsx': "import React from 'react';\nexport default function App(){ return <div data-test='app'>v</div> }",
}

describe('buildZip（store-only，手写）', () => {
  it('生成合法 zip：本地头、中央目录与结尾记录齐备，unzip 语义可由结构检验', () => {
    const bytes = buildZip([
      { path: 'a.txt', data: 'hello' },
      { path: 'src/b.js', data: 'const x = 1' },
    ])
    // 结尾记录
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const endAt = bytes.byteLength - 22
    expect(dv.getUint32(endAt, true)).toBe(0x06054b50)
    expect(dv.getUint16(endAt + 10, true)).toBe(2) // 条目数
    // 第一个本地文件头 + 名字
    expect(dv.getUint32(0, true)).toBe(0x04034b50)
    const nameLen = dv.getUint16(26, true)
    expect(new TextDecoder().decode(bytes.slice(30, 30 + nameLen))).toBe('a.txt')
    // 数据段
    const size = dv.getUint32(18, true)
    expect(new TextDecoder().decode(bytes.slice(30 + nameLen, 30 + nameLen + size))).toBe('hello')
    // 中央目录在本地数据之后（条目带名字变长，扫签名定位）
    let centralAt = -1
    for (let i = endAt - 4; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x02014b50) { centralAt = i; break }
    }
    expect(centralAt).toBeGreaterThan(30 + nameLen + size)
  })

  it('中文文件内容与文件名按 UTF-8 往返', () => {
    const bytes = buildZip([{ path: 'src/中文.jsx', data: 'const s = "买牛奶"' }])
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('src/中文.jsx')
    expect(text).toContain('const s = "买牛奶"')
  })
})

describe('assembleExportProject（vite 标准工程）', () => {
  it('工程文件齐全：package.json / vite.config.js / README 与源文件；index.html 带数据种子', () => {
    const artifact = parseReactArtifact(serializeReactArtifact(FILES))!
    const entries = assembleExportProject(artifact, '待办清单 demo', { 'todo.tasks': '[1]' })
    const paths = entries.map((e) => e.path)
    expect(paths).toContain('package.json')
    expect(paths).toContain('vite.config.js')
    expect(paths).toContain('README.md')
    expect(paths).toContain('src/App.jsx')
    const pkg = JSON.parse(entries.find((e) => e.path === 'package.json')!.data)
    expect(pkg.dependencies.react).toBe('^18.3.1')
    expect(pkg.devDependencies.vite).toBeDefined()
    const html = entries.find((e) => e.path === 'index.html')!.data
    expect(html).toContain('script type="module" src="/src/main.jsx"')
    expect(html).toContain('localStorage.getItem(k)===null')
    expect(html).toContain('todo.tasks')
  })

  it('种子只补空缺：与单文件导出同一语义', () => {
    const artifact = parseReactArtifact(serializeReactArtifact(FILES))!
    const html = assembleExportProject(artifact, 'x', { a: '1' }).find((e) => e.path === 'index.html')!.data
    expect(html).toContain('if(localStorage.getItem(k)===null)')
  })

  it('zip 内容确定性：同样输入两次构建，除时间戳外字节一致（这里只验哈希稳定性的近似——文件内容段）', () => {
    const artifact = parseReactArtifact(serializeReactArtifact(FILES))!
    const entries = assembleExportProject(artifact, 'x', {})
    const bytes = buildZip(entries)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const bytes2 = buildZip(assembleExportProject(parseReactArtifact(serializeReactArtifact(FILES))!, 'x', {}))
    const hash2 = createHash('sha256').update(bytes2).digest('hex')
    expect(hash).toBe(hash2)
  })
})
