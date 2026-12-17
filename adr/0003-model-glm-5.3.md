---
schema_version: adr/v1
adr_id: ADR-0003
title: "模型用 GLM-5.3，经 OpenAI 兼容接口调用，参数全部走环境变量"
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
    note: "§5.2 固定流程，§6 F5 异常与边界"
  - path: https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3
    note: "模型能力：上下文、输出上限、思考模式开关、reasoning_effort 取值"
  - path: https://docs.bigmodel.cn/cn/guide/capabilities/stream-tool
    note: "流式工具调用需要 stream 与 tool_stream 同时开启"
body_digest_at_accepted: null
---

# ADR-0003: 模型用 GLM-5.3，经 OpenAI 兼容接口调用，参数全部走环境变量

## 背景

用户在 2026-12-16 指定模型接口用 GLM-5.3，Key 由用户准备。查官方文档得到几个会直接影响设计的事实：

- 模型标识是 `glm-5.3`；接口是 OpenAI 兼容的 chat completions（`https://open.bigmodel.cn/api/paas/v4`）。
- **思考模式不可关闭**，只能用 `reasoning_effort` 调档（`low` / `high` / `max`，默认 `max`）。这意味着每次调用都先花时间思考。
- 流式返回工具调用时要同时传 `stream: true` 和 `tool_stream: true`，否则拿不到工具参数的增量。
- `tool_choice` 只支持 `auto`；工具参数是 JSON 字符串，需要自己做输入校验。
- Coding Plan 的 Key 按条款只能用于官方支持的编程工具，**不能用于自建应用或网站**。

## 决策

服务端通过 OpenAI 兼容的 chat completions 接口调用 `glm-5.3`。模型名、接口地址、Key、思考档位全部来自环境变量，不写死在代码里。生成类的调用用 `reasoning_effort: low` 换延迟。Key 只存在于服务端。

```mermaid
flowchart LR
    B["浏览器"] -->|只跟自己的服务端通信| S["服务端<br/>Key 在环境变量里"]
    S -->|OpenAI 兼容接口| G["GLM-5.3"]
    B -. Key 永不下发到浏览器 .- S
```

## 被否候选

- 多厂商多模型：用户只提供一个 GLM 的 Key，引入第二家只会增加配置和不确定性。赛马的两路用同一个模型、不同的设计取向来实现。
- 用 Coding Plan 的 Key 部署上线：条款不允许，且有被限流的风险。上线必须用标准 API Key。
- 把 Key 下发到浏览器直接调模型：交付要求公开可访问且无需注册，等于把额度公开给所有人。

## 后果

- 延迟预算必须按"每次调用都带思考"来定：界面上任何等待都要有可见的进度、可停止、有超时。
- 必须有重试（限流和瞬时错误）、备用模型通道、以及模型完全不可用时的演示模式。上限的取值、错误的分类、演示数据的结构见 ADR-0013。
- 接口细节（`tool_stream`、思考内容字段）要封装在一个客户端模块里，并尽早用真实 Key 做一次最小验证。
- 未决事项：用户准备的是哪种 Key；上线前需要确认它是标准 Key。
- 重开条件：实测 GLM-5.3 的工具调用不稳定或延迟不可接受，届时考虑同系列的更小模型作为构建通道。
