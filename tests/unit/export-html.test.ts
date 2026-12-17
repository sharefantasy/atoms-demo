// 导出组装器：自包含、桥语义、转义与文件名（export PRD EX-1/EX-3/EX-5，技术设计 §4.1）。
import { describe, expect, it } from 'vitest'
import { assembleExportHtml, sanitizeFilename } from '../../server/platform/export-html'

describe('sanitizeFilename', () => {
  it('非法字符折成连字符，去首尾连字符', () => {
    expect(sanitizeFilename('My App: v2')).toBe('My-App-v2')
  })

  it('全部被净化掉时兜底 project（中文项目名走这条路）', () => {
    expect(sanitizeFilename('待办清单')).toBe('project')
  })

  it('超长名字截断到 60', () => {
    expect(sanitizeFilename('a'.repeat(80))).toHaveLength(60)
  })
})

describe('assembleExportHtml', () => {
  const artifact = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>app</title></head><body><p>MARKER-42</p></body></html>'

  it('注入到 </head> 之前，原文其余部分不变', () => {
    const out = assembleExportHtml(artifact, { k: 'v' })
    const idx = out.indexOf('<script>(function(){var NS=')
    expect(idx).toBeGreaterThan(0)
    expect(out.indexOf('</head>')).toBeGreaterThan(idx)
    expect(out).toContain('MARKER-42')
    expect(out.startsWith('<!DOCTYPE html>')).toBe(true)
  })

  it('数据内联且 < 已转义：数据里的 </script> 不会截断注入块', () => {
    const out = assembleExportHtml(artifact, { evil: '</script><b>x</b>' })
    // < 折成 JSON 的 \u003c 转义（> 不需要）：数据带来的 < 不再裸出现，
    // 全文件只剩注入块自己的收尾 </script>，数据无法提前截断它
    expect(out).toContain('u003c/script')
    expect(out).not.toContain('</script><b>')
    expect(out.split('</script>')).toHaveLength(2)
  })

  it('桥与运行时同名同异步语义（window.atoms 的 get/set/remove，全部 Promise）', () => {
    const out = assembleExportHtml(artifact, {})
    expect(out).toContain("window.atoms={mode:'export',get:function(key){return call('get'")
    expect(out).toContain("set:function(key,value){return call('set'")
    expect(out).toContain("remove:function(key){return call('del'")
    expect(out).toContain('return Promise.resolve(localStorage.getItem(NS+key))')
  })

  it('没有 </head> 时注入在文件最前，内容不丢', () => {
    const out = assembleExportHtml('<html><body>MARKER-42</body></html>', {})
    expect(out.startsWith('<script>')).toBe(true)
    expect(out.endsWith('</html>')).toBe(true)
  })

  it('每次组装使用不同的命名空间前缀：file:// 下多个导出文件互不串数据', () => {
    const a = assembleExportHtml(artifact, {})
    const b = assembleExportHtml(artifact, {})
    const ns = (s: string) => s.match(/var NS="([^"]+)"/)?.[1]
    expect(ns(a)).toBeTruthy()
    expect(ns(a)).not.toBe(ns(b))
  })
})
