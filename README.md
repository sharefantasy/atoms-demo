# Atoms Demo

用一句话描述你想要的应用，平台里的智能体把它做出来：左边是它的工作过程（规格 → 计划 → 写代码 → 构建检查 → 行为验证 → 版本 → 收尾汇报），右边是生成物的实时预览。可以继续追加修改、随时回看版本，无需注册。

> 在线体验：（链接随交付提供，不写进公开仓库；未配置模型 Key 时为演示模式） · 评审从 [`docs/README.md`](docs/README.md) 开始读

## 产品理解

- **提供的是服务，不是工具。** 生成一个应用只是交付物；"一句话交办、办完有交代、之后还能持续改"才是服务本身。生成速度各家都在卷（主要竞品 Atoms，以及 v0、Lovable、Bolt 一类面向开发者的 IDE），我们把价值放在交付之后的整段关系上。
- **可信是基本功，不当卖点喊。** 模型把一句话变成应用只要几十秒，比用户判断"它对不对、坏了怎么办、改一句会不会改坏别处"快得多——信任是这个赛道的及格线，人人都要有，喊出来不加分。我们把它做成当场可核对的机制：完成标准先于代码写出、八步流程由平台代码固定、行为验证现场执行、不通过的如实进草稿；这些出现在工作区里，不写进口号。
- **用户缺的不是更聪明的模型，是从想法到"能用、能改"的完整一条路。** 所以追加一句话修改、版本回溯、失败不覆盖上一版，在这里是一等能力，不是生成之后的附属品。
- **克制是产品判断。** 与"一句话 → 应用 → 修改"闭环无关的——发布分享、点选编辑、模板画廊、生成物的云端后端——都不做，省下的复杂度花在验证与恢复上。
- **增长路径**：免注册即用 → 第一句话出应用 → 示例降低冷启动 → 追加修改留住人 → 版本与草稿建立信任 → 一键部署把成果带走。

## 三种模式

| 模式 | 一句话 |
|---|---|
| **Build** | 一句话直接走到 Version 1 |
| **Plan** | 先给计划，你批准了才构建 |
| **Race** | 两路并行生成同一份规格，并排比较，你来选 |

没有配置模型 Key 时是**演示模式**：内置的示例数据走同一条流程，检查与验证照常执行，界面如实标注。

**写规格之前先商量（团队研讨）。** 每次生成的第 2 步里，主助手 Alice 先写一份简报、决定请哪几位角色——产品 Bob、设计 Carol、工程 Dave、验证 Eve——被请到的各提一条意见，主助手再逐条处置（采纳、部分采纳、写进"不做什么"、未采纳）并写出规格。一次发言一张卡片，带头像与分工；某一位的调用失败不影响规格。每位角色的提示词是 `server/agent/prompts/` 里的一个文件，可以打开看。设计见[产品需求](docs/design/team-deliberation-prd.md)与[架构设计](docs/design/team-deliberation-architecture.md)（ADR-0022、0023）。

## 本地运行

需要 Node.js 22 或更新。

```bash
npm install
npm run dev            # http://localhost:3000
```

生产运行：`npm run build && npm start`。

接真实模型：把 [`.env.example`](.env.example) 复制为 `.env.local` 后填写（`.env.local` 不入库）。服务端启动时读入工作目录下的这个文件，已经在环境里设置的变量优先；服务器上不需要它，由进程管理器注入。环境变量分四组，只有 `MODEL_API_KEY` 是必须提供的：

| 变量 | 用途 |
|---|---|
| `MODEL_NAME` `MODEL_BASE_URL` `MODEL_API_KEY` `MODEL_THINKING` `MODEL_REASONING_EFFORT` `MODEL_MAX_OUTPUT_TOKENS` `MODEL_JSON_MODE` | 模型（OpenAI 兼容接口）；思考档位默认 `low`，输出上限是思考与正文之和，要 JSON 的调用默认用接口的 JSON 模式 |
| `MODEL_BACKUP_NAME` `MODEL_BACKUP_BASE_URL` `MODEL_BACKUP_API_KEY` | 备用通道，可选 |
| `LIMIT_*` | 并发、频率、次数、时长、大小等各类上限 |
| `ATOMS_DATA_DIR` `PRESETS_ENABLED` `DEMO_CARD_DELAY_MIN_MS` `DEMO_CARD_DELAY_MAX_MS` `PORT` `ATOMS_ENV_FILE` | 数据目录、预置示例、演示模式的节奏、端口、本机环境变量文件的位置 |
| `TEAM_DELIBERATION` | 第 2 步的团队研讨，默认开；设为 `false` 回到没有研讨的流程 |

默认值见 `.env.example`，每一项的含义见[架构设计](docs/design/architecture.md) §10。

## 部署

部署物是 Docker 镜像（多阶段构建，数据与密钥在容器之外，[部署方案](docs/design/deployment.md)、ADR-0024）。开发机上**一条命令**完成上线、升级与回滚，可反复执行（ADR-0025）；目标机器的细节不入仓库，由下面的环境变量指定，通常写在开发机本地不入库的 `.deploy.env` 里。

| 命令 | 做什么 |
|---|---|
| `npm run deploy` | 构建镜像 → 整包传输 → 合并服务器的环境变量文件 → `docker compose up -d` → 健康检查；重复执行即升级，每次产生新标签并保留最近几个旧标签 |
| `npm run deploy -- rollback` | 换回服务器上保留的上一个镜像标签并重启 |
| `npm run deploy -- status` | 查看当前版本、容器状态与模型状态 |

部署脚本的环境变量（全部可省，只有 `DEPLOY_SSH` 必填；机器相关的值只写在部署机本地）：

| 变量 | 含义 | 缺省 |
|---|---|---|
| `DEPLOY_SSH` | 目标服务器的 SSH 地址（`user@host`），三个子命令都要 | 必填 |
| `DEPLOY_DIR` | 服务器上的部署目录（家目录相对路径或绝对路径） | `~/atoms-demo` |
| `DEPLOY_SSH_ARGS` | 附加的 ssh 参数（端口、私钥等） | 空 |
| `ATOMS_HOST` | 对外访问的地址；给出时自动叠加入口网关（Traefik）的 Host 路由 | 无（只映射宿主机回环） |
| `TRAEFIK_NETWORK` | 入口网关所在的 docker 网络；与 `ATOMS_HOST` 同时给出才启用叠加 | 无 |
| `ATOMS_IMAGE_TAG` | 本次发布的镜像标签 | 按发布时间生成 |
| `DEPLOY_KEEP_IMAGES` | 服务器上保留的最近镜像数（供回滚，其余清理） | `3` |
| `DEPLOY_ENV_FILE` | 开发机上部署配置文件的位置（不入库） | `.deploy.env` |

服务器上的环境变量文件（应用配置与模型 Key）由脚本维护：首次部署用仓库的 `.env.example` 加开发机 `.env.local` 的值种子进去，之后服务器上已有的值优先——换 Key 直接改服务器部署目录的 `.env`，不会被后续部署抹掉。应用运行时的环境变量见上面的[本地运行](#本地运行)表。

## 检查

```bash
npm run typecheck     # 类型检查
npm test              # 单元测试
npm run test:e2e      # 端到端测试（需要本机的 Chrome）
npm run check:docs    # 文档的机械检查：链接、固定三节、保密与术语
```

## 文档

- [`docs/README.md`](docs/README.md)：三分钟走一遍；每份设计文档回答评审人的什么问题。
- [`docs/deliverables.md`](docs/deliverables.md)：一共交付哪些东西，每样怎样算完成、现在什么状态。
- [`adr/`](adr/README.md)：每条决策的背景、选择与被否的候选。

## 技术栈

Nuxt 4（Vue 3 + TypeScript，单个 Node.js 进程）· Nuxt UI v4 · Tailwind CSS v4 · vitest · Playwright。选型理由见[决策记录](adr/README.md)。
