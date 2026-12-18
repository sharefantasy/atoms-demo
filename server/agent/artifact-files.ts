// 职责：react 多文件产物的清单解析/序列化、路径白名单与体积口径（ADR-0031）。
// 决策：存储层 artifact 仍是字符串——react 产物是 JSON 清单，读出来能解析且 kind 匹配即按 react 处理，旧单文件 HTML 零迁移。
// 与 Atoms 的取舍：竞品始终工程形态；我们两种产物并存，历史项目不动。
export interface ReactArtifact {
  kind: 'react'
  entry: string
  files: Record<string, string>
}

export const REACT_ENTRY = 'src/main.jsx'

/** 路径白名单：index.html 或 src/ 下的 .jsx/.js/.css；不允许 .. 与目录穿越。 */
export function isAllowedArtifactPath(path: string): boolean {
  if (path === 'index.html') return true
  if (!path.startsWith('src/')) return false
  if (path.includes('..') || path.includes('//')) return false
  return /\.(jsx|js|css)$/.test(path)
}

/** 存储字符串能解析成合法 react 清单就返回它；否则 null（调用方按旧单文件 HTML 处理）。 */
/** 产物形态（ADR-0031 收敛补记）：给版本盖戳用——能按 react 工程解析就是 react，否则是旧单文件。 */
export function artifactForm(raw: string): 'react' | 'html' {
  return parseReactArtifact(raw) ? 'react' : 'html'
}

export function parseReactArtifact(raw: string): ReactArtifact | null {
  if (!raw.startsWith('{"kind":"react"')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const obj = parsed as { kind?: unknown; entry?: unknown; files?: unknown }
  if (obj.kind !== 'react' || typeof obj.entry !== 'string' || typeof obj.files !== 'object' || obj.files === null) return null
  const files: Record<string, string> = {}
  for (const [path, content] of Object.entries(obj.files as Record<string, unknown>)) {
    if (typeof content !== 'string' || !isAllowedArtifactPath(path)) return null
    files[path] = content
  }
  if (!Object.prototype.hasOwnProperty.call(files, REACT_ENTRY)) return null
  return { kind: 'react', entry: REACT_ENTRY, files }
}

/** 序列化成确定性形态（键序稳定），前缀供解析端快速排除旧 HTML。 */
export function serializeReactArtifact(files: Record<string, string>): string {
  const sorted: Record<string, string> = {}
  for (const path of Object.keys(files).sort()) sorted[path] = files[path]!
  return JSON.stringify({ kind: 'react', entry: REACT_ENTRY, files: sorted })
}

/** 拼接全部文件文本——构建层检查的外部资源/存储/data-test 正则作用于此。 */
export function reactFilesText(files: Record<string, string>): string {
  return Object.keys(files)
    .sort()
    .map((path) => files[path]!)
    .join('\n')
}

/** 体积口径：全部文件按 UTF-8 字节合计。 */
export function reactArtifactBytes(files: Record<string, string>): number {
  return Object.values(files).reduce((sum, content) => sum + Buffer.byteLength(content, 'utf8'), 0)
}

/** 模型回复 → 文件映射的三态判定（ADR-0031）：files 成功；notJson 是回复根本不是 JSON（走旧单文件 HTML 路径）；invalid 是 JSON 清单但哪里不对、原因写明。
 *  容忍围栏与前后说明：``` 围栏剥掉，再取首个 { 到末个 }。此前裸 JSON.parse 会把带围栏的合法清单判死，落到 HTML 兜底后从 JSON 字符串里
 *  切出带字面 \n 的残片存成产物（2026-12-18 实测）；区分三态之后，这种回复按"清单不合法、原因附回去重试"处理，不再产出残片。 */
export type FilesParse = { files: Record<string, string> } | { notJson: true; invalid?: undefined } | { notJson?: false; invalid: string }

export function parseModelFiles(raw: string): FilesParse {
  let s = raw.trim()
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenced?.[1] !== undefined) s = fenced[1]!.trim()
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first < 0 || last <= first) return { notJson: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(s.slice(first, last + 1))
  } catch {
    return { notJson: true }
  }
  if (typeof parsed !== 'object' || parsed === null) return { notJson: true }
  const entries = (parsed as { files?: unknown }).files
  if (!Array.isArray(entries)) return { invalid: '是 JSON 但没有 files 数组（要 {"files":[{"path","content"}]}）' }
  if (entries.length === 0) return { invalid: 'files 数组是空的' }
  const out: Record<string, string> = {}
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) return { invalid: 'files 里有不是对象的条目' }
    const { path, content } = entry as { path?: unknown; content?: unknown }
    if (typeof path !== 'string' || typeof content !== 'string') return { invalid: `条目缺 path 或 content：${JSON.stringify(entry).slice(0, 120)}` }
    if (!isAllowedArtifactPath(path)) return { invalid: `路径不在白名单（index.html 或 src/ 下的 .jsx/.js/.css）：${path}` }
    out[path] = content
  }
  if (!Object.prototype.hasOwnProperty.call(out, REACT_ENTRY)) return { invalid: `缺入口文件 ${REACT_ENTRY}` }
  return { files: out }
}

/** 兼容旧调用：只关心成功与否。 */
export function modelOutputToFiles(raw: string): Record<string, string> | null {
  const parsed = parseModelFiles(raw)
  return 'files' in parsed ? parsed.files : null
}

/** 给模型看的现有产物：react 工程渲染成【路径】分块的文件清单，旧产物原样（ADR-0031，补丁按 path 落文件）。 */
export function promptViewOfArtifact(raw: string): string {
  const react = parseReactArtifact(raw)
  if (!react) return raw
  return Object.keys(react.files).sort().map((path) => `【${path}】\n${react.files[path]!}`).join('\n\n')
}
