---
schema_version: adr/v1
adr_id: ADR-0030
title: "生成物的持久化 API 就是 localStorage：平台在沙箱里垫实现，不再教私有桥 API"
status: accepted
created_at: "2026-12-18"
decided_at: "2026-12-18"
deciders: [范啟能（2026-12-18 确认修改诉求并拍板 P1+P0 全做）, AI 编码代理（提出并实现）]
gate_receipt: null
supersedes: []
superseded_by: null
scope: [architecture, agent]
evidence_refs:
  - path: docs/design/localstorage-shim-design.md
    note: "方案、预登记判据 LS-1..LS-6 与分批"
  - path: server/preview/runtime.ts
    note: "垫片与快照注入"
  - path: server/agent/prompts/rules/artifact.md
    note: "持久化规则翻转"
  - path: server/agent/build-check.ts
    note: "拦截正则去掉 localStorage"
body_digest_at_accepted: null
---

# ADR-0030: 生成物的持久化 API 就是 localStorage：平台在沙箱里垫实现

## 背景

评审返回的修改诉求第三条：「待办未验收通过——从草稿继续后，平台仍未通过『刷新后保留已完成任务』的校验，最终未生成正式版本」。所有者裁定该条包含两层：生成物必须自己具备「刷新后还在」的持久化能力；平台的恢复机制要能把偶发不通过救回出版本（后者已由 ADR-0029 处理）。

ADR-0017 时代的契约是：沙箱运行时注入 `window.atoms` 存储桥（异步、经父页面落库），提示词教模型用它，构建层检查拦截 `localStorage`。实测这个契约在输：模型天然高频直接写 `localStorage`（记录在案的头部失败类），沙箱无同源、访问即抛 `SecurityError`，任务存不上、刷新必丢；拦截又把这类生成物推进修复循环，叠加编辑轮预算，版本出不来。

## 决策

1. 生成物的持久化契约改为**标准 Web API `localStorage`**（`getItem/setItem/removeItem/clear`）。提示词不再教私有桥 API；构建层检查不再拦 `localStorage`（`sessionStorage`/`indexedDB` 仍拦）。
2. 平台在沙箱运行时里**垫实现**：取生成物时按模式注入数据快照（`__ATOMS_DATA__`：preview 取无前缀键、verify 取 `verify:` 键去前缀，上限 256 KB、超限退化空快照）；垫片 `getItem` 同步读内存、写操作更新内存并异步经既有存储桥通道落库（按项目、按验证前缀隔离）。`Object.defineProperty(window, 'localStorage', …)` 在沙箱里遮住会抛错的原型访问器。
3. `window.atoms` 桥保留不删：历史版本生成物继续工作，导出组装器对两种写法都可垫。
4. 沙箱权限不变（仍无 `allow-same-origin`）：项目间隔离、验证清场、按项目落库、导出离线四条性质全部保留。

## 被否的候选

- **放宽沙箱 `allow-same-origin` 让 localStorage 原生可用**：所有项目共享同一源同一存储，键互相踩；验证器无法按前缀清场；放弃（要隔离就得垫，垫了不如直接把 API 立成标准）。
- **继续教模型用 `window.atoms` 并拦截 localStorage**：实测失败率高的对抗式教学；且 React 多文件工程（ADR-0031）里组件的自然写法仍是 localStorage；放弃。
- **sessionStorage / indexedDB 一并垫**：无需求（前者语义就不是持久化，后者复杂度高）；不垫也不放行。

## 补记（2026-12-18）

实测两度出现"刷新后仍是 3"偶发不通过，追因到垫片最初的写实现是发后不管：同一个键的并发写没有顺序保证，旧值可能晚于新值落库，刷新读到旧值（冷启动时三个请求时延抖动最大，最容易复现）。修法：垫片对同一个键的写串行——一次只有一个写在路上，未上路的写合并成最新一条；对抗性单元测试（父页面乱序回复）锁定。其余设计不变。

## 后果

- 「刷新后保留」从模型的教学题变成平台基建：任何按标准写法使用 localStorage 的生成物自动满足该验证项。
- 构建层失败的头部类之一消失，编辑轮预算更多留给真正的代码修复。
- 服务端仍只做字符串拼接与数据读写，生成物执行仍只在浏览器（不变量 3 不变）。
