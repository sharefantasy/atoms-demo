# React 多文件工程：生成物模型重设计（P0 返修）

返修意见的主因是交付格式：评审下载到的是"单个 HTML + 内嵌原生 JS"，期望是 React 多文件工程。这份设计把生成物从单文件 HTML 升级为**React 多文件工程**，同时保留旧的单文件产物可读（历史项目不受影响）。

- 对应决策：ADR-0031（本文档是其展开）。
- 驱动：公司返修意见第 2 条（交付格式不达标，本轮不通过的主因）。
- 范围：生成物的模型、预览装配、构建层检查、补丁、演示数据、导出；行为层验证与不变量不动。

## 1. 目标与非目标

**目标**

1. 首次生成产出 React 多文件工程：`index.html + src/main.jsx + src/App.jsx + src/*.jsx + src/*.css`，由模型一次给出全部文件。
2. 预览在既有沙箱 iframe 里照常运行：服务端把文件树装配成单个自包含 HTML（不变量 3 不破——服务端只做字符串变换，不执行生成物代码）。
3. 跟进修改仍是精确补丁：补丁条目带文件路径，命中该文件内唯一一处；可新建文件。
4. 导出给评审的是可运行的 React 工程：zip 里是 vite 标准 `npm install && npm run dev` 项目，数据快照以 localStorage 种子引导。
5. 演示模式与预置示例有 React 样板（todo 转为 React；另两条保持单文件，两种产物并存可查）。

**非目标**：TypeScript、测试文件、路由库、状态库、SSR、npm 生态自由引入（模型只能用 react / react-dom）；生成物的云端构建。

## 2. 产物模型

```mermaid
flowchart LR
    subgraph Store["存储层：artifact 仍是单个字符串"]
        H["html 产物<br/>（旧）：HTML 原文"]
        R["react 产物（新）<br/>JSON 清单：files + entry"]
    end
    R --> A["装配器 assemble<br/>sucrase 只做字符串变换"]
    A --> P["自包含 HTML<br/>vendored React + 模块注册表"]
    P --> RT["注入运行时<br/>沙箱 + localStorage 垫片 + atoms 桥"]
    H --> RT
    RT --> IF["预览 iframe / 验证"]
    R --> Z["导出 zip<br/>vite 标准 React 工程"]
    H --> E["导出单文件 HTML（旧路径不变）"]
```

- 存储不动：artifact 在存储层仍是字符串。react 产物是 `JSON.stringify({ kind: 'react', files: Record<path, content>, entry })`；读出来能 `JSON.parse` 且 `kind === 'react'` 即按 react 处理，否则按旧 HTML 处理（`server/agent/artifact-files.ts` 一处判定，历史项目零迁移）。
- 文件路径白名单：`index.html`、`src/**`（`.jsx` / `.js` / `.css`）；入口固定 `src/main.jsx`。路径外的文件在解析时丢弃并记入构建层检查的失败项。

## 3. 预览装配（服务端，只变换不执行）

`server/agent/react-assemble.ts`：

1. **JSX/ESM → 浏览器可跑的注册表模块**：每个 `.jsx`/`.js` 过 sucrase（`transforms: ['jsx', 'imports']`，经典 JSX 运行时），产出包进模块注册表 `__atomsDefine(path, factory)`，`__atomsRequire` 解析相对路径与裸模块名。sucrase 是纯字符串变换库——**变换不是执行**，生成物代码仍然只在浏览器沙箱里跑（不变量 3）。
2. **vendored React**：`server/agent/react-vendor/` 提交 react 与 react-dom 的 UMD 产物（18.3.1，MIT，随仓库带 LICENSE 说明），内联为经典脚本，先 react 后 react-dom。注册表把 `react` / `react-dom` / `react-dom/client` 映射到全局并补 `.default`（sucrase 的 interopRequireDefault 需要）。版本固定、不打 CDN——与"自包含、不引用外部资源"的既有规则一致。
3. **CSS**：`src/*.css` 注入 `<style>`，同时注册为空模块（`import './x.css'` 不炸）。
4. **壳**：模型的 `index.html` 作壳，去掉其中的 `<script>`，注入上述全部内容；装配结果再过既有的 `injectRuntime`（沙箱、localStorage 垫片、atoms 桥原样组合，ADR-0030 直接沿用）。

新增依赖仅 sucrase（JSX 解析器不可能三十行自己写）；React 以 vendored 文件入库，不进平台依赖。

## 4. 模型输出与提示词

- 首次生成（engineer-code）：输出 JSON `{"files":[{"path":"...","content":"..."}]}`，规则片段改写为 React 工程规范（函数组件 + hooks、`data-test` 照旧、持久化用 localStorage（ADR-0030）、入口 `src/main.jsx` 挂 `#root`、index.html 用 vite 标准形态）。
- 解析处做运行时校验（未知输入不信任）：路径白名单、去重、总字节上限（沿用 artifactBytes 上限，按全部文件合计）。
- 跟进修改（edit 判定）：补丁条目增加 `path`（缺省 `index.html` 兼容旧物）；支持 `create` 新文件。提示词与 brain schema 同步。

**实现备注（2026-12-18 深夜，产物形态收敛）**：所有者拍板"不要单文件应用了，只保留 React 工程"（ADR-0031 补记）。落地为：①模型回复只有文件清单一种被接受的形态——整份 HTML 或纯文本与"是 JSON 但不合法"同一规则（原因附回去重试一次，仍不合法如实进草稿），`extractHtml` 兜底删除；②截断改由 `finish_reason=length` 判定（截断的回复原样带回、标截断，由构建层检查"输出完整"拦下），不再数 `</html>`；③旧单文件产物只读兼容——历史项目照常预览、照常导出 HTML，版本上盖 `form` 戳（react / html，旧数据视为 html），导出确认框文案按形态区分；④演示场景全部 React（pomodoro / habit 从单文件移植过来，行为、data-test、存储键、验证计划不变）。

**实现备注（2026-12-18 实测加固）**：清单解析最初是裸 `JSON.parse` 加严格形状检查，不过就落到旧单文件 HTML 的兜底。真实模型两次把清单包进代码围栏或夹在说明里，裸解析判死之后，兜底从 JSON 字符串里抠出一个带字面 `\n` 的 325 字节"HTML 壳"存成产物，构建层检查以"引用外部资源、缺定位名"如实拦下。加固后解析分三态（`parseModelFiles`）：成功、根本不是 JSON（走旧 HTML 路径）、是 JSON 清单但不合法（缺入口、路径越界等，原因写明）；不合法的那一支把原因附回去重试一次，仍不合法抛内容错误，**不从 JSON 字符串里抢救 HTML 残片**——旧兜底也加了护栏：切出的"文档"没有一个真实换行却带着字面转义，按截断处理。恢复调用（ADR-0029）同样走这套三态。

## 5. 构建层检查 / 验证 / 导出

- 构建层检查八项含义不变，落法适配：脚本可编译 = 每个 js/jsx 过 sucrase（变换抛错即失败）；大小 = 全部文件合计；外部资源 / 存储规则 / data-test = 拼接全部文件文本后按既有正则；补丁 = 逐文件命中一次。
- 行为层验证不动：仍是浏览器里按 data-test 驱动；装配出的预览与真页面一致。
- 导出：react 产物走 zip（`server/platform/export-zip.ts`，手写 store-only zip——CRC32 + central directory，约七十行，不引依赖）；zip 内容 = 工程文件 + `package.json`（react/react-dom 18.3.1，vite 脚手架 devDeps）+ `vite.config.js` + vite 标准 `index.html` + localStorage 种子引导（沿用 ADR-0030 导出语义，只补空缺不覆盖）。旧的单文件导出路径不变。

## 6. 批次（每批 ≤1 小时、独立可验）

| 批 | 内容 | 先看到的结果 |
|---|---|---|
| R1 | 产物判定 + 装配器 + vendored React + 单测 | 单测：文件树 → 自包含 HTML，旧产物不受影响 |
| R2 | 提示词/brain/pipeline 首次生成走 JSON 文件树 + 构建层检查适配 + 单测 | 假通道返回 react JSON → Version 1 落库 |
| R3 | 补丁带 path、可建文件 + 单测 | 假通道补丁改 App.jsx → Version 2 |
| R4 | demo todo 场景转 React（含 race 变体）+ 场景单测 | 演示模式产出 React 工程，预览可用 |
| R5 | 导出 zip + e2e-19 扩展 | 下载 zip，解包是 vite 工程 |
| R6 | e2e-22（react 全链路）+ 全量回归 + 文档同步 | 全绿 |

线上部署与真实模型实测与 P1 的批次合并做。

## 7. 预登记的验收判据（RA-1..RA-6）

- RA-1 单测：react 文件树装配为自包含 HTML；旧 html 产物路径不回归。
- RA-2 单测：sucrase 变换失败 / 路径越界 / 超限时，构建层检查给出对应失败项。
- RA-3 e2e：假通道首次生成 react 工程 → 预览可交互、刷新后 localStorage 数据仍在（垫片组合）。
- RA-4 e2e：跟进补丁精确改到指定文件 → Version 2。
- RA-5 e2e：导出 zip 解包含 package.json / vite.config.js / src/main.jsx，`index.html` 是 vite 形态。
- RA-6 线上：真实模型生成一个 React 工程，预览可玩、导出可 `npm install && npm run dev`（在本地核过 zip 结构后，线上核预览与下载）。

## 8. 优势

- 直接回应返修主因：交付格式从单文件 HTML 变为标准 React 工程，导出即可运行。
- 多文件 + 模块化是后续扩展（组件拆分、样式分离、测试）的地基，比单文件更接近真实开发形态。
- 装配在服务端做纯字符串变换，沙箱与"生成物不在服务端执行"的不变量原样保留。
- 两种产物并存：历史项目不迁移、不出错，文档如实写清边界。

## 9. 与竞品的差异

| 维度 | 本平台 | Atoms / v0 / Lovable |
|---|---|---|
| 预览方式 | 服务端装配单 HTML，沙箱 iframe 内运行，零构建 | 在线构建管线 + 完整运行时 |
| 运行时代价 | vendored React 内联（约 140KB，无网络请求） | 依赖 CDN / 在线打包 |
| 服务端执行生成物 | 不执行（纯字符串变换 + 浏览器执行） | 部分竞品有服务端构建 |
| 导出 | zip = 标准 vite 工程，npm install 即跑 | 发布 / 分享链接为主 |
| 旧产物兼容 | 单文件 HTML 与 react 工程并存 | 始终工程形态 |

## 10. 复查方式

- 单测：`tests/unit/react-assemble.test.ts`、`tests/unit/agent-pipeline.test.ts`（react 分支）、`tests/unit/export-zip.test.ts`。
- e2e：`tests/e2e/e2e-22-react-artifact.spec.ts`（RA-3/4/5）；`e2e-19` 的导出用例覆盖两种产物。
- 手工：演示模式跑 todo（React），预览交互 + 刷新持久化 + 导出 zip 解包检查；线上真实模型生成一次并下载。
