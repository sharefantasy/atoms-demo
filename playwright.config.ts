import { defineConfig, type Project as PWProject, type WebServerConfig } from '@playwright/test'

// 端到端测试分三个项目，各自一个服务，互不干扰（用例清单见 docs/design/test-plan.md §2.2、§2.3）：
//   demo   — 演示模式的主路径（e2e-01…e2e-12、e2e-14、e2e-16），端口 3100；
//   limits — 上限与超限说明（e2e-13），端口 3101，每小时生成次数与队列长度都调小；
//   model  — 假上游的真实模型通道（e2e-15、e2e-22），端口 3102，假上游在 3199。
// 测试服务都带 VERIFY_RUNNER=off：服务端无头沙箱不在这里跑，免得与 e2e 自己的 Chrome 互抢（ADR-0032；该路径由单测与真实模型 smoke 覆盖）。
// 每次整套测试都从空的数据目录开始，这样 demo/limits 服务首次启动会生成三个预置示例项目。
// 只跑其中一个项目时可以设 E2E_SERVERS=demo 跳过无关的服务，缺省全部启动。
const baseURLs: Record<string, string> = {
  demo: 'http://127.0.0.1:3100',
  limits: 'http://127.0.0.1:3101',
  model: 'http://127.0.0.1:3102',
}

const wanted = (process.env.E2E_SERVERS ?? 'demo,limits,model').split(',').map((s) => s.trim())
const want = (name: string): boolean => wanted.includes(name)

const devServer = (name: keyof typeof baseURLs, port: number, extraEnv: string): WebServerConfig => ({
  // NUXT_IGNORE_LOCK：三个服务都从同一个目录起 dev，绕开 Nuxt 的单实例锁；
  // ATOMS_ENV_FILE 留空：测试服务不读本机的 .env.local，模型与上限只认这里给的环境
  command: `rm -rf test-results/data-${name} && NUXT_IGNORE_LOCK=1 ATOMS_ENV_FILE= VERIFY_RUNNER=off ATOMS_DATA_DIR=test-results/data-${name} PORT=${port} ${extraEnv} npm run dev -- --host 127.0.0.1 --port ${port}`,
  url: `${baseURLs[name]}/api/model-status`,
  reuseExistingServer: false,
  timeout: 240_000,
})

const webServers: WebServerConfig[] = []
if (want('model')) {
  // 假上游排第一个：开发服务的启动探测（10 秒上限）打过来时它已经监听好了。
  webServers.push({
    command: 'node tests/e2e/fake-upstream.mjs',
    url: 'http://127.0.0.1:3199/health',
    reuseExistingServer: false,
    timeout: 30_000,
  })
}
if (want('demo')) webServers.push(devServer('demo', 3100, 'DEMO_CARD_DELAY_MIN_MS=150 DEMO_CARD_DELAY_MAX_MS=300'))
if (want('limits')) {
  webServers.push(devServer('limits', 3101, 'LIMIT_GENERATIONS_PER_HOUR=2 LIMIT_QUEUE_LENGTH=2'))
}
if (want('model')) {
  // TEAM_DELIBERATION=false：假上游按"第几次调用"给剧本，还不认识简报与角色的提示词；
  // 这个项目里用例断言的是重试次数与调用次序，所以关掉研讨。开着研讨的演示模式在 demo 项目里覆盖
  webServers.push(
    // LIMIT_PROBE_CACHE_SECONDS=2：key-invalid 用例会把"Key 失效"的结论缓存住（设计如此，不拿死 Key 反复撞），
    // 缓存期内的下一个用例会被判成演示模式；这里把缓存压到 2 秒，让 e2e-22 在它之后立刻能回到模型模式
    devServer('model', 3102, 'MODEL_API_KEY=test MODEL_BASE_URL=http://127.0.0.1:3199/v4 TEAM_DELIBERATION=false LIMIT_PROBE_CACHE_SECONDS=2'),
  )
}

const projects: PWProject[] = [
  {
    name: 'demo',
    testMatch: /e2e-(?:0[1-9]|1[0-2]|14|1[6-9]|2[01])-.+\.spec\.ts/,
    use: { baseURL: baseURLs.demo },
  },
  {
    name: 'limits',
    testMatch: /e2e-13-.+\.spec\.ts/,
    use: { baseURL: baseURLs.limits },
  },
  {
    name: 'model',
    testMatch: /e2e-(?:15|22)-.+\.spec\.ts/,
    use: { baseURL: baseURLs.model },
  },
]

export default defineConfig({
  testDir: './tests/e2e',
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
  projects,
  webServer: webServers,
})
