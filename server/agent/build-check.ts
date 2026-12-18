// 构建层检查：服务端对生成物只做文本级检查，不执行生成物的代码（不变量 3）。
// 八项：大小、输出完整、HTML 结构、脚本可编译、不引用外部资源、数据经存储桥存取、验证项的定位名都在代码里、补丁精确应用。

import type { CheckItem, Language } from '../../shared/types/platform'
import { loadConfig } from '../config'
import { buildCheckLabels } from './labels'
import { hasDataTest } from './selectors'
import { transform } from 'sucrase'

export interface BuildCheckInput {
  html: string
  /** react 多文件产物给出（ADR-0031）：html 传拼接文本，脚本可编译逐文件过 sucrase，完整性以 JSON 可解析为准。 */
  files?: Record<string, string>
  truncated: boolean
  isPatch: boolean
  patchErrors: string[]
  artifactBytes: number
  /** 这一次运行的验证项用到的 data-test 名；缺省表示不带验证项（不核对）。 */
  requiredDataTests?: string[]
}

const EXTERNAL_PATTERNS: RegExp[] = [
  /https?:\/\//i,
  /(?:\s(?:src|href|action|poster|data)\s*=\s*["']?\s*)\/\//i,
  /<script\b[^>]*\ssrc\s*=/i,
  /<link\b[^>]*\shref\s*=/i,
  /@import\b/i,
  /url\(\s*["']?\s*(?:https?:)?\/\//i,
]

export function runBuildCheck(input: BuildCheckInput, lang: Language = 'zh'): CheckItem[] {
  const t = buildCheckLabels(lang)
  const limit = loadConfig().limits.artifactBytes
  const items: CheckItem[] = []

  const sizeOk = input.artifactBytes <= limit
  items.push({
    id: 'size',
    label: t.size,
    passed: sizeOk,
    detail: sizeOk ? `${formatKb(input.artifactBytes)} KB ≤ ${formatKb(limit)} KB` : `${t.sizeOver}：${formatKb(input.artifactBytes)} KB > ${formatKb(limit)} KB`,
  })

  // react 产物的完整性 = 清单可解析（pipeline 只在解析成功后才走检查），单文件产物看 </html> 收尾
  const completeOk = input.files ? !input.truncated : !input.truncated && input.html.trimEnd().endsWith('</html>')
  items.push({
    id: 'complete',
    label: t.complete,
    passed: completeOk,
    detail: completeOk ? t.detailCompleteOk : t.detailTruncated,
  })

  const lower = input.html.toLowerCase()
  const htmlOk =
    lower.includes('<!doctype html') || lower.includes('<html') ? lower.includes('</html>') && lower.includes('<body') : false
  items.push({
    id: 'html',
    label: t.html,
    passed: htmlOk,
    detail: htmlOk ? t.detailOk : t.detailHtml,
  })

  const scriptProblems: string[] = []
  if (input.files) {
    // react 产物：逐文件过 sucrase——只做字符串变换，变换抛错即语法问题（不变量 3 保持）
    const codeFiles = Object.keys(input.files).filter((p) => /\.(jsx|js)$/.test(p)).sort()
    for (const path of codeFiles) {
      try {
        transform(input.files[path]!, { transforms: ['jsx', 'imports'], filePath: path, production: true })
      } catch (e) {
        scriptProblems.push(`${path}：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    items.push({
      id: 'scripts',
      label: t.scripts,
      passed: scriptProblems.length === 0,
      detail: scriptProblems.length === 0 ? `${codeFiles.length} 个文件均可编译` : scriptProblems.join('；'),
    })
  } else {
    const scripts = extractInlineScripts(input.html)
    for (let i = 0; i < scripts.length; i++) {
      const code = scripts[i]
      if (code === undefined || code.trim() === '') continue
      try {
        // 只编译不运行：new Function 只做语法解析
        new Function(code)
      } catch (e) {
        scriptProblems.push(`第 ${i + 1} 段脚本：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    items.push({
      id: 'scripts',
      label: t.scripts,
      passed: scriptProblems.length === 0,
      detail: scriptProblems.length === 0 ? `${scripts.length} 段脚本均可编译` : scriptProblems.join('；'),
    })
  }

  // react 产物（ADR-0031）：index.html 里的 vite 标准入口脚本由装配器接管（剥掉重装），
  // 不算外部引用；其余外链照拦。
  const externalScanText = input.files
    ? input.html.replace(/<script\s+type="module"\s+src="\/src\/main\.jsx"\s*><\/script>/gi, '')
    : input.html
  const externalHits: string[] = []
  for (const pattern of EXTERNAL_PATTERNS) {
    const m = pattern.exec(externalScanText)
    const hit = m?.[0]?.trim().slice(0, 60)
    if (hit) externalHits.push(hit)
  }
  const selfContainedOk = externalHits.length === 0
  items.push({
    id: 'selfContained',
    label: t.selfContained,
    passed: selfContainedOk,
    detail: selfContainedOk ? t.detailOk : `${t.detailExternal}：${externalHits[0]}`,
  })

  // 持久化契约就是 localStorage，沙箱里由平台垫实现（ADR-0030），不再拦；垫片只垫 localStorage，
  // sessionStorage 与 indexedDB 仍没有、仍拦（前者语义本就不是持久化，后者不垫）。
  const usesUnsupportedStorage = /\b(?:sessionStorage|indexedDB)\b/.test(input.html)
  const storageOk = !usesUnsupportedStorage
  // 存储桥只有 get / set / remove 三个方法（server/preview/runtime.ts）。调了别的（实测 2026-12-17：模型写了 window.atoms.setItem / getItem）数据存不进去，
  // 行为层验证要到"刷新后仍在"才发现；在这里按文本拦下，原因直接指向正确的调用。按文本判断，只认 window.atoms.方法( 这种写法。
  const unknownBridgeCalls = [
    ...new Set(
      [...input.html.matchAll(/\bwindow\s*\.\s*atoms\s*(?:\?\.)?\.\s*([A-Za-z_$][\w$]*)\s*\(/g)]
        .map((m) => m[1]!)
        .filter((name) => !['get', 'set', 'remove'].includes(name)),
    ),
  ]
  // 读写返回的是 Promise。拿到结果直接赋值或直接解析、没有 await 的（实测 2026-12-17：raw = window.atoms.get(KEY) 之后 JSON.parse(raw)）读到的永远是空，
  // 同样在这里拦下。只认"赋值 ="与"JSON.parse("紧挨着的写法，其余交给行为层验证。
  const unawaitedGets = [...input.html.matchAll(/\bwindow\s*\.\s*atoms\s*(?:\?\.)?\.\s*get\s*\(/g)].filter((m) => {
    const before = input.html.slice(Math.max(0, m.index - 40), m.index)
    return /(?:=\s*|JSON\s*\.\s*parse\s*\(\s*)$/.test(before) && !/await\s*$/.test(before)
  }).length
  const bridgeOk = unknownBridgeCalls.length === 0 && unawaitedGets === 0
  items.push({
    id: 'storage',
    label: t.storage,
    passed: storageOk && bridgeOk,
    detail: !storageOk
      ? t.detailStorage
      : unknownBridgeCalls.length > 0
        ? `${t.detailBridge}：${unknownBridgeCalls.join('、')}`
        : unawaitedGets > 0
          ? t.detailAwait
          : t.detailOk,
  })

  // 验证项用 data-test 定位，代码里没有这个名字，行为层验证必然找不到元素（ADR-0020）。
  // 在这里用文本核对拦下，原因比"期望 1 个，实际 0 个"直接；实测模型会漏掉用脚本创建的元素上的定位名。
  const required = input.requiredDataTests ?? []
  const missing = required.filter((name) => !hasDataTest(input.html, name))
  items.push({
    id: 'selectors',
    label: t.selectors,
    passed: missing.length === 0,
    detail:
      missing.length > 0
        ? `${t.detailSelectorsMissing}：${missing.join('、')}`
        : required.length === 0
          ? t.detailSelectorsNone
          : t.detailSelectorsOk(required.length),
  })

  if (!input.isPatch) {
    items.push({
      id: 'patch',
      label: t.patch,
      passed: true,
      detail: t.patchNotApplicable,
    })
  } else {
    items.push({
      id: 'patch',
      label: t.patch,
      passed: input.patchErrors.length === 0,
      detail:
        input.patchErrors.length === 0
          ? t.detailPatchOk
          : input.patchErrors.join('；'),
    })
  }
  return items
}

export function allPassed(items: CheckItem[]): boolean {
  return items.every((item) => item.passed)
}

function formatKb(bytes: number): string {
  return (bytes / 1024).toFixed(1)
}

/** 抽出所有内联 <script> 正文；带 src 的外链脚本不属于本文件，交给"不引用外部资源"去判。 */
function extractInlineScripts(html: string): string[] {
  const out: string[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1]
    const body = m[2]
    if (attrs === undefined || body === undefined) continue
    if (/\ssrc\s*=/i.test(attrs)) continue
    out.push(body)
  }
  return out
}
