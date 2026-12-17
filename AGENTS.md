# Atoms Demo

一个 agent 开发平台：用户用一句话描述想要的东西，平台里的智能体把它做成**可运行的应用**，并在页面里直接预览、试用、继续修改、随时回溯。每次交付固定为一个版本。

本文件是给人和 AI 代理看的项目说明书。§1–§3 是产品与架构；§4–§5 是写代码前要读的规范；§6–§7 是流程与留痕的要求；§9 是红线。给评审的入口是 `docs/README.md`。

## 1. 项目是什么

- **交付背景**：一次全栈工程笔试，要求借助 AI 工具在约 8 小时内做出可运行、可体验、可扩展的产品原型。
- **交付形态**：一个在线链接加一个公开仓库；无需注册，打开即用。写给评审人的文档在仓库的 `docs/` 下，与链接、仓库同为交付物（ADR-0012）。
- **竞争格局**：对话式应用生成赛道。主要竞品 Atoms（atoms.dev），同赛道还有面向开发者的代码生成 IDE（v0、Lovable、Bolt 一类）；实现独立，运行时不依赖竞品的服务（ADR-0026）。
- **产品理解**：定位在服务层——不是做应用，是提供服务：一句话交办、全程有交代；可信是基本要求，做成当场可核对的机制而不当卖点喊。完整论述见仓库 README 的「产品理解」一节。
- **读者**：验收的评审人。所有公开文档都为这个读者写。

## 2. 产品功能

**两层用户，两层价值观。** 共用的四条是硬约束，不让步：

- **以终为始**：验收依据先于实现写出，之后的验证都以它为准。
- **完成度**：验证通过才算完成；不出现半成品。
- **流程**：走固定的流程，闸门硬停；可以裁剪，但裁剪必须写明理由。
- **如实**：说的与实际一致，不掩饰没做的和没验证的。

各层特有的：平台工程——**最少代码**、**为读者留痕**；平台交付——**先规格后构建**、**人说了算**、**只改要改的**。

"再加一个功能"与"已有的一条路走通"冲突时，砍功能，不砍完成度。

```mermaid
flowchart LR
    subgraph L1["第一层 · 平台工程（我们交付平台）"]
        PD["项目开发者<br/>人 + AI 编码代理"] --> PL["平台"]
    end
    subgraph L2["第二层 · 平台交付（智能体交付应用）"]
        U["平台使用者<br/>一句话需求"] --> AG["平台里的智能体"] --> APP["生成出来的应用"]
    end
    PL -. 提供运行环境 .-> AG
```

**开发模型**：V 型，以终为始。每个阶段成对写出"定义"与"对应的验证"，验证先于实现存在；两侧向实现推进，实现后沿右侧逐级验证，任何一级不过不交付。

**智能体的固定流程**（每次生成都相同；顺序、闸门、超时、落库由平台代码控制，模型只负责每一步的内容）：

```mermaid
flowchart LR
    S["规格<br/>含完成标准"] --> P["计划"] --> B["构建<br/>首次代码 · 之后补丁"]
    B --> C{"构建层检查"} -- 不通过 --> F["存为草稿，不进版本库<br/>如实说明 · 可从草稿继续"]
    C -- 通过 --> V{"行为层验证"} -- 不通过 --> F
    V -- 通过 --> A["验收<br/>对照完成标准"] --> R["版本 N<br/>收尾汇报"]
```

构建层检查不通过时，同一次运行里先自动修复一次（出卡片、只接受补丁），仍不通过才进草稿（ADR-0021）；行为层验证不通过不自动修复。

**功能流程**：

| 编号 | 流程 | 一句话 |
|---|---|---|
| F0 | 首次进入 | 首页是大输入框 + 示例 + 模式切换（Build / Plan / Race）+ 模型状态 + 最近项目；第一句话即创建项目 |
| F1 | 核心主流程 | 一句话 → 规格卡片（目标、要点、完成标准）→ 工程师逐步执行（初始化、写代码、构建检查、行为验证）→ Version 1 → 预览 → 收尾汇报逐条对照完成标准 |
| F2 | 增量式开发 | 跟进消息只描述差异；补丁精确替换；忙时排队、可停止；中间态进草稿区；每版可预览、可恢复 |
| F3 | Plan 审批 | 规格 → 一个单选问题 → 带理由的计划 → Approve 才构建，Decline 不构建 |
| F4 | 赛马模式 | 同一份规格与完成标准，两路并行 → 候选并排（过程 + 预览）→ 验收结果更好的一路标 "The Best" → 人来选 → 确认；未选中的进草稿区 |
| F5 | 异常与边界 | 模型调用先过上限（并发、频率、次数、时长）；限流重试（1s/2s/4s，最多 3 次）→ 备用通道 → 演示模式（内置演示数据走同一条流程，如实标注）；超时、停止、状态落库 |

```mermaid
flowchart LR
    H["首页<br/>输入一句话"] --> M{"选择模式"}
    M -- Build --> B["固定流程"]
    M -- Plan --> P["规格 → 提问 → 计划 → 批准"] --> B
    M -- Race --> R1["固定流程 · 第一路"] & R2["固定流程 · 第二路"]
    R1 --> C["候选并排<br/>人选一个 → 确认"]
    R2 --> C
    C --> W["工作区<br/>左侧过程 · 右侧预览"]
    B --> W
    W -. 追加一句修改 .-> B
```

**优先级**：P0 = 在线可访问与干净仓库、首页、固定流程八步、持久化、异常防线、预置成果、增量式开发（含草稿区）、交付物清单里的必做文档；P1 = Plan 审批、赛马模式；P2 = 版本恢复、设备切换、导出、问题报告与一键修复。赛马两路怎样区分，留到基础功能完成之后设计。

**不做**：注册登录、自定义域名发布、点选编辑、代码编辑器、全角色智能体团队、连接器、生成物的云端后端、模板画廊、主题系统、移动应用生成、深度研究。

## 3. 架构设计

形态是**单个服务进程**：同一个 Node.js 进程提供页面、接口、智能体与生成物预览；数据落在服务器本地的持久目录（ADR-0005）。

```mermaid
flowchart TB
    subgraph BR["浏览器"]
        UI["界面层<br/>Vue 3 + TypeScript"]
        PV["生成物预览<br/>沙箱 iframe"]
    end
    subgraph SV["服务端：单个进程（Node.js）"]
        API["接口层<br/>TypeScript"]
        AG["智能体层<br/>固定流水线"]
        ST["存储层<br/>项目 · 对话 · 版本 · 草稿 · 生成物数据"]
    end
    GLM["模型接口<br/>GLM-5.3 · OpenAI 兼容"]
    UI -->|HTTP / 流式事件| API
    API --> AG
    API --> ST
    AG --> ST
    AG --> GLM
    PV -->|读取生成物 · 存取数据| API
```

**关键不变量**（任何实现都不能违反）：

1. 模型 Key 只存在于服务端环境变量；浏览器永远拿不到。
2. 检查不通过的生成结果不进版本库，只进草稿区；失败不覆盖上一版；草稿不能手动转正。
3. 生成出来的代码只在浏览器的隔离预览环境（沙箱 iframe）里运行，从不在服务端执行。
4. 每次模型调用都有超时，并发、频率、次数都有上限；等待对用户可见、可停止，超限有说明。
5. 修改是增量补丁并精确替换，不是整份重写。
6. 模型不可用或 Key 失效时走演示模式：用内置的演示数据走同一条固定流程，检查与验证照常执行，界面如实标注，不伪装成真实生成。
7. 一切状态落库：刷新能恢复，失败能重试。
8. 构建之前先有规格和完成标准；检查、验证、验收都以它为准，不事后降低标准。

**模型**：GLM-5.3，经 OpenAI 兼容接口调用；模型名、接口地址、Key、思考档位全部来自环境变量（ADR-0003），各类上限的阈值也全部来自环境变量（ADR-0013）。思考不可关闭，延迟预算按"每次调用都带思考"来定。

## 4. 设计规范

逐屏的规格、导航状态机与"怎样算做对"的检查点在 `docs/design/ui-design.md`；这里只列跨屏成立、写成了能抽查的数值的规则（ADR-0016）。

- **底座**：Tailwind CSS v4 + 语义令牌（CSS 变量）+ Reka UI 无头交互原语；组件层用 Nuxt UI v4（ADR-0007）。
- **只用语义令牌**：背景 `--ui-bg` / `-muted` / `-elevated`，文字 `--ui-text` / `-muted` / `-dimmed` / `-highlighted`，边框 `--ui-border` / `-muted`，强调色 `--ui-primary`，状态色 `--ui-success` / `--ui-info` / `--ui-warning` / `--ui-error`，圆角 `--ui-radius`。业务代码里不直接写调色板色值（如 `zinc-900`）。
- **主题**：只交付深色，不做浅色与主题切换；中性色 zinc、主色 indigo，是组件库的运行时配置（库的默认是 slate 与 green）。深色由 `.dark` 类打开；字体只用系统字体栈；图标是随构建打包的 16px 线性图标；不加载外部字体、图标脚本或 CDN 资源。
- **尺寸**：间距与圆角取 4 的倍数，圆角只用 4、8、12、16px；布局宽度、字号用 Tailwind 的刻度，不自造数值。骨架固定：顶栏高 64px，预览工具栏高 48px，工作区左栏宽 384px；断点 1024px。每屏字号不超过三档。
- **状态色**：进行中用 info，完成与通过用 success，失败与不通过用 error，等待、草稿、演示用 warning，版本、选中与主按钮用 primary。颜色不是唯一的信号：每个状态同时有文字或图标。
- **工作区布局**：左侧是智能体的工作过程（固定宽度、可滚动），右侧是预览（占满剩余空间）；窄屏（小于 1024px）上下堆叠，预览优先，运行状态挪到过程区顶部，停止留在吸底的输入卡片里。
- **导航**：页面只有两个地址——首页，和一个项目一个地址。Plan 审批态与赛马态是工作区的运行状态，不是页面；屏内状态与覆盖层不进浏览器历史，刷新回到同一个状态。
- **过程展示**：智能体活动卡片 = 标题 + 状态（进行中 / 完成 / 失败）+ 可折叠的细节；收尾汇报固定三段：改了什么 / 已验证 / 未验证与建议下一步。
- **文案**：界面有中文、英文两套，默认中文，可切换；每条文案两份都写，不引入国际化库；状态文案短而具体（"正在生成代码（第 4/8 步）"）；错误文案必须带下一步。版本号写作 "Version N"；赛马的徽标与按钮，中文写"更好的一路"与"就选这一路"，不直译英文口号。
- **动效**：只用于状态变化：新卡片淡入并上移 160ms，状态图标的交叉淡入与浮层的淡入 150ms，预览内容的交叉淡入 200ms；一条减速曲线，不回弹。不做平滑滚动，骨架不闪烁；尊重系统的"减少动效"设置。
- **无障碍**：交互控件用 Reka UI 原语或原生元素；键盘可达；对比度正文不低于 4.5 : 1、大字与控件边界不低于 3 : 1（实测表见界面设计文档 §2.3）；窄屏上可点控件不小于 44px。

## 5. 代码规范

- 全系统 TypeScript + Vue（ADR-0004）。Vue 组件统一 `<script setup lang="ts">` 加组合式 API。
- **最短的可读实现**：行为相同时，选代码更少、依赖更少、概念更少的写法；不为省行数牺牲类型、命名和错误处理。
- 目录：`app/` 界面（页面、组件、组合式函数、中英文案）；`server/api/` 接口层；`server/platform/` 存储与调度；`server/agent/` 智能体层（流水线、模型通道、补丁与检查、演示数据）；`server/preview/` 注入生成物的运行时；`shared/types/` 前后端共享的类型；`tests/unit/` 与 `tests/e2e/` 测试。依赖只有一个方向：界面 → 接口 → 智能体层 → 存储层（`docs/design/architecture.md` §1）。
- 命名：文件 kebab-case；组件 PascalCase；类型与接口 PascalCase；环境变量 SCREAMING_SNAKE_CASE。
- 类型：前后端共享的数据结构在 `shared/` 定义一次；不写 `any`，与外部接口的边界处用未知类型加运行时校验。
- 错误处理：服务端每个入口都兜住异常并返回结构化错误；堆栈、密钥、内部地址不返回给浏览器。
- 新增依赖前先问：三十行内能不能自己写。
- **关键模块的文件头写三行**：职责、对应的决策（ADR 编号）、与竞品的差异。流水线、落库、补丁、降级这四处必写；其余代码不写无意义的注释。
- 提交信息用 conventional commits（feat / fix / docs / chore / refactor / test）；一次提交只做一件事。

## 6. 流程规范

```mermaid
flowchart LR
    FD["功能设计"] --> G1{{"人工闸门"}}
    G1 --> UI["界面设计"] --> G2{{"人工评审"}}
    G2 --> TD["技术设计"] --> G3{{"人工闸门"}}
    G3 --> IM["实现"] --> G4{{"阶段关闭"}}
    G4 --> VF["验收"] --> G5{{"验收关闭"}}
    G5 --> DL["交付"]
    DL -. 反馈 .-> FD
```

- 设计与实现走 **SDLC 开发闭环**：功能设计 → 界面设计 → 技术设计 → 实现 → 验收，阶段与产物见 `docs/README.md`。流程状态（阶段表、成功判据、闸门凭据）保存在本机，不入库。
- **人工闸门是硬停点**：没有仓库所有者的明确同意，不进入下一阶段，不开始编码。
- **开发模型是 V 型、以终为始**：每个阶段成对产出定义与验证——功能设计 ↔ 成功判据，技术设计 ↔ 测试设计，实现 ↔ 本地检查，验收 ↔ 成功判据。右侧的验证先于实现存在。
- 决策记在 `adr/`，规则见 `adr/README.md`；规范要变，先改 ADR 再改代码。
- **保密红线**：`.gitignore` 是白名单式的——默认全部忽略，只有显式放行的内容入库。新增顶层目录必须有意识地放行；本地资料、笔试题相关材料、流程状态、密钥文件一律不入库。
- 提交与推送只在仓库所有者明确要求时进行。

## 7. 面向评审的留痕与如实

这个项目的目标是交付给评审人评判。留痕要引导评审人看到我们做的功能的优势，以及与竞品的差异；这一点贯穿产品设计、架构设计、技术栈选择、测试方案、部署方案（ADR-0026）。

- **留痕是为读者写的**，读者是评审人：写清做了什么、为什么、证据在哪。
- **每个公开设计文档固定三节**：优势、与竞品的差异、复查方式。评审导读 `docs/README.md` 按能力索引到文档、界面入口和验证方式。
- **如实三条**：不写没有证据的优势；没做的写"没做 + 原因 + 继续投入时的优先级"；事实与判断分开标注。
- **代码也是留痕**：见 §5 的文件头三行。
- **文档是交付物**：终局交付物列在 `docs/deliverables.md`，每样都有成对的"完成定义"与"检查方式"；文档随阶段产出，不在最后补（ADR-0012）。
- **术语**：公开文档用标准术语（SDLC 开发闭环、V 型、SDD、ADR），不写内部工具名和本地资料路径。
- **文档里要有图**：解释流程与架构的内容配 mermaid 图，图和文字说的是同一件事。

## 8. 常用命令

```bash
npm install            # 安装依赖
npm run dev            # 开发：http://localhost:3000（没有配置 Key 时是演示模式）
npm run typecheck      # 类型检查（vue-tsc）
npm test               # 单元测试（vitest）
npm run test:e2e       # 端到端测试（Playwright + 系统 Chrome；自带三个服务：演示 / 上限 / 假的模型通道）
npm run build          # 生产构建 → .output/
npm start              # 生产启动：node .output/server/index.mjs
```

接真实模型：把 `.env.example` 复制为 `.env.local`，填上 Key 后重启；`.env.local` 不入库。部署、备份与回滚见 `docs/design/deployment.md`。

## 9. 不要做的事

- 不要把 Key、令牌、密码写进代码、文档、日志或对话。
- 不要把本地资料、流程状态目录和 `.env*` 提交进仓库。
- 不要在公开文档里引用本地资料，或逐字引用笔试题。
- 不要在没有证据的情况下写优势。
- 不要让生成物在服务端执行。
- 不要在检查未通过时覆盖已有的可用版本。
- 不要提供把草稿手动转为版本的入口。
- 不要用整份重写冒充增量修改。
- 不要加入没有超时、不能取消的等待。
- 不要静默丢弃超限的请求：能排队的排队，不能开始的说明原因与下一步。
- 不要重试 Key 类错误（无效、额度用尽）：直接切备用通道或进演示模式。
- 不要让演示数据不带"演示"标记，也不要为演示模式跳过检查。
- 不要做注册登录。
- 不要把半成品功能暴露在界面上。

<!-- weaver:routing:v1 begin (owner-compiled; regenerate via `weaver routing install`) -->
## Weaver routing (owner-compiled)

Route work through the weaver facade and its owner skills — invoke the named
skill via the Skill tool before doing the work in-session:

| Trigger | Route | Invoke |
|---|---|---|
| Technical design / PTD / ADR / RFC / implementation plan | design authoring | Skill `weaver-design-loom` |
| Design→DAG planning, Program/Child forms, task truth | planning truth | Skill `project-flow` |
| Delivery story space: cross-batch stories, phases, pre-registered success criteria, story close | story truth | Skill `project-flow` (story face: `story_lifecycle.py` start/status/close, `story_phase.py` phases/next) |
| Workload estimation and task-split advice | assessment | Skill `ai-workload-assessment` |
| Execution truth, task ledgers, runtime assembly | execution truth | Skill `collaboration-fabric` |
| Local build/test/lint/coverage runs | local checks | Skill `local-execution-fabric` |
| Isolated workspaces, land/reconcile | VCS effects | Skill `vcs-worktree` |
| Packaging, mounts, publication | release projection | Skill `mount-control-plane` |
| Knowledge promotion, ADR ledger governance | knowledge governance | Skill `knowledge-governance-workflow` |
| Test planning / coverage / execution from designs | QA orchestration | Skill `qa-fabric` |
| Product iteration (BCEDD/PDE loop) | product loop | `weaver iterate ...` (methodology: skills/weaver/references/method-bcedd-pde.md) |
| Multi-Case bounded dev session | dev session | `weaver devflow ...` |

Hard rules: stop at every declared Human or machine Gate (fail closed);
methodology enums mean proposition-driven engineering (PDE) and belief-ledger
evidence adjudication (BCEDD) — see the method digest before guessing.
<!-- weaver:routing:v1 end -->
