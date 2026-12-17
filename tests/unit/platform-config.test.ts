import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig, mergeLocalEnvFile } from '../../server/config'

// 本机的环境变量文件：读进来，但已经在环境里设置的变量优先；单元测试自己不受它影响。
describe('本机环境变量文件', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const localFile = (content: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'atoms-env-'))
    dirs.push(dir)
    const file = join(dir, '.env.local')
    writeFileSync(file, content)
    return file
  }

  it('文件里的值补上环境里没有的变量', () => {
    const file = localFile('MODEL_API_KEY=test\nLIMIT_RETRIES=7\n')
    const merged = mergeLocalEnvFile({ LIMIT_RETRIES: '2' }, file)
    expect(merged.MODEL_API_KEY).toBe('test')
    expect(merged.LIMIT_RETRIES).toBe('2') // 环境里已有的优先
  })

  it('文件不存在时原样返回；位置留空时不读', () => {
    const env = { MODEL_API_KEY: 'kept' }
    expect(mergeLocalEnvFile(env, join(tmpdir(), 'atoms-no-such', '.env.local'))).toEqual(env)
    expect(mergeLocalEnvFile(env, '')).toBe(env)
  })

  it('单元测试里 loadConfig() 不读本机文件', () => {
    // vitest 把 VITEST 写进了环境，loadConfig 遇到它就只认环境变量
    expect(process.env.VITEST).toBeTruthy()
    expect(loadConfig()).toEqual(loadConfig({ ...process.env }))
  })
})

// 模型参数的默认值按真实模型实测校准（2026-12-17）：思考档位 low，输出上限 65536。
describe('模型参数', () => {
  it('默认：思考开启、档位 low、输出上限 65536', () => {
    const { model } = loadConfig({})
    expect(model.thinking).toBe('enabled')
    expect(model.reasoningEffort).toBe('low')
    expect(model.maxOutputTokens).toBe(65536)
  })

  it('档位与上限可以由环境变量改，大小写不敏感', () => {
    const { model } = loadConfig({ MODEL_REASONING_EFFORT: ' High ', MODEL_MAX_OUTPUT_TOKENS: '32000' })
    expect(model.reasoningEffort).toBe('high')
    expect(model.maxOutputTokens).toBe(32000)
  })

  it('档位不是 low / high / max 时直接报错，不悄悄退回默认值', () => {
    expect(() => loadConfig({ MODEL_REASONING_EFFORT: 'medium' })).toThrow(/MODEL_REASONING_EFFORT/)
  })

  it('JSON 模式默认开启，可以关掉', () => {
    expect(loadConfig({}).model.jsonMode).toBe(true)
    expect(loadConfig({ MODEL_JSON_MODE: 'off' }).model.jsonMode).toBe(false)
  })
})
