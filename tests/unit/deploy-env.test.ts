// 部署脚本的环境变量合并：服务器现值优先于开发机本机值，本机值优先于示例默认，部署强制值最优先。
import { describe, expect, it } from 'vitest'
import { mergeDeployEnv, parseEnvText } from '../../scripts/deploy.mjs'

describe('deploy env merge', () => {
  it('解析：跳过注释与空行，键值取第一个等号之后', () => {
    const parsed = parseEnvText('# 注释\n\nMODEL_NAME=glm-5.3\nURL=https://x/?a=1\nEMPTY=\nBAD\n')
    expect(parsed).toEqual({ MODEL_NAME: 'glm-5.3', URL: 'https://x/?a=1', EMPTY: '' })
  })

  it('合并顺序：示例 < 开发机 < 服务器 < 部署强制值', () => {
    const merged = mergeDeployEnv({
      example: `MODEL_NAME=glm-5.3
MODEL_API_KEY=
LIMIT_RETRIES=3
`,
      local: 'MODEL_API_KEY=test-key\nLIMIT_RETRIES=5\n',
      server: 'MODEL_API_KEY=test-server-key\nATOMS_IMAGE=atoms-demo:old\n',
      forced: { ATOMS_IMAGE: 'atoms-demo:new', COMPOSE_FILE: 'compose.yaml' },
    })
    expect(merged.MODEL_API_KEY).toBe('test-server-key') // 服务器上改过的 Key 不被部署抹掉
    expect(merged.LIMIT_RETRIES).toBe('5') // 开发机的值种子进服务器
    expect(merged.MODEL_NAME).toBe('glm-5.3') // 示例默认兜底
    expect(merged.ATOMS_IMAGE).toBe('atoms-demo:new') // 本次发布的标签
    expect(merged.COMPOSE_FILE).toBe('compose.yaml')
  })

  it('服务器上为空的键视为未配置：开发机的值种子进去（首次部署带 Key）', () => {
    const merged = mergeDeployEnv({
      example: `MODEL_API_KEY=\n`,
      local: `MODEL_API_KEY=test-key\n`,
      server: `MODEL_API_KEY=\nATOMS_IMAGE=atoms-demo:old\n`,
      forced: { ATOMS_IMAGE: 'atoms-demo:new' },
    })
    expect(merged.MODEL_API_KEY).toBe('test-key')
    expect(merged.ATOMS_IMAGE).toBe('atoms-demo:new')
  })

  it('服务器上配置过的值不被开发机或示例抹掉', () => {
    const merged = mergeDeployEnv({
      example: 'MODEL_API_KEY=\nLIMIT_RETRIES=3\n',
      local: 'MODEL_API_KEY=test-key\n',
      server: 'MODEL_API_KEY=test-server-key\nLIMIT_RETRIES=9\n',
      forced: {},
    })
    expect(merged.MODEL_API_KEY).toBe('test-server-key')
    expect(merged.LIMIT_RETRIES).toBe('9')
  })
})
