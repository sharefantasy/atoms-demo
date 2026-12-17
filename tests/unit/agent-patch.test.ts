import { describe, expect, it } from 'vitest'
import { applyPatches } from '../../server/agent/patch'

describe('applyPatches（不变量 5：每条补丁恰好命中一次）', () => {
  const base = '<html><body><h1>标题</h1><p>正文</p></body></html>'

  it('恰好命中一次时替换成功', () => {
    const result = applyPatches(base, [{ find: '<h1>标题</h1>', replace: '<h1>新标题</h1>' }])
    expect(result.ok).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.html).toContain('<h1>新标题</h1>')
    expect(result.html).toContain('<p>正文</p>')
  })

  it('多条补丁按顺序应用', () => {
    const result = applyPatches(base, [
      { find: '<h1>标题</h1>', replace: '<h1>A</h1>' },
      { find: '<p>正文</p>', replace: '<p>B</p>' },
    ])
    expect(result.ok).toBe(true)
    expect(result.html).toContain('<h1>A</h1>')
    expect(result.html).toContain('<p>B</p>')
  })

  it('命中零次时报第几条，html 原样返回', () => {
    const result = applyPatches(base, [{ find: '<h2>不存在</h2>', replace: 'x' }])
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(['第 1 条补丁命中了 0 次（需要恰好一次）'])
    expect(result.html).toBe(base)
  })

  it('命中两次也算错误', () => {
    const doubled = '<html><body><span>重复</span><span>重复</span></body></html>'
    const result = applyPatches(doubled, [{ find: '<span>重复</span>', replace: 'x' }])
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(['第 1 条补丁命中了 2 次（需要恰好一次）'])
    expect(result.html).toBe(doubled)
  })

  it('一条失败时不应用任何替换', () => {
    const result = applyPatches(base, [
      { find: '<h1>标题</h1>', replace: '<h1>A</h1>' },
      { find: '不存在的串', replace: 'x' },
    ])
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(['第 2 条补丁命中了 0 次（需要恰好一次）'])
    expect(result.html).toBe(base)
  })

  it('替换文本里的 $& 等模式不被解释', () => {
    const result = applyPatches(base, [{ find: '<h1>标题</h1>', replace: '<h1>$& $1</h1>' }])
    expect(result.ok).toBe(true)
    expect(result.html).toContain('<h1>$& $1</h1>')
  })
})
