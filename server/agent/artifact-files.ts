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

/** 模型回复 → 文件映射：{"files":[{"path","content"}]}，逐项过白名单；入口缺失或形状不对返回 null（调用方回退旧 HTML 提取）。 */
export function modelOutputToFiles(raw: string): Record<string, string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.trim())
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const files = (parsed as { files?: unknown }).files
  if (!Array.isArray(files) || files.length === 0) return null
  const out: Record<string, string> = {}
  for (const entry of files) {
    if (typeof entry !== 'object' || entry === null) return null
    const { path, content } = entry as { path?: unknown; content?: unknown }
    if (typeof path !== 'string' || typeof content !== 'string' || !isAllowedArtifactPath(path)) return null
    out[path] = content
  }
  if (!Object.prototype.hasOwnProperty.call(out, REACT_ENTRY)) return null
  return out
}

/** 给模型看的现有产物：react 工程渲染成【路径】分块的文件清单，旧产物原样（ADR-0031，补丁按 path 落文件）。 */
export function promptViewOfArtifact(raw: string): string {
  const react = parseReactArtifact(raw)
  if (!react) return raw
  return Object.keys(react.files).sort().map((path) => `【${path}】\n${react.files[path]!}`).join('\n\n')
}
