// 单个服务进程：页面、接口、智能体与生成物预览都在这里（ADR-0005）。
// 模型 Key 与各类上限只从服务端环境变量读取，不进前端包（ADR-0003、ADR-0013）。
export default defineNuxtConfig({
  modules: ['@nuxt/ui'],
  ssr: false,
  devtools: { enabled: false },
  compatibilityDate: '2026-12-17',
  css: ['~/assets/css/main.css'],
  colorMode: { preference: 'dark', fallback: 'dark' },
  // 图标随构建打包进前端包（设计规范：不加载外部图标脚本）。
  // 静态资源内联进服务端包：这个应用没有服务端渲染，页面全靠 /_nuxt/ 下的样式与脚本，
  // 构建产物按相对路径读盘一旦错位，它们会全部 404、页面空白；内联后不依赖读盘路径。
  icon: { clientBundle: { scan: true } },
  nitro: { serveStatic: 'inline' },
  app: {
    head: {
      title: 'Atoms Demo',
      htmlAttrs: { lang: 'zh-CN', class: 'dark' },
    },
  },
  runtimeConfig: {
    dataDir: '',
    public: { appName: 'Atoms Demo' },
  },
})
