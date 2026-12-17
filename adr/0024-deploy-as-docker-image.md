---
schema_version: adr/v1
adr_id: ADR-0024
title: "部署物是一个 Docker 镜像：开发机构建、整包送到服务器、compose 拉起；数据与密钥都在容器之外"
status: accepted
created_at: "2026-12-17"
decided_at: "2026-12-17"
deciders: [范啟能]
gate_receipt: "仓库所有者明确指示『打包成 docker 部署』并要求先试部署一遍（2026-12-17 会话）；试部署已完成"
supersedes: []
superseded_by: null
scope: [architecture]
evidence_refs:
  - path: adr/0005-hosting-single-cloud-server.md
    note: "单台云服务器不变；本条把其中『容器还是进程管理器』的未决事项定为容器"
  - path: docs/design/deployment.md
    note: "上线步骤 §4、密钥注入 §7"
body_digest_at_accepted: null
---

# ADR-0024: 部署物是一个 Docker 镜像：开发机构建、整包送到服务器、compose 拉起；数据与密钥都在容器之外

## 背景

ADR-0005 把部署目标定为单台云服务器上的单个服务进程，把"进程守护方式（容器还是进程管理器）"留到技术设计阶段决定。2026-12-17 所有者给出部署要求：打包成 Docker 部署到一台指定的开发服务器，并用当前版本先试部署一遍。探明这台服务器的实际情况后，这些约束进入决策（服务器的地址与具体配置不写入公开文档）：

- **服务器拉不到基础镜像**：Docker 守护进程的镜像拉取不可用（代理与加速均失效），`docker pull` 直接失败；修改守护进程配置需要 root，且会波及同机在跑的其他容器，不做。
- **入口已被占用**：80/443 由一个现成的 Traefik 网关（docker provider）把持，上面挂着已有的路径路由。
- **无免密 sudo**：常规系统目录不可写，部署只能落在部署用户可写的位置。
- 服务器规格有限（2 核 / 2 GB 量级）；实测在与它同规格的内存限额下（1.3 GB、2 核），本仓库 `npm ci && npm run build` 约 40 秒完成，所以"构建放在哪里"不受内存约束，只受网络约束。

## 决策

部署物是一个 Docker 镜像：多阶段构建（构建阶段装依赖并 `npm run build`，运行阶段只带 `.output` 与 Node 运行时，以非 root 用户运行）；镜像在开发机构建，`docker save | gzip` 经 SSH 整包送到服务器 `docker load`，绕开服务器拉不到镜像的网络；服务器上用 compose 拉起，数据目录挂载宿主机目录，模型 Key 放在部署目录里权限 600 的 `.env`（仓库之外）；入口接到已有的 Traefik 上，用一条 Host 路由、优先级压到最低，不与已有路径路由冲突。

## 被否候选

- 在服务器上构建镜像（`build:` 或 git pull + npm build）：服务器拉不到 Node 基础镜像，镜像拉取这一步绕不过去。
- 修好服务器 Docker 的镜像拉取（代理或镜像加速）：需要 root、要重启 Docker，会波及同机在跑的容器，风险大于收益。
- 直接暴露宿主机端口（`:3000`）而不过 Traefik：80/443 已被网关占用，另开高位端口会多一个要记住的地址，且 Traefik 已经在，挂上去零成本。
- 在镜像里内置 Key 或在仓库里放服务器 env 文件：违反"Key 只在服务端环境变量、不入库"的红线；`.env` 留在部署目录（权限 600），compose 的 `env_file` 注入。

## 后果

- 服务器上的部署目录只需要三个文件（两个 compose 文件 + 一个 `.env`）和一个 `data/` 目录；升级 = 传新镜像、改 `ATOMS_IMAGE` 标签、`docker compose up -d`；回滚 = 换回上一个标签。
- 镜像约 266 MB（压缩前约 370 MB），每次发布经 SSH 传一次（实测 21 秒）；没有镜像仓库，多机部署要重复传——单机部署下可接受。
- 数据目录的属主是容器内的 `node` 用户（uid 1000），宿主机上备份、查看数据要用同一 uid 或 sudo；tar 打包不受影响。
- 健康检查走镜像内置的 `HEALTHCHECK`（探测 `/api/examples`）；进程内监听 `[::]:3000`，compose 只映射到宿主机回环，外网流量必须经 Traefik。
- 演示模式可以无 Key 运行（试部署已验证）；注入 Key 只改部署目录的 `.env` 后 `docker compose up -d` 重启。
- 重开条件：换成多台服务器或要把构建挪回服务器时，再加镜像仓库（如 GHCR）与远端构建，部署文档的传输一步随之替换。
