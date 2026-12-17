// 提示词文件按原文导入（ADR-0023）：服务端的打包工具把 .md 内联成字符串，这里补上它的类型。
// 放在 shared/ 下，是因为服务端与界面两个类型工程都会读到它导入的 server/ 代码，却只有这里对两者都可见。
declare module '*.md' {
  const content: string
  export default content
}
