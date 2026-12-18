// 增量补丁：每条"找到—替换"必须在现有文件里恰好命中一次，命中 0 次或多次都算错误（不变量 5）。
// 对应决策：ADR-0008（补丁而不是整份重写）；react 多文件产物按 path 逐文件替换（ADR-0031）。ok 为 false 时 html 原样返回，不做部分替换。
// 与 Atoms 的取舍：Atoms 的文档没有说明一次修改怎样落到代码；这里明确规定为补丁、精确替换，应用不上就是构建层检查不通过、结果进草稿区——"只改要改的"只有能被检查才成立。

import { isAllowedArtifactPath, parseReactArtifact, serializeReactArtifact } from './artifact-files'

export interface PatchEntry {
  /** react 工程的目标文件路径；旧单文件产物不带（ADR-0031）。 */
  path?: string
  find: string
  replace: string
  /** 新建文件：replace 是全文，path 必填且不得已存在。 */
  create?: boolean
}

export interface PatchResult {
  ok: boolean
  html: string
  errors: string[]
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0
  let count = 0
  let at = haystack.indexOf(needle)
  while (at >= 0) {
    count += 1
    at = haystack.indexOf(needle, at + needle.length)
  }
  return count
}

export function applyPatches(html: string, patch: PatchEntry[]): PatchResult {
  const errors: string[] = []
  for (let i = 0; i < patch.length; i++) {
    const entry = patch[i]
    if (!entry) continue
    const hits = countOccurrences(html, entry.find)
    if (hits !== 1) {
      errors.push(`第 ${i + 1} 条补丁命中了 ${hits} 次（需要恰好一次）`)
    }
  }
  if (errors.length > 0) {
    return { ok: false, html, errors }
  }
  let out = html
  for (const entry of patch) {
    // 用函数形式的替换，避免 replace 里出现 $& 等模式时被解释
    out = out.replace(entry.find, () => entry.replace)
  }
  return { ok: true, html: out, errors }
}

// ---- react 多文件产物的补丁（ADR-0031）----
// 决策：每条带 path 的补丁在目标文件里精确替换；create 新建文件；命中不了就是错误，与单文件同一纪律。

/** 应用到产物：react 清单逐文件替换后重新序列化；旧产物走单文件整串替换。 */
export function applyArtifactPatches(current: string, patch: PatchEntry[]): PatchResult {
  const react = parseReactArtifact(current)
  if (!react) return applyPatches(current, patch)
  const files: Record<string, string> = { ...react.files }
  const errors: string[] = []
  for (let i = 0; i < patch.length; i++) {
    const entry = patch[i]
    if (!entry) continue
    const label = `第 ${i + 1} 条补丁`
    if (entry.create) {
      if (!entry.path || !isAllowedArtifactPath(entry.path)) {
        errors.push(`${label}要新建的文件路径不合法`)
        continue
      }
      if (files[entry.path] !== undefined) {
        errors.push(`${label}要新建 ${entry.path}，但它已存在`)
        continue
      }
      if (entry.replace.trim() === '') {
        errors.push(`${label}新建文件的内容是空的`)
        continue
      }
      files[entry.path] = entry.replace
      continue
    }
    if (!entry.path || !isAllowedArtifactPath(entry.path) || files[entry.path] === undefined) {
      errors.push(`${label}没有可用的目标文件（path 缺失或不在工程里）`)
      continue
    }
    const hits = countOccurrences(files[entry.path]!, entry.find)
    if (hits !== 1) {
      errors.push(`${label}在 ${entry.path} 里命中了 ${hits} 次（需要恰好一次）`)
      continue
    }
    files[entry.path] = files[entry.path]!.replace(entry.find, () => entry.replace)
  }
  if (errors.length > 0) return { ok: false, html: current, errors }
  return { ok: true, html: serializeReactArtifact(files), errors }
}
