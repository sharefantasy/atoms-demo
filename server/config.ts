// 服务端配置：模型与各类上限只从环境变量来，默认值写在这里（ADR-0003、ADR-0013）。
// 职责：集中读取与校验环境变量；本机运行时工作目录下的 .env.local（不入库）也只在这里读入。
// 本文件没有浏览器会引用，Key 不会进前端包。

import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

export interface Limits {
  callTimeoutSeconds: number
  runSeconds: number
  queueWaitSeconds: number
  platformConcurrency: number
  minIntervalMs: number
  retries: number
  callsFirst: number
  callsEdit: number
  callsPlan: number
  callsContinue: number
  /** 运行内自动继续的轮数上限（ADR-0029）：构建层检查或行为层验证不通过时，先判断再恢复；0 为关闭。 */
  autoRecoverRounds: number
  /** 每次运行里恢复轮最多请几位角色接手（ADR-0029 补记二）：每轮至多一位、每次运行累计不超过这个数；0 为不请。 */
  teamSummons: number
  messageChars: number
  queueLength: number
  draftsKept: number
  generationsPerHour: number
  artifactBytes: number
  storageBytes: number
  verifyStepWaitMs: number
  probeCacheSeconds: number
  probeTimeoutSeconds: number
}

export interface ModelConfig {
  name: string
  baseUrl: string
  apiKey: string
  thinking: 'enabled' | 'disabled'
  /** 思考档位（接口参数 reasoning_effort）。这个模型的思考不可关闭，只能调档；默认 low 换延迟（ADR-0003）。 */
  reasoningEffort: 'low' | 'high' | 'max'
  maxOutputTokens: number
  /** JSON 类调用（规格、计划、修改判定、补丁）带上接口的 JSON 模式。实测同一份提示词普通调用 6 次里 3 次 JSON 不合法，JSON 模式 6 次全合法。 */
  jsonMode: boolean
  backup: { name: string; baseUrl: string; apiKey: string } | null
}

export interface Config {
  dataDir: string
  model: ModelConfig
  limits: Limits
  demoCardDelayMs: [number, number]
  presetsEnabled: boolean
  /** 团队研讨（ADR-0023）：第 2 步规格之前，主助手写简报、被请到的角色各提一条意见。 */
  teamDeliberation: boolean
  /** 研讨等模型时，把模型的思考流实时写在正在发言的那张卡片上（不增加调用）。 */
  deliberationLiveThought: boolean
  /** 行为层验证的服务端无头沙箱（ADR-0032）：auto=找到浏览器二进制即启用；off=强制走浏览器降级通道。 */
  verify: { runner: 'auto' | 'off'; browserPath: string; runTimeoutMs: number; pageTimeoutMs: number }
}

function str(env: Record<string, string | undefined>, key: string, fallback: string): string {
  const v = env[key]
  return v === undefined || v.trim() === '' ? fallback : v.trim()
}

function num(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) throw new Error(`环境变量 ${key} 必须是正数，收到：${raw}`)
  return n
}

function bool(env: Record<string, string | undefined>, key: string, fallback: boolean): boolean {
  const raw = env[key]
  if (raw === undefined || raw.trim() === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}

/** 0 到 10 的整数：与 num 的区别是 0 合法（表示关闭）。 */
function rounds(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 10) throw new Error(`环境变量 ${key} 必须是 0 到 10 的整数，收到：${raw}`)
  return n
}

function effort(env: Record<string, string | undefined>, key: string, fallback: 'low' | 'high' | 'max'): 'low' | 'high' | 'max' {
  const raw = str(env, key, fallback).toLowerCase()
  if (raw !== 'low' && raw !== 'high' && raw !== 'max') throw new Error(`环境变量 ${key} 必须是 low、high 或 max，收到：${raw}`)
  return raw
}

function modelBlock(env: Record<string, string | undefined>, prefix: string, name: string, baseUrl: string) {
  const hasKey = !!str(env, `${prefix}API_KEY`, '')
  return {
    name: str(env, `${prefix}NAME`, name),
    baseUrl: str(env, `${prefix}BASE_URL`, baseUrl).replace(/\/+$/, ''),
    apiKey: str(env, `${prefix}API_KEY`, ''),
    hasKey,
  }
}

/** 本机的环境变量文件（不入库）：开发与 npm start 时读入，已经在环境里设置的变量优先。
 *  文件位置由 ATOMS_ENV_FILE 指定，留空表示不读；服务器上由进程管理器注入环境变量，没有这个文件。 */
export function mergeLocalEnvFile(env: Record<string, string | undefined>, file: string): Record<string, string | undefined> {
  if (!file) return env
  try {
    return { ...parseEnv(readFileSync(file, 'utf8')), ...env }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return env
    throw error
  }
}

export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  // 单元测试只认显式传入的环境，不受本机 .env.local 影响
  const env = source === process.env && !source.VITEST ? mergeLocalEnvFile(source, source.ATOMS_ENV_FILE ?? '.env.local') : source
  const main = modelBlock(env, 'MODEL_', 'glm-5.3', 'https://open.bigmodel.cn/api/paas/v4')
  const backup = modelBlock(env, 'MODEL_BACKUP_', main.name, main.baseUrl)
  const thinkingRaw = str(env, 'MODEL_THINKING', 'enabled').toLowerCase()

  return {
    dataDir: str(env, 'ATOMS_DATA_DIR', './data'),
    model: {
      name: main.name,
      baseUrl: main.baseUrl,
      apiKey: main.apiKey,
      thinking: thinkingRaw === 'disabled' ? 'disabled' : 'enabled',
      reasoningEffort: effort(env, 'MODEL_REASONING_EFFORT', 'low'),
      // 思考与正文共用这个上限（接口按两者之和计）。实测 max 档一次思考就用了约 1.8 万 token，
      // 16000 会把正文截断；取官方示例里的 65536，正文本身另受产物大小上限约束。
      maxOutputTokens: num(env, 'MODEL_MAX_OUTPUT_TOKENS', 65536),
      // 不支持 response_format 的兼容服务可以关掉（MODEL_JSON_MODE=off）
      jsonMode: bool(env, 'MODEL_JSON_MODE', true),
      backup: backup.hasKey ? { name: backup.name, baseUrl: backup.baseUrl, apiKey: backup.apiKey } : null,
    },
    limits: {
      callTimeoutSeconds: num(env, 'LIMIT_CALL_TIMEOUT_SECONDS', 120),
      runSeconds: num(env, 'LIMIT_RUN_SECONDS', 480),
      queueWaitSeconds: num(env, 'LIMIT_QUEUE_WAIT_SECONDS', 120),
      platformConcurrency: num(env, 'LIMIT_PLATFORM_CONCURRENCY', 2),
      minIntervalMs: num(env, 'LIMIT_MIN_INTERVAL_MS', 500),
      retries: num(env, 'LIMIT_RETRIES', 3),
      // 调用上限只数主流程的调用：规格、计划、代码，以及它们之后的自动修复与运行内自动恢复（ADR-0021、0029）。
      // 团队研讨的调用走自己的计数，不计入（ADR-0023 补记，2026-12-19）——所有者的口径：10 次指的是自动修复。
      // 上限是护栏：正常的生成只用三次、追加修改只用两次（判定、补丁），多出来的留给自动修复与自动恢复。
      callsFirst: num(env, 'LIMIT_MODEL_CALLS_FIRST', 10),
      callsEdit: num(env, 'LIMIT_MODEL_CALLS_EDIT', 10),
      callsPlan: num(env, 'LIMIT_MODEL_CALLS_PLAN', 11),
      callsContinue: num(env, 'LIMIT_MODEL_CALLS_CONTINUE', 9),
      autoRecoverRounds: rounds(env, 'AUTO_RECOVER_ROUNDS', 2),
      // 恢复轮点将的累计上限（ADR-0029 补记二，2026-12-19）：两轮恢复每轮至多请一位，默认 2 正好够用；
      // 路由与请将的调用算恢复工作，计入主流程额度（所有者的口径：10 次指自动修复，恢复的工作都在这份额度里）
      teamSummons: rounds(env, 'LIMIT_TEAM_SUMMONS', 2),
      messageChars: num(env, 'LIMIT_MESSAGE_CHARS', 2000),
      queueLength: num(env, 'LIMIT_QUEUE_LENGTH', 5),
      draftsKept: num(env, 'LIMIT_DRAFTS_KEPT', 10),
      generationsPerHour: num(env, 'LIMIT_GENERATIONS_PER_HOUR', 60),
      artifactBytes: num(env, 'LIMIT_ARTIFACT_BYTES', 204800),
      storageBytes: num(env, 'LIMIT_STORAGE_BYTES', 1024 * 1024 * 1024),
      verifyStepWaitMs: num(env, 'LIMIT_VERIFY_STEP_WAIT_MS', 3000),
      probeCacheSeconds: num(env, 'LIMIT_PROBE_CACHE_SECONDS', 60),
      probeTimeoutSeconds: num(env, 'LIMIT_PROBE_TIMEOUT_SECONDS', 10),
    },
    demoCardDelayMs: [num(env, 'DEMO_CARD_DELAY_MIN_MS', 500), num(env, 'DEMO_CARD_DELAY_MAX_MS', 1500)],
    presetsEnabled: bool(env, 'PRESETS_ENABLED', true),
    teamDeliberation: bool(env, 'TEAM_DELIBERATION', true),
    deliberationLiveThought: bool(env, 'DELIBERATION_LIVE_THOUGHT', true),
    verify: {
      runner: str(env, 'VERIFY_RUNNER', 'auto').toLowerCase() === 'off' ? 'off' : 'auto',
      browserPath: str(env, 'VERIFY_BROWSER_PATH', ''),
      runTimeoutMs: num(env, 'LIMIT_VERIFY_RUN_TIMEOUT_MS', 60000),
      pageTimeoutMs: num(env, 'LIMIT_VERIFY_PAGE_TIMEOUT_MS', 15000),
    },
  }
}
