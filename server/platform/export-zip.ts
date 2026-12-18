// 职责：react 产物的工程导出——vite 标准 React 项目 zip（store-only 压缩，手写不引依赖）。
// 决策：ADR-0031；数据快照以 localStorage 种子引导写进 index.html（与单文件导出同语义，ADR-0030：只补空缺不覆盖）。
// 与 Atoms 的取舍：竞品交付发布/分享链接；我们交付 npm install 即跑的工程文件，评审离线可验。
import type { ReactArtifact } from '../agent/artifact-files'

export interface ZipEntry {
  path: string
  data: string
}

/** CRC-32（IEEE 802.3），查表法；store-only zip 只需要它。 */
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 生成 zip（全部 store 不压缩）：本地文件头 + 数据 + 中央目录 + 结尾记录。 */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const enc = new TextEncoder()
  const now = new Date()
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.path)
    const dataBytes = enc.encode(entry.data)
    const crc = crc32(dataBytes)
    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 0x0014, true) // 需要版本：2.0 足够
    lv.setUint16(6, 0x0800, true) // UTF-8 文件名
    lv.setUint16(8, 0, true) // store
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, dataBytes.length, true)
    lv.setUint32(22, dataBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)
    local.set(dataBytes, 30 + nameBytes.length)
    locals.push(local)
    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 0x0014, true)
    cv.setUint16(6, 0x0014, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, dataBytes.length, true)
    cv.setUint32(24, dataBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centrals.push(central)
    offset += local.length
  }
  const centralBytes = centrals.reduce((sum, c) => sum + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralBytes, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + centralBytes + 22)
  let at = 0
  for (const chunk of [...locals, ...centrals, end]) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/** 组出 vite 标准工程：工程文件 + package.json + vite.config.js + README + 数据种子。 */
export function assembleExportProject(artifact: ReactArtifact, projectName: string, data: Record<string, string>): ZipEntry[] {
  // 数据快照种子：只补空缺（与单文件导出同语义），经典脚本在模块脚本之前执行
  const seedPayload = JSON.stringify(data).replace(/</g, '\\u003c')
  const seed = `<script>try{var SEED=JSON.parse(${JSON.stringify(seedPayload)});for(var k in SEED){if(localStorage.getItem(k)===null)localStorage.setItem(k,SEED[k]);}}catch(e){}</script>`
  const indexHtml = (artifact.files['index.html'] ?? '').replace(
    /<script\s+type="module"\s+src="\/src\/main\.jsx"\s*><\/script>/i,
    `${seed}\n<script type="module" src="/src/main.jsx"></script>`,
  )
  const entries: ZipEntry[] = []
  for (const [path, content] of Object.entries(artifact.files)) {
    entries.push({ path, data: path === 'index.html' ? indexHtml : content })
  }
  const safeName = projectName.replace(/[^A-Za-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'atoms-app'
  entries.push({
    path: 'package.json',
    data: [
      '{',
      `  "name": "${safeName}",`,
      '  "private": true,',
      '  "version": "0.1.0",',
      '  "type": "module",',
      '  "scripts": {',
      '    "dev": "vite",',
      '    "build": "vite build",',
      '    "preview": "vite preview"',
      '  },',
      '  "dependencies": {',
      '    "react": "^18.3.1",',
      '    "react-dom": "^18.3.1"',
      '  },',
      '  "devDependencies": {',
      '    "@vitejs/plugin-react": "^4.3.4",',
      '    "vite": "^5.4.11"',
      '  }',
      '}',
      '',
    ].join('\n'),
  })
  entries.push({
    path: 'vite.config.js',
    data: ['import { defineConfig } from \'vite\';', 'import react from \'@vitejs/plugin-react\';', '', 'export default defineConfig({', '  plugins: [react()],', '});', ''].join('\n'),
  })
  entries.push({
    path: 'README.md',
    data: [
      `# ${projectName}`,
      '',
      '由 Atoms Demo 导出的 React 工程。本地运行：',
      '',
      '```bash',
      'npm install',
      'npm run dev',
      '```',
      '',
      '导出时的数据快照以 localStorage 种子的形式写在 index.html 里，首次打开只补空缺、不覆盖已有数据。',
      '',
    ].join('\n'),
  })
  return entries.sort((a, b) => (a.path < b.path ? -1 : 1))
}
