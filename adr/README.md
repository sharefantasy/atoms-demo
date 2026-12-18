# 架构与产品决策记录（ADR）

本目录是项目的决策账本：一边做一边记，记录**为什么**是这个样子，而不只是**是什么**。读者是评审人——想知道某个选择为什么这样定，从这里查。

## 规则

- **一条决策一个文件**，编号递增，文件名 `NNNN-短标题.md`，头部用 [TEMPLATE.md](TEMPLATE.md) 的 `adr/v1` 格式。
- **`scope`** 取 `product`（产品）、`architecture`（架构）、`design`（设计规范）、`process`（流程）之一或多个。
- **状态流**：

```mermaid
stateDiagram-v2
    [*] --> proposed
    proposed --> accepted: 闸门确认
    accepted --> superseded: 被新决策取代
```

  被否决的候选写进该 ADR 的"被否候选"一节，不单独建文件。
- **只追加，不重写**：决策变了就新开一条，用 `supersedes` / `superseded_by` 互相指向；被取代的旧文件只改状态和指向，正文保留。
- **人工闸门通过后**，把闸门凭据回填到 `gate_receipt`。
- **分清事实与判断**：事实带来源与日期；评分、取舍写明是判断。
- **给评审人看**：不写内部工具名和本地资料路径；解释结构的决策配一张图。

## 索引

| 编号 | 标题 | 范围 | 状态 |
|---|---|---|---|
| [ADR-0001](0001-product-form-agent-built-apps.md) | 产品形态是智能体驱动生成应用的平台型工具 | product | accepted |
| [ADR-0002](0002-highlights-race-and-plan.md) | 亮点做两个：赛马模式与 Plan 审批；增量迭代属于主流程 | product | accepted |
| [ADR-0003](0003-model-glm-5.3.md) | 模型用 GLM-5.3，经 OpenAI 兼容接口调用，参数全部走环境变量 | architecture | accepted |
| [ADR-0004](0004-stack-typescript-vue.md) | 全系统用 TypeScript + Vue 开发，以最少代码为硬性取舍标准 | architecture | accepted |
| [ADR-0005](0005-hosting-single-cloud-server.md) | 托管先按云服务器单机部署来做，fly.io 作为备选 | architecture | accepted |
| [ADR-0006](0006-process-sdlc-loop-and-repo-boundary.md) | 设计走 SDLC 开发闭环；本地流程状态与本地资料不入库；决策账本放在仓库 adr/ | process | accepted |
| [ADR-0007](0007-ui-design-system.md) | 界面规范用 Tailwind CSS v4 + 语义令牌 + Reka UI；组件层默认 Nuxt UI v4 | design, architecture | accepted |
| [ADR-0008](0008-v-model-sdd-two-delivery-processes.md) | 两个交付过程都按 V 型、以终为始推进；平台内的智能体按 SDD 交付 | product, process | accepted |
| [ADR-0009](0009-traceability-for-reviewers.md) | 留痕面向评审：公开产物固定写优势、与竞品的差异、复查方式 | product, process | superseded（被 ADR-0026 取代，如实三条等主张仍有效） |
| [ADR-0010](0010-ui-languages-zh-en.md) | 界面提供中文、英文两套文案，默认中文 | product, design | accepted |
| [ADR-0011](0011-draft-area-for-intermediate-states.md) | 未完成的中间态进草稿区，不进版本库；草稿可看、可继续、可丢弃，不能手动转正 | product | accepted |
| [ADR-0012](0012-reviewer-docs-as-deliverables.md) | 写给评审人的文档是平台工程的交付物之一；每样交付物成对写出完成定义与检查方式 | product, process | accepted |
| [ADR-0013](0013-limits-throttling-and-demo-data.md) | 模型调用先过上限、出错先排队重试；Key 失效时用内置的演示数据走同一条固定流程 | product, architecture | accepted |
| [ADR-0014](0014-follow-up-message-change-or-question.md) | 跟进消息先判定是修改还是提问：是提问就作答，不构建、不产生版本 | product | accepted |
| [ADR-0015](0015-continue-from-draft-resumes-where-it-stopped.md) | "从草稿继续"是一次新的运行：从停下的那一步接着走，并带上未通过项 | product | accepted |
| [ADR-0016](0016-ui-rules-as-checkable-values.md) | 界面规则定成可核对的数值：只做深色、固定骨架、四档圆角与三档字号、五档状态色、三档动效、两个地址 | design | accepted |
| [ADR-0017](0017-single-file-artifact-browser-verification-file-store.md) | 生成物是一个自包含的 HTML 文件、修改用精确补丁、行为层验证在浏览器沙箱里执行；状态每个项目落成一个文件 | architecture | accepted |
| [ADR-0018](0018-independent-verification-checks.md) | 行为层验证逐条独立执行：每条验证项开始前清掉验证数据并重新加载页面 | architecture | accepted |
| [ADR-0019](0019-preview-sandbox-allows-forms.md) | 预览沙箱放行表单提交：sandbox allow-scripts allow-forms | architecture | accepted |
| [ADR-0020](0020-verification-selectors-contract.md) | 验证项的定位名由规格定、代码必须实现，构建层检查核对；验证驱动先等页面安定再执行 | architecture | accepted |
| [ADR-0021](0021-auto-repair-once-after-build-check.md) | 构建层检查不通过时自动修复一次：只接受补丁，仍不通过才进草稿 | architecture, product | accepted |
| [ADR-0022](0022-visible-team-deliberation.md) | 多角色研讨作为后置的亮点：一个只对话的主助手，四个按需调用的角色，每位一次独立调用、各有一份提示词文件 | product | accepted（2026-12-17 所有者确认方向） |
| [ADR-0023](0023-two-layer-agent-and-prompt-files.md) | 双层智能体：主助手写简报、定名单并汇总，角色各调用一次且失败不致命；每次调用对应一个提示词文件 | architecture | accepted（2026-12-17 所有者确认方案） |
| [ADR-0024](0024-deploy-as-docker-image.md) | 部署物是一个 Docker 镜像：开发机构建、整包送到服务器、compose 拉起；数据与密钥都在容器之外 | architecture | accepted（2026-12-17，试部署已走通） |
| [ADR-0025](0025-one-command-deploy.md) | 一键部署与可持续部署：开发机上一条命令完成发布，配置全部来自环境变量，机器细节不入仓库 | architecture, process | accepted（2026-12-17） |
| [ADR-0026](0026-product-positioning-and-competitive-framing.md) | 产品定位重述：自研启动的产品，Atoms 是主要竞品；固定三节改为优势、与竞品的差异、复查方式 | product, process | accepted（2026-12-17） |
| [ADR-0027](0027-project-card-management.md) | 项目卡片管理：首页卡片可归档、可删除（确认 + 预置与运行中拒绝）、最近的项目可收起 | product, architecture | accepted（2026-12-17） |
| [ADR-0028](0028-orthogonal-round-options.md) | 每轮正交选项：先计划与赛马改成每轮可组合的增强选项（含计划赛马），替代项目级三选一 | product, architecture | accepted（2026-12-17，免评审实施；设计见 round-options-design） |
| [ADR-0029](0029-judged-recovery-and-auto-continue.md) | 不通过时先判断再恢复：验证项可以修订、完成标准不可以；运行内自动继续最多两轮；修订 ADR-0015 与 0021 的两处被否候选 | architecture, product | accepted（2026-12-17，所有者确认整体计划；设计见 draft-recovery-design） |
| [ADR-0030](0030-localstorage-as-artifact-api.md) | 生成物的持久化 API 就是 localStorage：平台在沙箱里垫实现（快照注入 + 写透存储桥），不再教私有桥 API；修订 ADR-0017 时代的拦截判断 | architecture, agent | accepted（2026-12-18，所有者确认修改诉求；设计见 localstorage-shim-design） |
| [ADR-0031](0031-react-multi-file-artifact.md) | 生成物升级为 React 多文件工程：服务端纯变换装配（sucrase + vendored React）、单文件产物并存、导出为可运行 vite 工程 zip——回应返修主因（交付格式） | architecture, agent, export | accepted（2026-12-18，所有者拍板 P0 全做；设计见 react-artifact-design） |
