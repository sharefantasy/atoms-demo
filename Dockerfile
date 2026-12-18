# 职责：把仓库打成部署物——第一阶段装依赖并构建，第二阶段只带构建产物与 Node 运行时，以非 root 用户运行。
# 决策：ADR-0024（部署物是一个镜像；数据目录与密钥都在容器之外）；形态沿用 ADR-0005 的单个服务进程。
# 取舍：Atoms 是托管平台、多区域部署；这里不做镜像仓库与编排，一条管道把镜像送到一台服务器。
ARG NODE_IMAGE=node:26-slim
# 部署在网关子路径后面时（部署方案 §2）：前缀在构建期烧进产物（页面、资源与接口整体挪到该前缀下），不设置即根路径
ARG ATOMS_BASE_PATH=

FROM ${NODE_IMAGE} AS build
ARG ATOMS_BASE_PATH
ENV ATOMS_BASE_PATH=${ATOMS_BASE_PATH}
WORKDIR /build
COPY . .
RUN npm ci --no-audit --no-fund && npm run build

FROM ${NODE_IMAGE} AS runtime
ARG ATOMS_BASE_PATH
ENV NODE_ENV=production \
    ATOMS_DATA_DIR=/data \
    ATOMS_ENV_FILE= \
    ATOMS_BASE_PATH=${ATOMS_BASE_PATH} \
    PORT=3000 \
    VERIFY_BROWSER_PATH=/usr/bin/chromium
WORKDIR /app
# 行为层验证的无头沙箱（ADR-0032）：发行版的 Chromium 与必需系统库（--no-install-recommends 不带图形栈），
# 验证经内存路由执行，无监听端口、无出网面；镜像里没有浏览器时服务照常起，验证走浏览器降级通道
RUN apt-get update && apt-get install -y --no-install-recommends chromium \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /build/.output ./.output
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000'+(process.env.ATOMS_BASE_PATH||'')+'/api/examples').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", ".output/server/index.mjs"]
