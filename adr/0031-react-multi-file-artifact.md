---
schema_version: adr/v1
adr_id: ADR-0031
title: "生成物升级为 React 多文件工程：服务端纯变换装配，单文件产物并存"
status: accepted
created_at: "2026-12-18"
decided_at: "2026-12-18"
deciders: [范啟能（2026-12-18 拍板 P1+P0 全做，返修窗口内完成）, AI 编码代理（提出并实现）]
gate_receipt: null
supersedes: []
superseded_by: null
scope: [architecture, agent, export]
evidence_refs:
  - path: docs/design/react-artifact-design.md
    note: "方案、批次 R1–R6 与预登记判据 RA-1..RA-6"
  - path: server/agent/react-assemble.ts
    note: "装配器：sucrase 变换 + 模块注册表 + vendored React"
  - path: server/agent/prompts/rules/artifact.md
    note: "产物规则改为 React 工程规范"
  - path: server/platform/export-zip.ts
    note: "工程导出 zip（store-only，手写）"
body_digest_at_accepted: null
---

# ADR-0031: 生成物升级为 React 多文件工程：服务端纯变换装配，单文件产物并存

## 背景

公司返修意见第二条：交付格式不达标——评审实际下载的是单个自包含 HTML、内嵌原生 JavaScript，期望是 React 多文件工程，这是本轮不通过的主要原因。竞品（Atoms、v0、Lovable）交付的都是 React/Next 代码库。现有产物模型（ADR-0005 的单 HTML 字符串）使导出只能忠实反映单文件，属于架构层差距。

## 决策

1. **产物分两种，存储层零迁移**：artifact 在存储层仍是字符串；react 产物存 `JSON.stringify({kind:'react', files, entry})`，读取时能解析且 kind 匹配即按 react 处理，否则按旧 HTML 处理。历史项目、恢复、导出旧路径全部不动。
2. **预览 = 服务端装配，只变换不执行**：`react-assemble` 用 sucrase 把每个 js/jsx 变换为模块注册表里的工厂函数（经典 JSX + ESM→require 变换），内联 vendored React 18.3.1 UMD（提交进仓库，不打 CDN），CSS 注入 style。装配出的单个自包含 HTML 仍走既有 `injectRuntime`（沙箱 + ADR-0030 垫片 + atoms 桥）。字符串变换不是执行，不变量 3（生成物不在服务端执行）不破。
3. **模型输出 JSON 文件树**：首次生成返回 `{"files":[{path,content}]}`，路径白名单 `index.html` 与 `src/**`（jsx/js/css），入口 `src/main.jsx`；解析处运行时校验。补丁条目带 `path`，可建新文件。
4. **构建层检查八项语义不变、落法适配**：可编译 = 逐文件 sucrase 变换通过；大小 = 全部文件合计；外部资源 / 存储 / data-test 正则作用于拼接文本；补丁 = 逐文件命中一次。
5. **导出 = 可运行工程 zip**：store-only 手写 zip（不引依赖），内含工程文件 + package.json（react 18.3.1、vite 脚手架）+ vite.config.js + vite 形态 index.html + localStorage 种子引导；单文件产物的导出路径不变。
6. **演示数据双形态并存**：todo 场景转 React（含 race 变体）作样板，pomodoro / habit 保持单文件——两种产物都有可查的走通路径，文档如实写。

## 备选与否决

- **allow-same-origin + 真 fetch ESM**：破坏沙箱隔离（生成物可触同源存储与接口），直接否决。
- **浏览器端 babel-standalone**：约 3MB 且在客户端解析不受控代码，装配放服务端更可控也更小。
- **全部场景一次性转 React**：返修窗口内风险大于收益；保留两条单文件场景恰好证明并存兼容。
- **只改导出伪装成工程**：与"如实"冲突，不伪装。

## 影响

- 新增依赖 sucrase（纯 JS 变换库）；vendored React 文件入库（MIT，随附许可说明）。
- 提示词、brain schema、构建层检查、补丁、演示场景、导出、e2e 相应扩展（批次 R1–R6，预登记 RA-1..RA-6）。
- 行为层验证、固定流程八步、版本与草稿机制不动。

## 补记（2026-12-18 深夜：产物形态收敛为只有 React 工程）

所有者在导出确认框（文案同时提到单文件 HTML 与 React zip）上明确：**不要单文件应用了，只保留 React 工程**。据此修订决策第 1、6 条与备选里的并存口径：

- **不再生成单文件产物。** 模型输出只有一种被接受的形态：React 文件清单 JSON。回复是整份 HTML（或任何不是清单的 JSON/文本）一律按格式不合法处理——具体原因附回去重试一次，仍不合法如实进草稿；旧实现里"不是 JSON 就按单文件 HTML 收下"的兜底（`extractHtml`）删除。
- **旧产物只读兼容。** 决策第 1 条的读取兼容保留：历史项目与旧版本照常预览、照常按原路径导出为自包含 HTML——只是不再有新的单文件产物产生。这是"只保留 React 工程"与"历史项目零迁移"（完成度）的交集。
- **演示场景全部 React。** 第 6 条"pomodoro / habit 保持单文件"作废：两个场景移植为 React 文件清单（行为、data-test、存储键与验证计划不变，存储从旧的 atoms 异步桥换成 localStorage 垫片口径）。备选里"全部场景一次性转 React 风险大于收益"的判断随评审结论（单文件形态是退货主因）与所有者指示作废——演示模式是无 Key 时的体验路径，不能还在交付被退货的形态。
- **导出文案按版本形态区分。** 确认框不再同时描述两种形态：React 版本只说 zip；旧版本（导出仍是 HTML）按旧文案说 HTML。版本上带 `form` 标记（react / html），新版本由产物内容盖戳，旧版本视为 html。

## 补记（2026-12-18 夜：注册表解析的栈式回退）

上线实例 2048 案例实测：`src/components/Board.jsx` 引 `../logic.js`、`src/logic.js` 存在，装配后仍报"找不到模块"——注册表解析器把路径中段的 `..` 直接丢弃而不是回退目录，标准 vite 风格的跨层引入全部踩中。修法是栈式解析（`..` 弹掉上一段目录，与浏览器 URL 语义一致），以"两层工程、`../` 引入"的红测试锁住（`react-assemble` 单测）。这一例也推动了 ADR-0032：判罚环境与标准环境的保真差异，会以"模型代码的错"的文案喂回模型。
