// 职责：生产构建上的端到端测试配置——先 npm run build，再用 .output 的产物起服务跑同一套用例。
// 与 playwright.config.ts（开发模式）的差别只有三点：跑的是生产产物、端口错开（33xx / 假上游 3399）、
// 配置是 CJS（曾经用 .ts 变体时 require 解析不到 @playwright/test，CJS 从仓库内解析稳定）。
// 用法：npm run test:e2e:prod（先构建再跑）。为什么要跑生产构建：2026-12-17 的线上白屏缺陷
// （/_nuxt/* 404）开发模式完全测不出来，开发绿不等于产物绿。
const { defineConfig } = require('@playwright/test')
const { resolve } = require('node:path')

// playwright 以「配置文件所在目录」为 webServer 命令的 cwd（本配置在 tests/e2e/ 下），
// 相对路径一律从这里拼绝对路径，避免 tests/e2e/tests/e2e/ 这类翻倍
const root = resolve(__dirname, '../..')
const baseURLs = { demo: 'http://127.0.0.1:3330', limits: 'http://127.0.0.1:3331', model: 'http://127.0.0.1:3332' }
const upstream = 'http://127.0.0.1:3399'

const prodServer = (name, port, extraEnv) => ({
  // 生产产物不带 .env 读取开关以外的本地配置：ATOMS_ENV_FILE 留空，模型与上限只认这里给的环境
  command:
    `rm -rf ${root}/test-results/prod-data-${name} && ATOMS_ENV_FILE= VERIFY_RUNNER=off ATOMS_DATA_DIR=${root}/test-results/prod-data-${name} ` +
    `PORT=${port} ${extraEnv} node ${root}/.output/server/index.mjs`,
  url: `${baseURLs[name]}/api/model-status`,
  reuseExistingServer: false,
  timeout: 120_000,
})

module.exports = defineConfig({
  testDir: __dirname,
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  retries: 0,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
  },
  projects: [
    // 用例路由与开发配置保持一致（e2e-13 归 limits、e2e-15/22 归 model，其余归 demo）
    { name: 'demo', testMatch: /e2e-(?:0[1-9]|1[0-2]|14|1[6-9]|2[01])-.+\.spec\.ts/, use: { baseURL: baseURLs.demo } },
    { name: 'limits', testMatch: /e2e-13-.+\.spec\.ts/, use: { baseURL: baseURLs.limits } },
    {
      name: 'model',
      testMatch: /e2e-(?:15|22)-.+\.spec\.ts/,
      use: { baseURL: baseURLs.model },
    },
  ],
  webServer: [
    { command: `UPSTREAM_PORT=3399 node ${resolve(__dirname, 'fake-upstream.mjs')}`, url: `${upstream}/health`, reuseExistingServer: false, timeout: 30_000 },
    prodServer('demo', 3330, 'DEMO_CARD_DELAY_MIN_MS=150 DEMO_CARD_DELAY_MAX_MS=300'),
    prodServer('limits', 3331, 'LIMIT_GENERATIONS_PER_HOUR=2 LIMIT_QUEUE_LENGTH=2'),
    // LIMIT_PROBE_CACHE_SECONDS=2 的原因见 playwright.config.ts 同一行注释：key-invalid 结论会缓存，压短让后续用例回到模型模式
    prodServer('model', 3332, `MODEL_API_KEY=test MODEL_BASE_URL=${upstream}/v4 TEAM_DELIBERATION=false LIMIT_PROBE_CACHE_SECONDS=2`),
  ],
})
