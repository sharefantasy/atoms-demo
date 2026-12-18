# localStorage 作为生成物的持久化 API：设计

> 状态：**设计定稿（2026-12-18，按所有者指令免评审实施）**。依据：[ADR-0030](../../adr/0030-localstorage-as-artifact-api.md)。
> 背景：评审返回的修改诉求第三条——生成的待办应用「刷新后保留已完成任务」校验未通过、最终未出版本。本设计回答：生成物的持久化契约应该是什么、平台怎样保证它。

## 1. 一页纸

- **问题**：平台为沙箱里的生成物提供了存储桥（`window.atoms.get/set/remove`，ADR-0017），提示词教模型用它、构建层检查拦 `localStorage`；但模型天然高频直接写 `localStorage`——沙箱无同源、访问即抛错，任务存不上，刷新必丢；拦截又把这类生成物推进修复循环，叠加编辑轮预算不足，版本永远出不来（评审实测到的现象）。
- **方案**：把契约翻转过来——**生成物就写标准 `localStorage`，平台在沙箱运行时里垫实现**：取生成物时注入该项目的数据快照（同步读），写入更新内存并异步走既有存储桥落库（按项目、按 `verify:` 前缀隔离），刷新后快照重新注入、数据还原。提示词与构建层检查同步翻转。
- **不改变的**：沙箱权限（仍无 `allow-same-origin`，项目间隔离与验证清场照旧）、存储桥 `window.atoms` 继续可用、数据落库的位置与格式、导出的离线语义。

## 2. 为什么要做

【事实】评审的验收操作是「勾任务 → 刷新 → 任务没了」；记录在案的构建层失败头部类之一就是「生成物使用 localStorage」；沙箱权限 `allow-scripts allow-forms`（无同源）使 `localStorage` 访问直接抛 `SecurityError`。
【事实】提示词规则（`rules/artifact.md`）写的是「不要用 localStorage」，构建层检查按正则拦截——我们在用规则对抗模型最自然的写法。
【判断】持久化是生成物自己的能力要求，不是平台的私有 API 教学题；标准 API 才是唯一能指望模型稳定写对的形式，也是第二条修改诉求（React 多文件工程）里组件持久化的自然写法。

## 3. 方案

```mermaid
flowchart LR
    subgraph SRV["服务端（只拼接，不执行）"]
        A["取生成物"] --> B["注入运行时<br/>+ 数据快照 __ATOMS_DATA__"]
    end
    B --> C["沙箱 iframe"]
    subgraph C0["生成物代码"]
        D["localStorage.getItem/setItem"]
    end
    subgraph RT["垫片（运行时注入，先于生成物代码）"]
        E["同步内存表<br/> getItem / setItem / removeItem / clear"]
    end
    D --> E
    E -- "setItem/removeItem 异步写透" --> F["既有存储桥通道<br/>（按项目落库 · verify: 前缀）"]
    E -- "读：启动时快照种子" --> G["__ATOMS_DATA__<br/>preview=无前缀键 · verify=verify: 键去前缀"]
```

### 3.1 运行时垫片（`server/preview/runtime.ts`）

- 在生成物代码之前，用 `Object.defineProperty(window, 'localStorage', …)` 安装垫片（实例属性可遮住原型上会抛错的访问器，沙箱内成立）。
- `getItem` 同步读内存表；`setItem`/`removeItem`/`clear` 更新内存后**异步**经既有 `call()` 通道发 `set/del`（复用父页面的在途跟踪与超时；拒绝时计入运行时错误上报，验证可见）。`key(i)`/`length` 按内存表实现。（2026-12-18 补记：**同一个键的写串行**——一次只有一个写在路上，未上路的写合并成最新一条，上一个写收到回复后才发下一条。并发写同一个键没有顺序保证，旧值后落会让刷新读到旧值、验证把正确的应用判成不通过，冷启动时最容易复现；对抗性单元测试锁定。）
- 内存表的种子：`window.__ATOMS_DATA__`（注入时随引导行一起写入）；快照按模式取键——preview 取无前缀键，verify 取 `verify:` 键并去前缀（应用看到的键名一致）。
- 快照上限 256 KB：超限时注入空快照（写仍落库、下一轮刷新可还原），不阻塞页面。

### 3.2 服务端（`platform.readArtifactHtml`）

- 注入运行时前先 `listAppData(id, '')`，按模式过滤出快照，随 `injectRuntime` 的新参数 `snapshot` 传入；JSON 里的 `<` 转义（与引导行同规）。

### 3.3 规则翻转

- `prompts/rules/artifact.md`：持久化改为「就写 `localStorage.getItem/setItem`，平台保证刷新后还在；不要 `sessionStorage`/`indexedDB`」；`window.atoms` 一段保留（历史版本的应用仍在用，导出与旧物兼容）。
- `build-check.ts`：拦截正则去掉 `localStorage`，保留 `sessionStorage|indexedDB`。

### 3.4 导出

- 导出文件（`file://` 打开）里 `localStorage` 原生可用（无沙箱）；组装器在快照存在且应用使用 localStorage 时，注入一段只补空缺的引导（`getItem(k) === null` 才 `setItem`），不覆盖使用者本地较新的数据。

### 3.5 演示与预置

- 待办清单演示场景的生成物改写为 localStorage 版（原先走 `window.atoms`），端到端从此走垫片路径；其余场景不动（两种写法并存 = 旧物兼容的活样本）。

## 4. 预登记完成标准

| 编号 | 判据 |
|---|---|
| LS-1 | 演示待办：勾完成任务 → 刷新页面 → 已完成状态保留（e2e） |
| LS-2 | 验证模式下垫片读写都落在 `verify:` 前缀、清场照旧（app-verifier 单测不变绿即覆盖） |
| LS-3 | 构建层检查不再拦 `localStorage`、仍拦 `sessionStorage`（单测） |
| LS-4 | 旧写法 `window.atoms` 的生成物行为不变（preview-runtime 单测 + 既有 e2e） |
| LS-5 | 快照按模式取键：preview=无前缀、verify=去前缀；超限退化空快照（平台单测） |
| LS-6 | 真实模型：待办全路径（生成 → 勾选 → 刷新保留 → 出版本）线上实测通过 |

## 5. 测试设计

| 层 | 用例 |
|---|---|
| 单元（平台） | readArtifactHtml 注入的 `__ATOMS_DATA__` 按模式取键；超限注入空快照 |
| 单元（运行时） | 既有 preview-runtime 测试全绿；新增垫片存在性与 `sessionStorage` 未垫 |
| 单元（构建检查） | localStorage 不再报、sessionStorage 仍报 |
| e2e | 待办演示改造后，刷新持久化断言走垫片路径（e2e-08 形态复用） |
| 真实模型 | LS-6 的线上实测（生成、刷新、版本各留证据） |

## 6. 分批

| 批 | 内容 | 出口 |
|---|---|---|
| A | 运行时垫片 + 快照注入 + 平台单测 | 单测绿 |
| B | 规则翻转（提示词/构建检查）+ 演示待办改 localStorage + e2e | 回归绿 |
| C | 导出引导 + 服务器环境值（EDIT 3→10）+ 部署 + 线上实测 | LS-6 通过 |

## 7. 优势

- 生成物的持久化契约变成**标准 Web API**：模型写它最自然的代码，平台保证效果——「刷新后还在」从教学题变成基建。
- 消灭一整类头部构建失败（localStorage 拦截）及其连带修复预算消耗。
- 沙箱隔离、按项目落库、验证清场、导出离线四条既有性质一条不动。

## 8. 与竞品的差异

| Atoms 的做法 | 本 Demo 的做法 | 差异与理由 |
|---|---|---|
| 生成物带云端后端做持久化 | 垫片映射到平台已有的按项目落库 | 【决策】不做生成物云端后端；同一份存储既供预览、也供验证清场与导出快照 |
| 持久化细节由生成代码自行处理 | 平台把「刷新保留」做成可验证的基建 | 【判断】这正是评审第三条的诉求：能力要在平台上可核对，不靠运气 |

## 9. 复查方式

- 本地：`npm run dev`（演示模式）→ 打开预置待办 → 勾选完成 → 刷新，状态仍在。
- 数据面：勾选后 `data-local`（或 `data/`）项目文件里 `app-data` 出现对应键；删除该键再刷新，回到未勾选。
- 自动化：§5 的单元与 e2e；`npm test`、`npm run test:e2e`、`npm run typecheck`、`npm run check:docs` 全绿。
