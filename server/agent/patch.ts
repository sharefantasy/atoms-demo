// 增量补丁：每条"找到—替换"必须在现有文件里恰好命中一次，命中 0 次或多次都算错误（不变量 5）。
// 对应决策：ADR-0008（补丁而不是整份重写）。ok 为 false 时 html 原样返回，不做部分替换。
// 与 Atoms 的取舍：Atoms 的文档没有说明一次修改怎样落到代码；这里明确规定为补丁、精确替换，应用不上就是构建层检查不通过、结果进草稿区——"只改要改的"只有能被检查才成立。

export interface PatchEntry {
  find: string
  replace: string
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
