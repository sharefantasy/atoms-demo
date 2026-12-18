// 职责：vendored React 18.3.1 UMD 产物——把 base64 分块载荷解码回原文，装配时先 react 后 react-dom 内联进预览页（ADR-0031）。
// 决策：ADR-0031——不打 CDN、零网络请求；payload.ts 是上游官方 min.js 的逐字 base64（LICENSE-* 一并入库），Node 侧 Buffer 解码。
// 与 Atoms 的取舍：竞品预览依赖在线构建管线；我们把运行时随身携带。用 base64 是因为 nitro 开发态变换会破坏长字符串里的转义，纯 ASCII 载体对任何变换免疫。
import { REACT_B64, REACT_DOM_B64 } from './payload'

function decodeB64(parts: readonly string[]): string {
  return Buffer.from(parts.join(''), 'base64').toString('utf8')
}

export const REACT_DOM_PROD_MIN: string = decodeB64(REACT_DOM_B64)
export const REACT_PROD_MIN: string = decodeB64(REACT_B64)
