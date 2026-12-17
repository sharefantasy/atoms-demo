---
schema_version: adr/v1
adr_id: ADR-0019
title: "预览沙箱放行表单提交：sandbox allow-scripts allow-forms"
status: accepted
created_at: "2026-12-17"
decided_at: "2026-12-17"
deciders: [范啟能（2026-12-17 统一授权评审通过）, AI 编码代理（提出并实现）]
gate_receipt: null
supersedes: []
superseded_by: null
scope: [architecture]
evidence_refs:
  - path: docs/design/architecture.md
    note: "§7 生成物与预览沙箱：沙箱权限与验证驱动"
  - path: docs/design/test-plan.md
    note: "§4 执行记录：接真实模型的一轮"
  - path: shared/sandbox.ts
    note: "沙箱权限只定义一处，iframe 与响应头共用"
  - path: tests/e2e/e2e-12-sandbox.spec.ts
    note: "响应头与 iframe 属性的断言"
body_digest_at_accepted: null
---

# ADR-0019: 预览沙箱放行表单提交：sandbox allow-scripts allow-forms

## 背景

ADR-0017 第 3 条定了生成物只在带 `sandbox allow-scripts` 的沙箱 iframe 里执行，取生成物的接口也带同名的响应头。权限按最小给：脚本能跑，表单不能提交。

2026-12-17 接真实模型（GLM-5.3）跑了第二轮。同一句需求（"待办清单：添加、勾选完成、删除，刷新后数据还在"），Build 通过，Plan 批准之后与赛马的两路都在行为层验证失败，原因都是"期望 1 个 `[data-test=todo-item]`，实际 0 个"。

- 【事实】三份失败的产物代码都实现了验证项要的全部定位名（`li.dataset.test='todo-item'` 等），添加逻辑也正确；差别只在提交方式——它们用 `<form>` 监听 `submit` 事件，通过的那一份用按钮的 `click` 事件。
- 【事实】在 Chrome 里实测（Playwright，`sandbox="allow-scripts"` 的 iframe）：点提交按钮只触发 `click`，`submit` 不触发，`requestSubmit()` 也被拦；控制台写着"Blocked form submission … because the form's frame is sandboxed and the 'allow-forms' permission is not set"。加上 `allow-forms` 之后 `submit` 正常触发，处理函数里 `preventDefault()` 之后不发生跳转。
- 【事实】这不只是验证误判：用户在预览里亲手点"添加"同样没有反应。

## 决策

预览沙箱的权限改为 `allow-scripts allow-forms`，取生成物的响应头同步改为 `Content-Security-Policy: sandbox allow-scripts allow-forms`；两处共用一个常量（`shared/sandbox.ts`），测试断言两者一致。其余权限仍然不放行：同源（`allow-same-origin`）、顶层跳转（`allow-top-navigation`）、弹窗（`allow-popups`）。

```mermaid
flowchart LR
    G["生成物（模型写的单文件）"] -->|"取生成物接口<br/>响应头 sandbox allow-scripts allow-forms"| F["沙箱 iframe<br/>sandbox 同一组权限"]
    F -->|"脚本运行"| APP["应用"]
    F -->|"表单提交<br/>submit 事件触发"| APP
    F -. "不放行：同源 · 顶层跳转 · 弹窗" .-> X["拿不到父页面与平台存储"]
```

## 被否候选

- **保持沙箱不变，在提示词里要求模型不要用 `<form>`**：这是在和模型最自然的写法对着干，每次生成都要赌它听不听话；用户亲手写进生成物的表单也一样失效。
- **在注入的运行时里补一个"表单提交"的兜底**（拦下提交按钮的点击，手动派发 `submit` 事件）：要在沙箱里模拟浏览器的一部分行为，`requestSubmit`、隐式提交这些分支都得各补一遍，正确性没有保证。
- **同时放行同源（`allow-same-origin`）**：那会让生成物拿到父页面的同源权限，与"隔离预览"冲突，表单提交也不需要它。

## 后果

- 正：模型按常规写法生成的表单应用在预览里可用；行为层验证对表单应用不再系统性误判。
- 负：生成物可以让沙箱 iframe 自己跳转到别的地址。这不是新增的能力——链接与 `location` 赋值本来就能做到；弹窗与顶层跳转仍然被拦；存储桥只回答这一个 iframe 的消息，而它本来就拥有这项访问。
- ADR-0017 第 3 条里"不能提交表单"的表述由本条修订，其余不变。
- 本条依据所有者 2026-12-17 的统一授权（评审一律通过）按已接受处理，没有单独的闸门凭据；所有者看到后如不同意，按重开条件改回。
- 重开条件：实测发现放行表单后生成物可以借表单做到此前做不到的事（越过沙箱访问父页面或别的源）。
