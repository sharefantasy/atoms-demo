// 职责：react 文件树 → 单个自包含 HTML——sucrase 逐文件做 JSX/ESM 字符串变换，包进浏览器端模块注册表（ADR-0031）。
// 决策：ADR-0031；服务端只变换不执行，不变量 3 保持；装配结果仍走 injectRuntime（沙箱 + ADR-0030 垫片）。
// 与 Atoms 的取舍：竞品预览依赖在线构建管线；我们把 vendored React 随页携带，零网络请求、同一条沙箱验证路径。
import { transform } from 'sucrase'
import type { ReactArtifact } from './artifact-files'
import { REACT_DOM_PROD_MIN, REACT_PROD_MIN } from './react-vendor'

/** 把代码安全嵌进 <script>：截断标签写法转义（JS 字符串/正则里 \/ 都合法）。 */
function escapeScriptClose(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

/** 相对路径按 vite 习惯解析：补扩展名再查注册表。 */
const RUNTIME_BOOT = `
var __atomsModules = {};
function __atomsDefine(path, factory) { __atomsModules[path] = { factory: factory, exports: null }; }
function __atomsResolve(from, name) {
  if (name.charAt(0) !== '.') return name;
  // 栈式回退：'..' 弹掉上一段目录，与浏览器 URL/vite 的相对解析一致（2026-12-18 实测：
  // 旧实现把中段 '..' 直接丢弃，src/components/ 引 '../logic.js' 解析成 src/components/logic.js）
  var stack = from.split('/').slice(0, -1);
  var segs = name.split('/');
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (s === '' || s === '.') continue;
    if (s === '..') { stack.pop(); continue; }
    stack.push(s);
  }
  var base = stack.join('/');
  var cands = [base, base + '.jsx', base + '.js', base + '.css'];
  for (var i = 0; i < cands.length; i++) { if (Object.prototype.hasOwnProperty.call(__atomsModules, cands[i])) return cands[i]; }
  return base;
}
function __atomsRequire(from, name) {
  if (name === 'react') return window.React;
  if (name === 'react-dom/client') return { createRoot: window.ReactDOM.createRoot };
  var resolved = __atomsResolve(from, name);
  var m = __atomsModules[resolved];
  if (!m) throw new Error('找不到模块：' + name + '（从 ' + from + ' 引入）');
  if (!m.exports) {
    m.exports = {};
    var localRequire = function (dep) { return __atomsRequire(resolved, dep); };
    m.factory(localRequire, m, m.exports);
  }
  return m.exports;
}
`

export interface AssembleResult {
  ok: boolean
  html: string
  /** sucrase 变换失败与原因（逐文件），供构建层检查呈现。 */
  errors: string[]
}

/** 装配：index.html 作壳去脚本，注入 vendored React、注册表与全部模块，CSS 进 <style>。 */
export function assembleReactHtml(artifact: ReactArtifact): AssembleResult {
  const files = artifact.files
  const errors: string[] = []
  const defines: string[] = []
  const styles: string[] = []

  for (const path of Object.keys(files).sort()) {
    const content = files[path]!
    if (path.endsWith('.css')) {
      styles.push(`<style>\n${content.replace(/<\/style/gi, '<\\/style')}\n</style>`)
      // 注册成空模块：import './x.css' 在注册表世界里可解析，样式已进 <style>
      defines.push(`__atomsDefine(${JSON.stringify(path)}, function (require, module, exports) {});`)
      continue
    }
    if (/\.jsx?$/.test(path)) {
      let code: string
      try {
        code = transform(content, { transforms: ['jsx', 'imports'], filePath: path, production: true }).code
      } catch (e) {
        errors.push(`${path}：${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      defines.push(`__atomsDefine(${JSON.stringify(path)}, function (require, module, exports) {\n${escapeScriptClose(code)}\n});`)
      continue
    }
  }

  const shellRaw = files['index.html'] ?? '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<div id="root"></div>\n</body>\n</html>'
  // 壳里去掉模型写的脚本与外链（模块由注册表接管；外部资源本就被构建层检查拦）
  const shell = shellRaw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')

  const appScript = `<script>\n${RUNTIME_BOOT}\n${defines.join('\n')}\n__atomsRequire(null, ${JSON.stringify(artifact.entry)});\n</script>`
  let html = shell
  const headEnd = html.toLowerCase().indexOf('</head>')
  if (headEnd !== -1) html = html.slice(0, headEnd) + styles.join('\n') + '\n' + html.slice(headEnd)
  const bodyEnd = html.toLowerCase().indexOf('</body>')
  const vendorAndApp = `<script>\n${REACT_PROD_MIN}\n</script>\n<script>\n${REACT_DOM_PROD_MIN}\n</script>\n${appScript}`
  if (bodyEnd !== -1) html = html.slice(0, bodyEnd) + vendorAndApp + '\n' + html.slice(bodyEnd)
  else html += '\n' + vendorAndApp

  return { ok: errors.length === 0, html, errors }
}
