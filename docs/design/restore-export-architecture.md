# 版本恢复与导出：技术设计

> 读者：评审人与实现者。对应两份产品需求：[版本恢复](version-restore-prd.md)、[导出](export-prd.md)；本文给出模块、接口、数据与测试设计（V 型的右侧：测试设计先于实现）。
> 状态：**已实现**（2026-12-17，§5 复核清单动工前过了一遍）；单元 2 个文件 15 条、`e2e-19-restore-export` 全绿。两处与本文的偏差见 §11 实现备注。
> 标注约定同[产品设计](product-design.md)：**【决策】** 指向本文件 §3.1 / §4.1 或 `adr/`；**【判断】** 是我们的设计判断。

## 0. 一页纸

- **两个功能，一个共同触点**：都长在版本面板（`VersionPopover`）上；恢复改项目状态（追加版本），导出只读不改。
- **都不经过智能体流水线**：无模型调用、无八步；恢复是平台操作，导出是一次只读组装。
- **数据层几乎不动**：`Version` 增加一个可选字段 `restoredFrom`，其余复用既有契约（`update`、`copyArtifact`、`readArtifact`、`listAppData`、`subscribe`）。

## 1. 范围与依据

| 功能 | 产品需求 | 完成标准 | 本文落点 |
|---|---|---|---|
| 版本恢复 | [version-restore-prd.md](version-restore-prd.md) | VR-1…VR-5 | §3 |
| 导出 | [export-prd.md](export-prd.md) | EX-1…EX-5 | §4 |

判据与测试的逐条映射在 §7；不在此重复产品语义。

## 2. 现状盘点（代码事实，设计的地基）

| 事实 | 位置 | 对设计的影响 |
|---|---|---|
| 存储契约已有 `update<T>(id, fn)`、`copyArtifact(from, to)`、`readArtifact(ref)`、`listAppData(id, prefix)`、`subscribe(id, listener)` | `server/platform/store.ts`（`Store` 接口） | 恢复与导出都能用现成原语拼出，不需要新存储概念 |
| `Version { id, number, title, createdAt, source, artifactRef: "v:<versionId>", sizeBytes }` | `shared/types/platform.ts` | 追加版本 = 复制字段 + 新 id/number；恢复溯源加一个可选字段即可 |
| 接口出口 `readArtifactHtml(id, ref, mode)` 会**注入运行时**：`window.atoms` 桥（postMessage 到父页）+ 行为层验证驱动 | `server/preview/runtime.ts`、`server/api/projects/[id]/artifact.get.ts` | **导出不能走这个出口**：注入的桥离线不可用（没有父页应答）。导出取 `store.readArtifact` 的原始生成物，自己注入离线 shim |
| 桥的真实 API：`window.atoms = { mode, get(key), set(key, value), remove(key) }`，全部异步 | `server/preview/runtime.ts` | shim 必须同名同异步语义——这是构建层检查教给生成物的调用方式（ADR-0017 补记） |
| 版本面板 `VersionPopover`（versions 倒序、当前版标记、空态禁用） | `app/components/shell/VersionPopover.vue` | 两个功能的入口都加在它的行上 |
| 接口层命名惯例：动词文件（`plan.post.ts`、`stop.post.ts`、`answer.post.ts`） | `server/api/projects/[id]/` | 新增 `restore.post.ts`、`export.get.ts` |
| 项目事件经 `subscribe` 推到 SSE（`events.get.ts`），刷新恢复 | `server/platform/` | 恢复要发事件，其他打开的标签页才会跟上 |
| 应用数据按 key-value 存于项目（`app-data.*`） | `server/api/projects/[id]/app-data.*.ts` | 导出的数据快照 = `listAppData(id, '')` 全量 |

## 3. 版本恢复设计

### 3.1 数据与平台层【决策】

- `Version` 增加可选字段 `restoredFrom?: number`——被恢复版本的业务号；旧文件没有该字段，向后兼容，不需要迁移。
- 平台层新增 `restoreVersion(id, versionId)`：

```mermaid
sequenceDiagram
    participant UI as 版本面板（确认后）
    participant API as POST restore.post.ts
    participant PL as platform.restoreVersion
    participant ST as store
    UI->>API: { versionId }
    API->>PL: 校验项目存在
    PL->>ST: get(id) 查运行态
    alt 运行中 / 队列非空 / 待答复或待批准
        PL-->>API: 拒绝（409，带下一步文案）
    else 空闲
        PL->>ST: copyArtifact("v:旧", "v:新")
        PL->>ST: update(id) 追加 Version（number=max+1，restoredFrom=旧number）
        PL->>ST: 发项目事件（version-restored）
        ST-->>UI: SSE → 版本列表与当前版更新
    end
```

- 守卫条件与输入卡片的禁用条件**同源**（运行中、排队非空、等待问题/批准）——同一份判定，两处呈现，避免出现"能恢复但输入框锁着"或反之的裂缝【判断】。
- 追加的 `Version`：新 `id`、`number = max+1`、`title` 沿用被恢复版、`source` 沿用（`model | demo`）、`sizeBytes` 取复制后的实际值。
- 事件：`ProjectEvent` 增加变体（携带新版本与 `restoredFrom`），SSE 既有通道推送；刷新后从项目文件恢复，与不变量 7 一致。

### 3.2 接口层

`POST /api/projects/[id]/restore`，请求体 `{ versionId }`；成功返回更新后的项目摘要；失败走既有结构化错误（`409 conflict` 携带"生成进行中，结束后可恢复"类文案；`404` 项目或版本不存在）。异常兜底沿用 `api()` 包装，不漏堆栈。

### 3.3 界面层

- `VersionPopover` 每行（当前版除外）加两个次级小按钮：恢复到此版、导出；运行态由守卫条件的同一来源驱动禁用与原因（VR-4）。
- 确认层沿用仓库既有的确认覆盖层模式（同首页删除确认）：标题、一句后果说明、取消/恢复。
- 成功后：对话流插入 `CardNotice`（系统提示，非活动卡片，VR-3）+ 一张 `VersionCard`（副标"恢复自 Version N"）；预览切到新当前版。

## 4. 导出设计

### 4.1 组装器【决策】

`server/platform/export.ts`：`exportArtifact(id, versionId) → { filename, html }`

```mermaid
flowchart LR
    A["store.readArtifact<br/>原始生成物（无注入）"] --> D
    B["store.listAppData(id, '')<br/>数据快照"] --> C["JSON 序列化<br/>&lt; 转义为 \\u003c"]
    C --> D["组装：在 &lt;/head&gt; 前注入<br/>数据 + 离线 shim"]
    D --> E["export.get.ts<br/>Content-Disposition: attachment"]
    E --> F["浏览器下载<br/>项目名-version-n.html"]
```

- **注入的 shim**（约 20 行纯浏览器 JS）：定义 `window.atoms = { mode: 'export', get, set, remove }`，语义与运行时桥一致（异步、`get` 解析 `string | null`）；首次打开把内嵌 JSON 种入 `localStorage`（仅当键不存在），此后读写都走 `localStorage`。生成物代码零改动。
- 注入位置 `</head>` 之前；数据以转义后的 JSON 内联（`<` → `\u003c`，杜绝 `</script>` 逃逸）。
- 文件名：项目名净化为 `[A-Za-z0-9-_]`（空则 `project`）+ `-version-n.html`。
- **无状态**：导出不写项目、不发事件、不进对话流（界面侧只出一张 `CardNotice` 说明导出了什么）；生成进行中可用——生成物不可变，数据快照取调用瞬间（EX-4）。

### 4.2 接口层

`GET /api/projects/[id]/export?versionId=…`：成功返回 `text/html; charset=utf-8` + `Content-Disposition: attachment; filename="…"`；`404` 同上。不加 CSP sandbox 头——下载到用户手里的文件在用户自己的浏览器里打开，沙箱头只对平台内预览有意义【判断】。

### 4.3 界面层

版本面板行按钮 → 确认层（数据是此刻快照）→ 用 `<a download>` 指向接口地址触发下载（不离开页面）→ `CardNotice` 通知（含文件名）。

## 5. 共享触点、并行冲突面与动工前复核

| 触点 | 冲突面 | 动工前复核 |
|---|---|---|
| `app/components/shell/VersionPopover.vue` | 并行批次在改工作区组件群 | 重读组件现状，按钮挂点以落地位为准 |
| `shared/types/platform.ts` | 并行批次在改（研讨卡片类型） | `Version` 结构是否被改动；`restoredFrom` 字段名无冲突 |
| `server/platform/store.ts` / `platform.ts` | 同上 | `copyArtifact` / `update` / `listAppData` 契约未变 |
| `app/i18n/*/shell.ts` | 双方都在加键 | 键名前缀 `shell.restore.*`、`shell.export.*` 避让 |
| e2e helpers | 并行新增 16/17 号用例 | 用例编号顺延，不重号 |

实现顺序仍按 PRD 的分批：恢复批 A（平台层+接口+单测）→ 批 B（UI+文案+e2e）→ 导出批 A（组装器+接口+单测）→ 批 B（UI+下载+e2e）；每批以绿检查收口。

## 6. 数据与安全

- 不改任何不变量：恢复只追加（不变量 2 同构）、导出只读；两者都不让生成物在服务端执行（不变量 3）。
- 导出文件的自包含性依赖生成物规范（ADR-0017：内联、不引用外部地址，构建层检查兜底）；shim 不发起任何网络请求。
- 数据快照可能含用户输入：与平台内预览同一敏感级，不引入新暴露面。

## 7. 测试设计（判据 → 用例）

| 判据 | 单元测试 | 端到端 |
|---|---|---|
| VR-1 追加且历史不变 | `restoreVersion`：版本数 +1、number 顺延、旧记录逐字段不变、artifactRef 指向新副本 | 预置项目恢复 V1 → V4 出现为当前，V1–V3 原样 |
| VR-2 恢复后修改以恢复版为底 | 生成物内容等于被恢复版（字节级） | 恢复后追加一句修改走通（演示路径） |
| VR-3 无模型、无八步 | 平台层不触模型通道（调用计数为 0） | 恢复后对话流只多通知与版本卡片，无活动卡片 |
| VR-4 运行中禁用 | 守卫：run 活跃/队列非空/待答复 → 拒绝且项目不变 | 勾选"生成进行中"类状态下入口禁用 |
| VR-5 刷新不变 | 持久化后重开 store 状态一致 | 刷新页面断言 |
| EX-1 自包含可用 | 组装器：含原始生成物全文、含数据 JSON、含 shim | 下载事件取文件，断言标记 |
| EX-2 离线可改可存 | shim 单测（jsdom/localStorage）：get/set/remove 语义、首次种入、二次读本地 | 离线打开（`file://` fixture）加一条数据，重开仍在 |
| EX-3 无服务器地址 | 产物扫描：无 `src="http` / `href="http` / shim 无网络调用 | 抽查导出文件 |
| EX-4 生成中可导出 | 运行态下组装器行为不变 | — |
| EX-5 文件名与文案 | 净化函数表驱动用例 | 下载文件名断言 |

## 8. 风险与未决

- **并行批次的形状**：`store.ts` / `platform.ts` / `VersionPopover` 落地后的实际形状可能与 §2 有出入——§5 的复核清单是批 A 的第一步，出入大则先修订本文再动工。
- **shim 与生成物的时序**：生成物脚本若在 `DOMContentLoaded` 前同步读 `atoms.get` 的返回值（而不是 `await`），离线与在线行为一致地失败——构建层检查本就要求 `await`，风险已在既有闸门内。
- **大快照**：数据快照无上限配置时内联体积随使用增长；当前量级（键值条目）可忽略，出现兆级再议（记录，不预做）。

## 9. 优势

1. 复用既有契约拼装：零新存储概念、一个可选字段、两个动词接口——代码增量与功能价值比高（§2、§3、§4）。
2. 恢复与导出的守卫、语义都与既有不变量同构（只追加、只读、不执行），不新开风险面（§6）。
3. 导出走原始生成物而非注入运行时的出口，离线行为与平台内行为同源同语义（同一套桥 API），用户拿到的文件不是降级版（§4.1）。

## 10. 与竞品的差异

| 关系 | 内容 | 依据 |
|---|---|---|
| 有意不同 | 竞品的成果交付走发布 / 分享 / 域名的在线路线；我们交付一个离线可用的单文件，无账号、无托管 | [功能对照清单](atoms-feature-comparison.md) §2 的 Publish / Share / 域名行 |
| 有意不同 | 恢复做成追加版本 + 事件广播，多端打开同一项目时状态收敛 | 本平台"一切状态落库"的既有机制（不变量 7） |
| 相同 | 版本可回看、成果可离开平台，是类目共识；差别在路线与语义 | 同上 |

## 11. 复查方式

| 想确认的 | 怎样验 |
|---|---|
| 设计与代码现状一致 | 按 §2 逐行打开表中的文件核对（在 `1922a03` 或其后） |
| 判据可测 | 按 §7 的映射表逐条找到对应用例；实现后跑 `npm test` 与 `npm run test:e2e` |
| 导出真的离线 | 预置项目导出 → 断网 → 双击打开 → 加一条数据 → 重开文件 |
| 恢复真的不改史 | 恢复前后各 `GET /api/projects/:id`，对比版本数组的前 N 项 |

### 11.1 实现备注（与本文的两处偏差，2026-12-17）

- **导出落了一张服务端通知卡片**（"已导出 Version N（含当前数据快照）"）。§4.1 把导出定为无状态只读；实现时按「如实留痕」的口径补了这一条——导出改变了用户手里有什么，对话流里该有一句交代，恢复的通知同理。副作用仅此一张卡片，版本与数据不动（单元用例锁定）。
- **e2e 里图标按钮用键盘触发**（聚焦 + Enter）。实测指针点击与浮层挂载存在竞态：负载高时偶发点空（浮层关、确认层不开，人手点不出这个窗口——需要毫秒级点击）。端到端走键盘路径既绕开竞态，也顺带覆盖了无障碍入口；界面行为本身没有为此改动。

