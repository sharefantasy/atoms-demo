import { defineConfig, type Plugin } from 'vitest/config'

// 单元测试跑在 Vite 上。服务端的打包工具把 .md 的导入直接当成原文（提示词文件，ADR-0023），
// Vite 没有这条规则，这里照它做同样的事，让测试与真实运行读到同一份文件。
const rawMarkdown: Plugin = {
  name: 'atoms-raw-markdown',
  transform(code, id) {
    return id.endsWith('.md') ? { code: `export default ${JSON.stringify(code)}`, map: null } : null
  },
}

// 服务端的纯逻辑（流水线、限流、错误分类、补丁、存储、演示数据回放）不依赖 Nitro，直接在 Node 里测。
export default defineConfig({
  plugins: [rawMarkdown],
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
  },
})
