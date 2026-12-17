// 单个服务进程：页面、接口、智能体与生成物预览都在这里（ADR-0005）。
// 模型 Key 与各类上限只从服务端环境变量读取，不进前端包（ADR-0003、ADR-0013）。
export default defineNuxtConfig({
  modules: ['@nuxt/ui'],
  ssr: false,
  devtools: { enabled: false },
  compatibilityDate: '2026-12-17',
  css: ['~/assets/css/main.css'],
  colorMode: { preference: 'dark', fallback: 'dark' },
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
