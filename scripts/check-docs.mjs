#!/usr/bin/env node
// 文档与入库内容的机械检查（交付物清单 §5）：链接可达、固定三节、代码围栏成对、保密与术语、Key 不进前端包。
// "图可解析"只检查 mermaid 围栏成对且非空；语法由渲染方（仓库托管平台）解析，这里不引入依赖。
// 用法：npm run check:docs。退出码非 0 表示有问题。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'

const root = resolve(dirname(new URL(import.meta.url).pathname), '..')
const problems = []
const note = (file, message) => problems.push(`${file}：${message}`)

// ---- 要检查的文件 = 将来会进仓库的文件：已跟踪的加上未被忽略的 ----
function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    return out.split('\n').filter(Boolean)
  } catch {
    return []
  }
}
function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, acc)
    else acc.push(relative(root, full))
  }
  return acc
}
const files = trackedFiles()
if (files.length === 0) {
  console.log('（没有 git 可用，按目录扫描）')
  files.push(...['AGENTS.md', 'README.md', '.env.example', '.gitignore'], ...walk(join(root, 'adr')), ...walk(join(root, 'docs')), ...walk(join(root, 'app')), ...walk(join(root, 'server')), ...walk(join(root, 'shared')), ...walk(join(root, 'tests')), ...walk(join(root, 'scripts')))
}
const textOf = (file) => readFileSync(join(root, file), 'utf8')
const markdown = files.filter((f) => extname(f) === '.md')

// ---- 1. 链接可达（相对链接都指向存在的文件或目录）----
for (const file of markdown) {
  const text = textOf(file)
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1]
    if (/^(https?:|mailto:|#)/.test(target)) continue
    const path = target.split('#')[0]
    if (!path) continue
    let decoded = path
    try {
      decoded = decodeURIComponent(path)
    } catch {
      // 保留原样
    }
    if (!existsSync(resolve(root, dirname(file), decoded))) note(file, `链接指向不存在的文件：${target}`)
  }
}

// ---- 2. 固定三节：设计类文档以"优势、与竞品的差异、复查方式"三节结尾（ADR-0026） ----
const designDocs = markdown.filter((f) => /^docs\/design\/[^/]+\.md$/.test(f) || f === 'docs/deliverables.md')
for (const file of designDocs) {
  const headings = [...textOf(file).matchAll(/^## \d+\. (.+)$/gm)].map((m) => m[1].trim())
  const tail = headings.slice(-3).join(' / ')
  if (tail !== '优势 / 与竞品的差异 / 复查方式') note(file, `结尾三节应是"优势 / 与竞品的差异 / 复查方式"（ADR-0026），实际是：${tail || '（没有编号的二级标题）'}`)
}

// ---- 3. 代码围栏成对；mermaid 块非空 ----
for (const file of markdown) {
  const lines = textOf(file).split('\n')
  let open = null
  lines.forEach((line, i) => {
    if (!line.startsWith('```')) {
      if (open) open.body += 1
      return
    }
    if (open === null) open = { lang: line.slice(3).trim(), line: i + 1, body: 0 }
    else {
      if (open.lang === 'mermaid' && open.body === 0) note(file, `第 ${open.line} 行的 mermaid 块是空的`)
      open = null
    }
  })
  if (open !== null) note(file, `第 ${open.line} 行的代码围栏没有闭合`)
}

// ---- 4. 保密与术语：在所有会入库的文件里找 ----
const rules = [
  [/sk-[A-Za-z0-9]{20,}/, (hit) => `疑似模型 Key：「${hit}」`],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, (hit) => `私钥：「${hit}」`],
  [/MODEL_[A-Z_]*API_KEY[ \t]*=[ \t]*([^\s#]*)/, (hit) => (hit[1] === "" || /^test(?![A-Za-z0-9])/.test(hit[1]) ? null : `给模型 Key 赋了值：「${hit[0].slice(0, 40)}」`)],
  [/(?<![.\d])1[3-9]\d{9}(?![.\d])/, (hit) => `疑似手机号：「${hit}」`],
  // 公网 IP 地址不入库（部署机信息）；环回、内网段与文档/测试占位地址（RFC 5737、1.2.3.4）豁免
  [/(?<![.\d])(?!(?:127|0|10)\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|1\.2\.3\.4(?!\d))\d{1,3}(?:\.\d{1,3}){3}(?!\d)/, (hit) => `疑似部署机或主机的公网 IP 地址：「${hit}」`],
  [/\bnotes\//, (hit) => `引用了本地资料目录：「${hit}」`],
  [/\bmaterials\//, (hit) => `引用了本地资料目录：「${hit}」`],
  [/\.weaver\b/, (hit) => `引用了本地流程状态目录：「${hit}」`],
  [/DeepWisdom/, () => '出现了招聘方的名称'],
]
for (const file of files) {
  if (/^(package-lock\.json|scripts\/.+)$/.test(file)) continue
  let text
  try {
    text = textOf(file)
  } catch {
    continue
  }
  // AGENTS.md 末尾由工具生成的路由段保持原样，不参与内部工具名的检查
  const routingBlock = /<!-- weaver:routing:v1 begin[^>]*-->[\s\S]*?<!-- weaver:routing:v1 end -->/
  if (file === 'AGENTS.md') text = text.replace(routingBlock, '')
  if (/weaver/i.test(text)) note(file, '出现了内部工具名')
  for (const [pattern, message] of rules) {
    const hit = text.match(pattern)
    const result = hit ? message(hit, file) : null
    if (result) note(file, result)
  }
  if (/(^|\/)\.env(\.[^/]+)?$/.test(file) && file !== '.env.example') note(file, '环境变量文件不该入库')
  if (/^(data|\.output|\.nuxt|node_modules|test-results|playwright-report)\//.test(file)) note(file, '本机产物不该入库')
}

// ---- 5. Key 不进前端包（构建过才检查）----
const publicDir = join(root, '.output', 'public')
if (existsSync(publicDir)) {
  for (const file of walk(publicDir)) {
    if (!/\.(js|html|css|json)$/.test(file)) continue
    const text = readFileSync(join(root, file), 'utf8')
    if (/MODEL_(BACKUP_)?API_KEY/.test(text)) note(relative(root, file), '前端包里出现了 Key 的环境变量名')
  }
}

if (problems.length === 0) {
  console.log(`check:docs 通过：${files.length} 个入库文件，${markdown.length} 份 Markdown，${designDocs.length} 份设计类文档。`)
} else {
  for (const problem of problems) console.log(`✗ ${problem}`)
  console.log(`check:docs 未通过：${problems.length} 处问题。`)
  process.exit(1)
}
