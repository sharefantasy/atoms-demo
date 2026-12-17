# 部署方案

> 读者：评审人。这份文件回答一个问题：**怎样从一份仓库把它跑起来，数据放在哪，怎样备份与回滚。** 形态是单个服务进程打成的 Docker 镜像（ADR-0005、ADR-0024），没有数据库、没有容器编排；一台云服务器加一个反向代理就够。
> 状态：**已试部署（2026-12-17）。** §5 的上线步骤在一台受限的开发服务器上用当前版本走过一遍，外网访问与线上端到端冒烟通过；一键部署脚本（ADR-0025）在同一台服务器上验证了 deploy / rollback / status，模型 Key 经脚本注入（`model-status` 为 `ready`）。§6 的备份与数据回滚没有演练，是照着做的步骤。部署机的地址与配置不写入本仓库（ADR-0024），在线链接随交付提供。
> 标注约定同[产品设计](product-design.md)：**【决策】** 指向 `adr/`；**【判断】** 是我们的判断。

## 1. 一页纸

- **一个镜像、一个数据目录。** 部署物是多阶段构建出的镜像：构建阶段装依赖、跑 `npm run build`，运行阶段只带 `.output` 与 Node 运行时、以非 root 用户运行。所有状态（项目、对话、生成物、应用数据）都落在挂载出来的数据目录里，是一堆 JSON 文件。
- **Key 只在一个地方。** 部署目录里的 `.env`（权限 600，仓库之外），compose 启动时注入；仓库里只有 `.env.example`。
- **上线一条命令。** 开发机上 `npm run deploy`：构建、传输、合并服务器环境变量文件、拉起、健康检查一次完成；重复执行即升级，`-- rollback` 回滚（ADR-0025，命令与环境变量表见[仓库 README](../../README.md)的「部署」一节）。
- **构建在开发机做。** 部署服务器拉不到基础镜像，也不便修改守护进程配置；镜像经 SSH 整包送过去（ADR-0024）。
- **入口不缓冲。** 事件流是长连接：应用已带 `X-Accel-Buffering: no`，入口网关不缓冲响应，线上实测卡片逐张实时出现。
- **部署机信息不入库。** 仓库里的部署代码（Dockerfile 与 compose 文件）都是参数化的，不含部署机的地址、路径与配置；在线链接随交付提供，不写进公开仓库。

## 2. 部署架构与访问链路

**部署架构**——部署物怎么产生、送到哪里、什么在跑、状态放在哪：

```mermaid
flowchart TB
    subgraph DEV["开发机"]
        REPO["仓库<br/>不含密钥与部署机信息"] --> BUILD["docker build<br/>多阶段：装依赖 → npm run build"]
        BUILD --> IMG["镜像<br/>.output + Node 运行时"]
    end
    IMG -->|"docker save · gzip<br/>SSH · docker load"| DIR
    subgraph SRV["部署服务器（地址与配置不写入仓库）"]
        DIR["部署目录<br/>compose 文件 + .env（600）"]
        DIR -->|"docker compose up -d"| C["容器（非 root）<br/>单服务进程"]
        ENV[".env<br/>模型 Key 与上限"] -.->|"env_file 注入"| C
        C <--> D[("数据目录（挂载卷）<br/>项目 · 生成物 · 应用数据")]
        C --> HC["HEALTHCHECK<br/>探测 /api/examples"]
        C --> G["模型接口"]
    end
    D -->|"每日 tar 打包"| BAK[("备份目录")]
```

**访问链路**——一次评审访问经过什么；生成的应用只跑在浏览器里：

```mermaid
flowchart LR
    U["浏览器<br/>无痕窗口 / 手机流量"] -->|"80 / 443"| T["入口网关（已有）<br/>按 Host 路由 · 优先级最低"]
    T --> C["应用容器 :3000<br/>只映射到宿主机回环"]
    C -->|"页面 · 静态资源 · 生成物 HTML"| U
    C <-->|"SSE 事件流（长连接，不缓冲）"| U
    C <-->|"接口：项目 · 应用数据"| U
    U --> SB["生成物沙箱 iframe<br/>生成的应用只在浏览器里运行"]
    SB -.->|"存储桥：经父页面调接口"| C
```

## 3. 环境

| 项 | 要求 |
|---|---|
| 服务器 | 一台 Linux 云服务器（2 核、2 GB 即可；实测容器内存峰值不到 100 MB）；安装 Docker 与 compose 插件 |
| 出网 | 服务器要能访问模型接口；**不需要**能访问 Docker Hub 与 npm（构建都在开发机） |
| 入口 | 80/443 上的反向代理；已有 Traefik（docker provider）时用 `compose.traefik.yaml` 叠加，服务以 Host 路由挂进它的网络；没有 Traefik 时 compose 默认把 3000 映射到宿主机回环，再由任意反代转发 |
| 开发机 | Docker（构建镜像）、能 SSH 到服务器；部署由参数化脚本驱动（`npm run deploy`），机器细节只用环境变量指定、不入仓库（ADR-0025） |
| 模型 | Key 一个；没有 Key 时是演示模式，一样能走通全流程 |

## 4. 本地运行

```bash
npm install
npm run dev              # http://localhost:3000
```

没有配置 Key 时是演示模式，首页有说明。要接真实模型：把 `.env.example` 复制为 `.env.local`，填上 Key，重启。`.env.local` 不入库。

## 5. 上线步骤

**一键部署（ADR-0025）**：开发机在仓库根目录执行 `npm run deploy`，下面六步一次完成；配置来自环境变量（表见[仓库 README](../../README.md)「部署」），机器细节写在开发机本地不入库的 `.deploy.env`。重复执行即升级（新标签），`npm run deploy -- rollback` 换回上一个标签，`-- status` 查看状态。下表是脚本做的六步，也是不用脚本时手工执行的步骤。

服务器上的部署目录只需要四个东西：两个 compose 文件、一个 `.env`、一个 `data/` 目录，都在仓库之外（.env 不入库）。

| 步 | 做什么 | 检查 |
|---|---|---|
| 1 | 开发机构建镜像：`docker build -t atoms-demo:<标签> .`（多阶段，构建上下文由 `.dockerignore` 收窄到约 1 MB） | `docker image inspect atoms-demo:<标签>` 存在，`Config.User` 是 `node` |
| 2 | 送到服务器：`docker save \| gzip \| ssh <机> 'gunzip -c \| docker load'`（实测 266 MB、约 21 秒） | 服务器 `docker images` 看到镜像 |
| 3 | 服务器建部署目录：两个 compose 文件传上去；`.env` 从 `.env.example` 复制、填 `MODEL_API_KEY`，再加部署变量（`COMPOSE_FILE`、`ATOMS_IMAGE`、`ATOMS_HOST`、`TRAEFIK_NETWORK`）；`chmod 600` | `ls -l` 权限 600；`docker compose config` 能解析 |
| 4 | `docker compose up -d` | `docker compose ps` 为 healthy；`curl 127.0.0.1:3000/api/model-status` 返回 `ready`（配了 Key）或 `demo`（没配） |
| 5 | 入口路由（已有 Traefik 时）：`compose.traefik.yaml` 把服务接进网关的网络，路由 `Host(<访问地址>)`、优先级 1，不与已有路径路由冲突 | 浏览器打开 `http://<访问地址>`；新建一个项目，看卡片是否逐张实时出现 |
| 6 | 配每日备份（§6） | 第二天备份目录里有新文件 |

```yaml
# compose.yaml 的要点（完整文件在仓库根目录）
services:
  atoms-demo:
    image: ${ATOMS_IMAGE:-atoms-demo:latest}
    init: true
    restart: unless-stopped
    env_file: [.env]           # 没有 .env 时是演示模式
    environment:
      ATOMS_DATA_DIR: /data    # 数据必须落在挂载的卷里
      PORT: "3000"
      ATOMS_ENV_FILE: ""       # 容器里不读 .env.local，配置只来自上面引入的 .env
    ports: ["127.0.0.1:3000:3000"]
    volumes: ["./data:/data"]
    healthcheck:               # 探测 /api/examples
      ...
```

```yaml
# compose.traefik.yaml 的要点：入口是已有 Traefik（docker provider）时叠加
services:
  atoms-demo:
    networks: [gateway]        # gateway = Traefik 所在的 docker 网络（外部网络）
    labels:
      traefik.enable: "true"
      traefik.http.routers.atoms-demo.rule: Host(`${ATOMS_HOST}`)
      traefik.http.routers.atoms-demo.priority: "1"   # 压到最低：已有路径路由永远先匹配
      traefik.http.services.atoms-demo.loadbalancer.server.port: "3000"
```

**升级**：再执行一次 `npm run deploy`（构建新标签 → 送到服务器 → 合并环境变量文件 → 拉起；数据目录不动）。**回滚**见 §7。

**2026-12-17 试部署记录**（演示模式）：

- 试部署环境：一台 2 核 / 2 GB 量级的 Linux 云服务器（Docker 24 + compose 插件），入口 80/443 已由一个 Traefik 网关（docker provider）占用，部署用户无免密 sudo——部署目录放在其家目录下，全程不需要 root。
- 构建实验：在与该服务器同规格的容器限额下（1.3 GB 内存、2 核），`npm ci` 25 秒 + `npm run build` 13 秒成功——构建位置只受网络约束（服务器拉不到基础镜像），不受内存约束，于是定在开发机。
- 上线按上表 1–5 步执行；入口路由在容器启动后约 10 秒内生效。
- 外网冒烟：首页与静态资源 200；`/api/model-status`、`/api/examples` 正常；同入口已有路径路由不受影响。仓库里 8 条演示模式端到端用例直接指向部署地址执行，全部通过（首页、Build 主流程含沙箱交互与刷新落库、演示模式、刷新恢复、语言切换、预置示例、沙箱响应头、窄屏）。
- 资源：容器内存峰值 97 MB（整套端到端跑完）、稳态约 38 MB；容器访问模型接口的网络连通已验证（未注入 Key，返回 401 属预期）。
- 随后的一键部署验证（ADR-0025）：`npm run deploy` 连续执行多次（重复发布与升级）、`rollback` 一次、`status` 若干次，全部成功；模型 Key 由脚本从开发机的本地环境变量文件种子进服务器（服务器上已有的值优先），`/api/model-status` 从 `demo` 变为 `ready`。容器重建后入口路由有最长约 40 秒的重新发现窗口，脚本的健康检查带重试。
- 已知未做：备份 cron 未配置（§6 是待执行步骤）；HTTPS 未配——评审入口暂以 HTTP 访问，上域名与证书需要备案流程，未在本次范围。

## 6. 数据与备份

- **数据目录里有什么。** `index.json`（项目清单）与 `projects/<id>.json`（每个项目：对话、运行状态、版本、草稿、生成物正文、应用数据）。一个文件里是一个项目的全部，所以按文件复制就是一致的快照。部署机上就是部署目录下的 `data/`。
- **备份。** 每天一次 `tar` 打包整个数据目录，保留最近 14 份（`crontab`，部署用户自己的即可，不需要 root）。演示数据量很小（每个版本上限 200 KB），一份备份通常只有几兆：

```cron
30 4 * * * cd ~/atoms-demo && tar czf ~/atoms-demo-backups/atoms-$(date +\%F).tgz data && ls -1t ~/atoms-demo-backups | tail -n +15 | xargs -r -- cd ~/atoms-demo-backups && rm --
```

- **上限。** 总量到 `LIMIT_STORAGE_BYTES`（默认 1 GB）时不再接受新的生成，界面说明原因；扩容就是改上限、换更大的盘。
- **迁移。** 把数据目录整个复制到新服务器、改 compose 里挂载的宿主机目录、重启，即可。服务重启时进行中的运行会按"服务重启中断"进草稿区，版本不丢（重启后数据还在已在试部署中实测）。

## 7. 回滚

| 情形 | 做法 |
|---|---|
| 新版本有问题 | 服务器上保留上一个镜像标签（不删旧镜像）；改 `.env` 里 `ATOMS_IMAGE` 指回旧标签，`docker compose up -d`。数据目录不用动——数据格式只在新增字段时变化，旧代码读不到新字段时按缺省处理 |
| 数据损坏或误删 | 停容器（`docker compose stop`），用最近一份备份覆盖 `data/`，再 `docker compose start` |
| Key 失效或换 Key | 只改部署目录的 `.env`，`docker compose up -d` 重启；不影响数据 |

## 8. 密钥注入

- Key 只出现在服务器部署目录的 `.env`（权限 600）里；由 compose 的 `env_file` 在启动时注入进程；应用只在服务端读取（`server/config.ts`），前端包里没有。仓库里只有 `.env.example`（值全为空或默认值），`.gitignore` 与 `.dockerignore` 都是白名单式的，`.env*` 与密钥文件进不了仓库、也进不了构建上下文。
- 部署脚本维护这个文件（ADR-0025）：首次部署用示例默认加开发机本地值种子，之后服务器现值优先——换 Key 直接改服务器部署目录的 `.env`，不会被后续部署抹掉。密钥经 SSH 写入，不进仓库、对话与日志（脚本输出只报键数）。
- 容器内**不读** `.env.local`（`ATOMS_ENV_FILE` 固定为空）：配置的唯一来源是部署目录的 `.env`，改它加 `docker compose up -d` 就是换配置。
- 换 Key、撤销 Key 都在模型服务的控制台做，然后改文件、重启。
- 验证：`npm run build && grep -r MODEL_API_KEY .output/public/ || echo clean`；部署目录的 `.env` 权限保持 600。

## 9. 优势

- **部署物可搬运、可回滚。** 一个镜像就是一次发布的全部内容；换标签即回滚，`docker compose ps` 的健康状态一眼可见。服务只映射到宿主机回环，入口统一走已有网关，路由优先级压到最低，不影响同机上其他服务。
- **Key 的路径只有一条。** 部署目录的 `.env` → 进程；仓库、构建上下文、前端包、日志里都没有（两类白名单 ignore 双保险）。
- **重启不丢版本。** 状态落库 + 启动恢复，服务重启时进行中的运行进草稿区，已交付的版本原样可用（试部署重启实测）。
- **上线一条命令。** 开发机上 `npm run deploy`：构建、传输、合并服务器环境变量文件、拉起、健康检查一次完成；重复执行即升级，`-- rollback` 回滚（ADR-0025，命令与环境变量表见[仓库 README](../../README.md)的「部署」一节）。
- **部署代码是通用的。** Dockerfile 与 compose 文件、部署脚本都不含任何具体服务器的地址与配置，机器细节由环境变量指定、只存在于部署机本地（不入仓库）；照 §5 在任意一台装了 Docker 的机器上都能复现。

## 10. 与 Atoms 的取舍

| Atoms 的做法 | 我们的做法 | 差异与理由 |
|---|---|---|
| 托管平台，多区域部署，生成物各自有独立域名与后端 | 单台服务器上的一个容器；以访问地址（IP 或域名）访问 | 【决策】不做生成物的云端后端与自定义域名（不在范围）；一台机器足以支撑评审与演示 |
| 持久化用云数据库与对象存储 | 挂载的宿主机目录 + 每日打包 | 【判断】运维组件越少越好；数据量小，文件足够，且按文件复制就是一致快照 |
| 发布由平台完成，多版本并存 | 开发机构建、SSH 整包传输、换标签发布与回滚 | 【决策】部署服务器拉不到镜像仓库内容（ADR-0024），整包传输换来了"不依赖服务器网络与权限"；没有灰度的必要 |

## 11. 复查方式

| 想核对什么 | 怎么做 |
|---|---|
| 一键部署 | 在装了 Docker 的开发机上 `npm run deploy`（配置见[仓库 README](../../README.md)「部署」的环境变量表）；本仓的试部署即由它完成 |
| 从零部署 | 找一台装了 Docker 的机器，按 §5 的六步做一遍；镜像构建与传输在开发机 |
| 试部署的痕迹 | 部署机 `docker images atoms-demo`；按部署地址打开（演示模式）；线上端到端用例见 §5 的记录 |
| 数据在哪 | 部署目录的 `data/`：`ls <部署目录>/data/projects` |
| 回滚 | 按 §7 的第一行做一次：镜像标签换回旧版，`up -d`，打开一个已有项目 |
| Key 不入库 | `git ls-files \| grep -i env` 只应看到 `.env.example`；`grep -r MODEL_API_KEY .output/public/` 没有结果；部署目录 `ls -l` 里 `.env` 权限 600 |
| 部署机信息不入库 | `npm run check:docs` 会拦截入库文件里的公网 IP 地址；入库文件里搜不到部署机的地址、路径与配置 |
