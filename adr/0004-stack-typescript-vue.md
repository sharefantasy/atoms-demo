---
schema_version: adr/v1
adr_id: ADR-0004
title: "全系统用 TypeScript + Vue 开发，以最少代码为硬性取舍标准"
status: accepted
created_at: "2026-12-16"
decided_at: "2026-12-16"
deciders: [范啟能]
gate_receipt: null
supersedes: []
superseded_by: null
scope: [architecture]
evidence_refs:
  - path: docs/design/product-design.md
    note: "§1 约束，§3 价值观"
body_digest_at_accepted: null
---

# ADR-0004: 全系统用 TypeScript + Vue 开发，以最少代码为硬性取舍标准

## 背景

进入设计流程前，用户在 2026-12-16 指定：全系统使用 TypeScript + Vue 这套技术栈，务求最小化代码量。此前保存的实现计划 v0 提议的是 Next.js + React，技术栈部分因此作废。

## 决策

前端用 Vue 3 + TypeScript；服务端同样用 TypeScript 写。**"用最少的代码把一条体验做完整"是硬性的取舍标准**：同样能满足行为时，选代码量更少、依赖更少、概念更少的那种做法。具体的全栈框架形态（一体化框架，还是"前端构建 + 轻量服务端"）留到技术设计阶段单独出 ADR。

```mermaid
flowchart LR
    T["共享类型<br/>TypeScript"] --> UI["界面层<br/>Vue 3 + TypeScript"]
    T --> SV["服务端<br/>TypeScript"]
    UI -->|同一套数据结构| SV
```

## 被否候选

- Next.js + React（计划 v0 的提议）：用户指定 Vue，否决。
- Python FastAPI 做服务端 + React 做前端：两套语言、两个运行时，部署和阅读成本都更高，与"最小代码量"冲突。

## 后果

- 组件库、界面规范、智能体与服务端代码都必须来自 Vue / TypeScript 生态，不能再引用 React 方案作为前提。
- "最小"不等于"最短可跑"：约定先写**最短的可读实现**，不为省几行牺牲类型、命名和错误处理。类型、持久化、失败保护这些不能省。
- 凡是"可以不做"的功能，先不做；凡是"可以用更简单的方式达到同样可见效果"的，用更简单的方式。
- 重开条件：实测发现 TypeScript 生态里某个必需能力没有成熟实现——届时只对那一小块重新选型，并新开 ADR。
