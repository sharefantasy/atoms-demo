// 职责：一条命令完成部署——构建镜像、整包传输、合并服务器环境变量文件、拉起、健康检查；rollback / status 复用同一份配置。
// 决策：ADR-0024（部署物是镜像，数据与密钥在容器之外）、ADR-0025（一键部署：配置全部来自环境变量，机器细节只在部署机本地）。
// 取舍：Atoms 的发布由托管平台完成；这里没有 CI 与镜像仓库，开发机就是发布管道，服务器不需要能访问镜像仓库。
// 前提：开发机有 Docker 与 POSIX shell，能以密钥方式 SSH 到目标服务器；用法与环境变量见 README「部署」一节。

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const IMAGE = 'atoms-demo'

function fail(message, nextStep) {
  console.error(`✗ ${message}`)
  if (nextStep) console.error(`  下一步：${nextStep}`)
  process.exit(1)
}

/** 执行一段 shell：capture 为 true 时回传 stdout（进度走 stderr），否则把输出直接交给终端。 */
function sh(cmd, { input, capture = false, timeoutMs = 900_000 } = {}) {
  const firstLine = cmd.split('\n')[0].trim()
  const result = spawnSync('sh', ['-c', cmd], {
    input,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: capture ? ['pipe', 'pipe', 'inherit'] : input !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
  })
  if (result.error) fail(`命令无法执行：${firstLine}`, '确认本机有 sh、docker、ssh、scp 与网络后重试')
  if (result.status !== 0) fail(`命令退出码 ${result.status}：${firstLine}`, '按上面的输出定位原因')
  return result.stdout ?? ''
}

// ---- 环境变量文件的解析与合并（可测试的纯函数）----

/** 解析 KEY=VALUE 文本；注释与空行跳过，值保持原样。 */
export function parseEnvText(text) {
  const out = {}
  for (const line of String(text ?? '').split('\n')) {
    const t = line.trim()
    const i = t.indexOf('=')
    if (!t || t.startsWith('#') || i <= 0) continue
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  return out
}

function envText(record) {
  return Object.entries(record)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n') + '\n'
}

/**
 * 服务器环境变量文件的合并顺序：示例默认 < 开发机本机值 < 服务器现值 < 本次部署强制值。
 * 本机层与服务器层的空值视为"未配置"，落到下一层——否则示例里留空的 Key 会以空值盖掉配置过的值；
 * 开发机的 Key 因此只在服务器还没有（或为空）时种子进去，服务器上配置过的 Key 不会被后续部署抹掉。
 */
export function mergeDeployEnv({ example, local, server, forced }) {
  const withoutEmpty = (record) => Object.fromEntries(Object.entries(parseEnvText(record)).filter(([, v]) => v !== ''))
  return {
    ...parseEnvText(example),
    ...withoutEmpty(local),
    ...withoutEmpty(server),
    ...forced,
  }
}

// ---- 部署配置：环境变量 + 开发机本地的配置文件（不入库）----

function loadConfig() {
  const file = process.env.DEPLOY_ENV_FILE ?? '.deploy.env'
  const fileVars = existsSync(file) ? parseEnvText(readFileSync(file, 'utf8')) : {}
  const env = { ...fileVars, ...process.env } // 已导出的环境变量优先于文件
  const config = {
    ssh: env.DEPLOY_SSH ?? '',
    sshArgs: env.DEPLOY_SSH_ARGS ?? '',
    dir: env.DEPLOY_DIR ?? '~/atoms-demo',
    host: env.ATOMS_HOST ?? '',
    basePath: (env.ATOMS_BASE_PATH ?? '').trim().replace(/\/+$/, ''),
    traefikNetwork: env.TRAEFIK_NETWORK ?? '',
    keepImages: Math.max(1, Number(env.DEPLOY_KEEP_IMAGES ?? 3) || 3),
    envFile: file,
  }
  if (!config.ssh) fail('缺少 DEPLOY_SSH（目标服务器的 SSH 地址，user@host）', `在 ${config.envFile} 或环境变量里提供后重试`)
  if (/[\s'"]/.test(config.dir)) fail(`DEPLOY_DIR 含空格或引号：${config.dir}`, '换一个不含空格的部署目录')
  if (!/^[~\/]/.test(config.dir)) config.dir = `~/${config.dir}` // 相对路径按家目录理解
  if (config.basePath && !/^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(config.basePath)) {
    fail(`ATOMS_BASE_PATH 不是合法子路径：${config.basePath}`, '要形如 /atoms：以 / 开头，只用字母数字、下划线、连字符与斜杠，结尾不带 /')
  }
  if (config.host && config.traefikNetwork && !config.basePath) {
    fail('走 Traefik 入口时必须给出 ATOMS_BASE_PATH（应用整体挂在哪个子路径下，如 /atoms）', `在 ${config.envFile} 里加上后重试；不再用 Host 规则占用整个域根`)
  }
  return config
}

function remoteBase(config) {
  return `-o BatchMode=yes -o ConnectTimeout=10 ${config.sshArgs} ${config.ssh}`.trim()
}

/** 远端命令统一用单引号包裹，~ 由远端 shell 展开；因此目录里不允许出现单引号（loadConfig 已拦）。 */
function remote(config, cmd, opts = {}) {
  return sh(`ssh ${remoteBase(config)} '${cmd}'`, opts)
}

function remoteCapture(config, cmd, opts = {}) {
  return remote(config, cmd, { ...opts, capture: true })
}

function copyTo(config, localPath, remotePath) {
  sh(`scp -q -o BatchMode=yes ${config.sshArgs} ${localPath} ${config.ssh}:${remotePath}`)
}

function composeFiles(config) {
  return config.host && config.traefikNetwork ? 'compose.yaml:compose.traefik.yaml' : 'compose.yaml'
}

function forcedEnv(config, tag) {
  const forced = { ATOMS_IMAGE: `${IMAGE}:${tag}`, COMPOSE_FILE: composeFiles(config) }
  // 子路径与镜像是一对（前缀烧进构建产物）：路由规则和探活地址都以这份配置为准，避免服务器上残留旧值
  forced.ATOMS_BASE_PATH = config.basePath
  if (config.host) forced.ATOMS_HOST = config.host
  if (config.traefikNetwork) forced.TRAEFIK_NETWORK = config.traefikNetwork
  return forced
}

function readServerEnv(config) {
  return remoteCapture(config, `cat ${config.dir}/.env 2>/dev/null || true`)
}

function writeServerEnv(config, record) {
  // 密钥经 stdin 直接写进远端文件，不回显、不进日志
  remote(config, `cat > ${config.dir}/.env && chmod 600 ${config.dir}/.env`, { input: envText(record) })
}

/** 服务器上 atoms-demo 的镜像标签，按 docker 自己的"最新在前"排序（同内容重建会是同一镜像 ID）。 */
function remoteTags(config) {
  // --format 的值用双引号：外层的远端命令已经用单引号包裹，内部不能再出现单引号
  return remoteCapture(config, `docker images --format "{{.Tag}}" ${IMAGE}`)
    .split('\n')
    .filter(Boolean)
    .map((tag) => ({ tag }))
}

function serverImageRecord(config) {
  return parseEnvText(readServerEnv(config)).ATOMS_IMAGE ?? ''
}

function currentTag(config) {
  const image = serverImageRecord(config)
  return image.startsWith(`${IMAGE}:`) ? image.slice(IMAGE.length + 1) : ''
}

function healthCheck(config) {
  let ok = false
  for (let i = 0; i < 40; i += 1) {
    const body = remoteCapture(config, `curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:3000${config.basePath}/api/examples || true`).trim()
    if (body === '200') { ok = true; break }
    spawnSync('sleep', ['1'])
  }
  if (!ok) fail(`容器起来后 40 秒内 ${config.basePath}/api/examples 没有就绪`, 'docker compose logs 查看容器日志；确认后重试 deploy')
  console.log(`✓ 容器健康检查通过（127.0.0.1:3000${config.basePath}）`)

  // 静态资产探测：页面 200 但 /_nuxt/* 404 时浏览器拿到的是白屏（2026-12-17 的线上缺陷就是这一种，
  // 只探 API 漏得过）；从页面里取第一个资产地址实际拉一次。远端命令不能含单引号（remote 的包裹方式）。
  let assetOk = false
  let assetInfo = ''
  for (let i = 0; i < 5 && !assetOk; i += 1) {
    const probe = remoteCapture(config, [
      `page=$(curl -s -m 5 http://127.0.0.1:3000${config.basePath}/)`,
      'asset=$(printf %s "$page" | grep -oE "(src|href)=\\"[^\\"]*_nuxt/[^\\"]*\\"" | head -1 | cut -d"\\"" -f2)',
      'if [ -n "$asset" ]; then curl -s -m 5 -o /dev/null -w "%{http_code} $asset" "http://127.0.0.1:3000$asset"',
      'else echo NOASSET; fi',
    ].join('; ')).trim()
    if (probe === 'NOASSET') { assetInfo = probe; break }
    if (probe.startsWith('200 ')) { assetOk = true; assetInfo = probe }
    else { assetInfo = probe || 'EMPTY'; spawnSync('sleep', ['1']) }
  }
  if (assetOk) console.log(`✓ 静态资产可访问：${assetInfo.slice(4)}`)
  else if (assetInfo === 'NOASSET') fail('首页 HTML 里没有找到任何 /_nuxt/ 资产引用', '检查 nitro.serveStatic 与构建产物是否进了镜像；本地 npm run build && npm start 对照')
  else fail(`静态资产探测失败（${assetInfo}）`, 'docker compose logs 查看容器日志；在服务器上 curl 该资产地址定位')
  if (config.host) {
    // 容器重建后的几十秒里入口路由会短暂消失（旧容器移除、网关重新发现），所以带重试
    let body = ''
    for (let i = 0; i < 15; i += 1) {
      body = sh(`curl -s -m 8 http://${config.host}${config.basePath}/api/model-status || true`, { capture: true }).trim()
      if (body.includes('"status"')) break
      spawnSync('sleep', ['3'])
    }
    if (body.includes('"status"')) console.log(`✓ 入口可达（http://${config.host}${config.basePath}）：${body}`)
    else console.log(`! 入口在 45 秒重试内未探活成功——确认 ATOMS_HOST 与入口路由后，从浏览器打开验证`)
  }
}

function pruneImages(config, keepTag) {
  const keep = new Set([keepTag])
  const removable = remoteTags(config).filter(({ tag }) => !keep.has(tag)).slice(config.keepImages - 1)
  if (removable.length === 0) return
  remote(config, `docker rmi ${removable.map(({ tag }) => `${IMAGE}:${tag}`).join(' ')} >/dev/null 2>&1 || true`)
  console.log(`✓ 清理旧镜像 ${removable.length} 个（保留最近 ${config.keepImages} 个供回滚）`)
}

// ---- 三个子命令 ----

function deploy(config) {
  if (!existsSync('compose.yaml')) fail('没有找到 compose.yaml', '在仓库根目录执行 npm run deploy')
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const tag = process.env.ATOMS_IMAGE_TAG ?? `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`

  console.log(`== 1/5 构建镜像 ${IMAGE}:${tag}${config.basePath ? `（子路径 ${config.basePath}）` : ''}`)
  sh(`docker build --provenance=false -q --build-arg ATOMS_BASE_PATH=${config.basePath} -t ${IMAGE}:${tag} .`) // 关闭 provenance：目标机的 Docker 版本可能较旧，只认普通镜像清单

  console.log('== 2/5 整包传输（docker save | gzip | ssh | docker load）')
  sh(`docker save ${IMAGE}:${tag} | gzip -1 | ssh ${remoteBase(config)} 'gunzip -c | docker load'`, { timeoutMs: 900_000 })

  console.log('== 3/5 准备部署目录与配置')
  remote(config, `mkdir -p ${config.dir}/data`)
  copyTo(config, 'compose.yaml compose.traefik.yaml', `${config.dir.replace(/^~\/?/, '')}/`)
  const example = readFileSync('.env.example', 'utf8')
  const local = existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : ''
  const merged = mergeDeployEnv({ example, local, server: readServerEnv(config), forced: forcedEnv(config, tag) })
  const keyCount = Object.keys(merged).filter((k) => /API_KEY/.test(k) && merged[k]).length
  writeServerEnv(config, merged)
  console.log(`✓ 服务器环境变量文件已更新：${Object.keys(merged).length} 个键，其中非空密钥 ${keyCount} 个（值不显示）`)

  console.log('== 4/5 拉起（docker compose up -d）')
  remote(config, `cd ${config.dir} && docker compose up -d 2>&1 | tail -2`)

  console.log('== 5/5 健康检查')
  healthCheck(config)
  pruneImages(config, tag)
  console.log(`完成：当前版本 ${IMAGE}:${tag}。升级＝再次执行；回滚＝npm run deploy -- rollback`)
}

function rollback(config) {
  const current = currentTag(config)
  if (!current) fail('部署目录里还没有部署记录（ATOMS_IMAGE）', '先执行 npm run deploy')
  const previous = remoteTags(config).find(({ tag }) => tag !== current)
  if (!previous) fail(`服务器上没有可回滚的旧镜像（当前 ${IMAGE}:${current}）`, '旧镜像被清理光了；只能重新部署一个旧版本')
  const merged = mergeDeployEnv({ example: '', local: '', server: readServerEnv(config), forced: forcedEnv(config, previous.tag) })
  writeServerEnv(config, merged)
  console.log(`回滚：${IMAGE}:${current} → ${IMAGE}:${previous.tag}`)
  console.log(`注意：子路径是构建期烧进镜像的——回滚到的旧镜像若与当前 ATOMS_BASE_PATH（${config.basePath || '根路径'}）不一致，路由会对不上；那种情况重新 deploy 一个旧版本`)
  remote(config, `cd ${config.dir} && docker compose up -d 2>&1 | tail -2`)
  healthCheck(config)
  console.log('完成：已换回上一个版本。再执行一次 rollback 会回到更早的一版')
}

function status(config) {
  console.log(`当前版本：${serverImageRecord(config) || '（未部署）'}`)
  remote(config, `cd ${config.dir} 2>/dev/null && docker compose ps || echo '（部署目录不存在）'`)
  const model = remoteCapture(config, `curl -s -m 3 http://127.0.0.1:3000${config.basePath}/api/model-status || true`).trim()
  console.log(`模型状态（容器内）：${model || '（服务未就绪）'}`)
  if (config.host) {
    const publicModel = sh(`curl -s -m 8 http://${config.host}${config.basePath}/api/model-status || true`, { capture: true }).trim()
    console.log(`模型状态（入口）：${publicModel || '（入口未探活成功）'}`)
  }
}

function main() {
  const config = loadConfig()
  const action = process.argv[2] ?? 'deploy'
  if (action === 'deploy') deploy(config)
  else if (action === 'rollback') rollback(config)
  else if (action === 'status') status(config)
  else fail(`未知子命令：${action}`, '可用：deploy（缺省）、rollback、status')
}

// 被测试导入时不执行
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
