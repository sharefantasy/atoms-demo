---
schema_version: adr/v1
adr_id: ADR-0007
title: "界面规范用 Tailwind CSS v4 + 语义令牌 + Reka UI；组件层默认 Nuxt UI v4"
status: accepted
created_at: "2026-12-16"
decided_at: "2026-12-16"
deciders: [范啟能]
gate_receipt: null
supersedes: []
superseded_by: null
scope: [design, architecture]
evidence_refs:
  - path: https://ui.nuxt.com/docs/getting-started/theme
    note: "主题配置入口与七个语义色别名"
  - path: https://ui.nuxt.com/docs/getting-started/theme/css-variables
    note: "--ui-* 令牌清单与 .dark 切换方式"
  - path: https://ui.nuxt.com/components/chat
    note: "聊天类组件清单及其对 Vercel AI SDK 的依赖"
  - path: https://v3.shadcn-vue.com/docs/tailwind-v4
    note: "shadcn-vue 的 Tailwind v4 与 CSS 变量令牌方案（退路）"
body_digest_at_accepted: null
---

# ADR-0007: 界面规范用 Tailwind CSS v4 + 语义令牌 + Reka UI；组件层默认 Nuxt UI v4

## 背景

用户要求找一个"好用就手"的 UI/UX 设计规范框架，务求标准化设计。同时已有两条约束：全栈 TypeScript + Vue 且代码量最小（ADR-0004）；产品界面是深色、工具型的（左侧对话过程、右侧预览、候选并排比较）。

2026-12-16 查 npm 得到的候选事实：

| 候选 | 版本 | 许可 | 维护信号 | 底座 |
|---|---|---|---|---|
| @nuxt/ui（Nuxt UI v4） | 4.13.2 | MIT | 持续发版 | Reka UI + Tailwind CSS v4 |
| shadcn-vue | 2.9.0 | MIT | 持续发版 | Reka UI + Tailwind CSS v4 |
| naive-ui | 2.45.3 | MIT | 最近发版 2026-08-27 | 自带样式 |
| element-plus | 2.14.9 | MIT | 持续发版 | 自有 CSS 变量体系 |
| ant-design-vue | 4.2.6 | MIT | 最近发版 2025-12-21 | Ant Design 令牌 |
| @arco-design/web-vue | 2.59.0 | MIT | 持续发版 | 自有令牌 |
| tdesign-vue-next | 1.21.1 | MIT | 持续发版 | TDesign 令牌 |
| vuetify | 4.4.1 | MIT | 持续发版 | Material Design |
| primevue | 5.0.6 | 元数据写"见仓库内 LICENSE.md"，未核实 | — | 自有主题 |

底座版本：reka-ui 2.12.0、tailwindcss 4.3.5。

**先过硬性门槛，再打分。** 门槛：① Vue 3 + TypeScript 一等支持；② 许可明确允许公开与商用；③ 近一年持续发版；④ 语义化设计令牌且支持深色；⑤ 运行时不依赖外部资源。PrimeVue 因 ② 未能确认而不进入评分；Ant Design Vue 和 Naive UI 过门槛但维护信号弱，在评分中扣分。

**加权评分**（1–5 分；分数是我的判断，不是测量值）：

| 候选 | A 令牌标准化 30% | B 代码量与效率 25% | C 深色工具型观感 20% | D 维护与生态 15% | E 交互与无障碍 10% | 加权 |
|---|---|---|---|---|---|---|
| Nuxt UI v4 | 4 | 5 | 5 | 4 | 4 | **4.45** |
| shadcn-vue | 5 | 3 | 5 | 4 | 4 | 4.25 |
| Element Plus | 3 | 4 | 3 | 4 | 3 | 3.40 |
| Vuetify | 3 | 4 | 2 | 4 | 4 | 3.30 |
| Naive UI | 3 | 3 | 4 | 2 | 3 | 3.05 |
| Arco Design Vue | 3 | 3 | 3 | 3 | 3 | 3.00 |
| TDesign Vue Next | 3 | 3 | 3 | 3 | 3 | 3.00 |
| Ant Design Vue | 3 | 3 | 3 | 2 | 3 | 2.85 |

## 决策

1. **规范底座**：Tailwind CSS v4（间距、字阶、圆角、颜色的刻度来自它的 `@theme`）+ 一套语义令牌（CSS 变量，深浅两套，默认深色）+ Reka UI 无头交互原语（键盘、焦点、无障碍交给它）。
2. **令牌命名直接沿用 Nuxt UI 的 `--ui-*` 体系**，不另造一套：颜色 `--ui-primary / secondary / success / info / warning / error`；文字 `--ui-text`（及 `-dimmed / -muted / -toned / -highlighted / -inverted`）；背景 `--ui-bg`（及 `-muted / -elevated / -accented / -inverted`）；边框 `--ui-border`（及 `-muted / -accented / -inverted`）；圆角 `--ui-radius`。深色由 `.dark` 类切换。业务代码只用语义令牌，不直接写调色板色值。
3. **组件层默认 Nuxt UI v4**：与退路同底座，组件最全（含聊天、页面、仪表盘等此前付费的组件），既可作 Nuxt 模块也可作 Vite 插件使用，因此不与"Nuxt 还是 Vite"的后续决策冲突。
4. **退路是 shadcn-vue**：底座相同，切换只动组件层。
5. 仓库所有者已在 2026-12-16 的功能设计闸门确认本决策；组件层的最终取舍在全栈框架形态定下之后（技术设计阶段）落定。

```mermaid
flowchart TB
    TW["Tailwind CSS v4<br/>间距 · 字阶 · 圆角 · 颜色刻度"] --> TK["语义令牌<br/>--ui-bg · --ui-text · --ui-border · --ui-primary"]
    RK["Reka UI<br/>无头交互原语"] --> CP["组件层<br/>Nuxt UI v4（退路 shadcn-vue）"]
    TK --> CP
    CP --> V["业务界面<br/>只用语义令牌"]
```

## 被否候选

- Element Plus / Ant Design Vue / Arco / TDesign 等传统组件库：开箱即用，但各有另一套令牌体系；要贴近深色工具型的观感需要大量覆盖样式，代码量和样式冲突都会上升。Ant Design Vue 近十二个月没有发版。
- Vuetify：Material Design 的视觉语言与目标观感差异大，运行时样式方案更重。
- Naive UI：深色支持好，但最近一次发版在 2026-08，维护信号不足。
- PrimeVue：许可未能确认，先排除；确认后可重启评估。
- 完全手写样式：代码量最大，键盘交互与无障碍要自己补，违背"最小代码量"。

## 后果

- 聊天类组件（`ChatMessage` / `ChatReasoning` / `ChatTool` / `ChatShimmer` / `ChatPrompt`）正好对应本产品的"过程可见"。但它们的官方用法绑定 Vercel AI SDK（`ai`、`@ai-sdk/vue`、`@comark/vue`），而本项目的数据通道是自己的服务端直调模型的 OpenAI 兼容接口（ADR-0003）。技术设计时要验证这些组件能否脱离该 SDK 单独作展示用；若不能，就只用令牌与基础组件，聊天过程卡片自写。
- "标准化设计"的落点是两份东西：令牌清单与组件用法，写进 `AGENTS.md` 的设计规范一节和界面设计产物。
- 字体只用系统字体栈，不加载外部字体、图标脚本或 CDN 资源。
- 重开条件：Nuxt UI v4 在所选框架形态下接入受阻，或样式难以还原关键布局——切到 shadcn-vue；两者都不合适时，只保留底座，组件自写。
