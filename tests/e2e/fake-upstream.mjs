// 假的 OpenAI 兼容上游：给 e2e-15（真实模型通道）当靶子。
// 监听 3199（UPSTREAM_PORT 可改，生产构建的 e2e 用 3399 错开）；剧本由 POST /__scenario 切换，调用次数在 GET /__stats。
// 纯 Node http，不用依赖；不写任何真实密钥（测试里配的是 MODEL_API_KEY=test）。

import http from 'node:http'

// 端口默认 3199；生产构建的 e2e 用 UPSTREAM_PORT=3399 错开，允许两套并行
const PORT = Number(process.env.UPSTREAM_PORT ?? 3199)

// ---------- 剧本与计数 ----------

let scenario = { name: 'ok', steps: null }
let stats = { calls: 0, rateLimited: 0, unauthorized: 0, truncated: 0 }
let rateLimitLeft = 2

function resetCounters(name) {
  stats = { calls: 0, rateLimited: 0, unauthorized: 0, truncated: 0 }
  rateLimitLeft = 2
  scenario = { name, steps: null }
}

// ---------- 返回的内容 ----------

// 规格与验证项，与下面 counterHtml 一一对应：验证只用 click 与 expect，选择器用 data-test。
const specJson = JSON.stringify({
  spec: {
    title: '点击计数器',
    goal: '一个点一下就加一的计数器页面，计数经平台存储保存，刷新后不丢。',
    points: ['点击加一按钮，计数加一', '计数经存储接口保存，刷新后仍在'],
    criteria: ['点一次加一按钮，计数变为 1', '刷新后计数还在'],
    outOfScope: ['不做清零按钮与更多样式'],
  },
  verification: {
    checks: [
      {
        criterion: '点一次加一按钮，计数变为 1',
        kind: 'interaction',
        steps: [
          { type: 'click', selector: '[data-test=add]' },
          { type: 'expect', selector: '[data-test=count]', text: '1' },
        ],
      },
      {
        criterion: '刷新后计数还在',
        kind: 'persistence',
        // 点三次到 3。曾写过"点两次期望 3"——它靠上一条验证项的保存落地晚于清空（残留 1 起步）才能通过，
        // 清空前先等保存落地（ADR-0018 补记）之后剧本的算术错误就暴露了。
        steps: [
          { type: 'click', selector: '[data-test=add]' },
          { type: 'click', selector: '[data-test=add]' },
          { type: 'click', selector: '[data-test=add]' },
          { type: 'expect', selector: '[data-test=count]', text: '3' },
        ],
        after: [{ type: 'expect', selector: '[data-test=count]', text: '3' }],
      },
    ],
  },
})

const planJson = JSON.stringify({
  plan: {
    summary: '单文件计数器：一个按钮一个数字，计数经注入的存储桥读写。',
    steps: [
      { title: '初始化工作区', detail: '单文件骨架' },
      { title: '计数与持久化', detail: '点击加一，经 window.atoms 写入' },
      { title: '加载恢复', detail: '打开时读取已保存的计数' },
    ],
    decisions: [{ title: '最小实现', reason: '一个按钮一个数字就够' }],
    verification: [
      { criterion: '点一次加一按钮，计数变为 1', how: '点击后计数显示 1' },
      { criterion: '刷新后计数还在', how: '点三次到 3，刷新后仍是 3' },
    ],
  },
})

// 自包含 HTML：以 </html> 结尾；不引用外部资源；没有行注释，避免与"不引用外部资源"的检查纠缠。
const counterHtml = [
  '<!DOCTYPE html>',
  "<html lang='zh'>",
  '<head>',
  "<meta charset='UTF-8'>",
  "<meta name='viewport' content='width=device-width, initial-scale=1'>",
  '<title>点击计数器</title>',
  '<style>',
  ':root{color-scheme:dark}',
  '*{box-sizing:border-box}',
  "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#111318;color:#e8e8ec;font:16px/1.6 system-ui,sans-serif}",
  'main{text-align:center}',
  "span[data-test='count']{display:block;font-size:44px;margin-bottom:16px;font-variant-numeric:tabular-nums}",
  "button[data-test='add']{font:inherit;padding:10px 18px;border:0;border-radius:8px;background:#6366f1;color:#fff;cursor:pointer}",
  '</style>',
  '</head>',
  '<body>',
  '<main>',
  "<span data-test='count' id='count'>0</span>",
  "<button data-test='add' id='add' type='button'>加一</button>",
  '</main>',
  '<script>',
  '(function(){',
  "'use strict'",
  "var KEY='count'",
  'var n=0',
  'function paint(){document.getElementById("count").textContent=String(n)}',
  'function store(){if(window.atoms&&window.atoms.set)return window.atoms.set(KEY,JSON.stringify(n));return Promise.resolve()}',
  'function load(){if(window.atoms&&window.atoms.get)return window.atoms.get(KEY);return Promise.resolve(null)}',
  'document.getElementById("add").addEventListener("click",function(){n=n+1;paint();store()})',
  'paint()',
  'load().then(function(raw){if(raw==null)return;try{var v=JSON.parse(raw);if(typeof v==="number"){n=v;paint()}}catch(e){}})',
  '})()',
  '</script>',
  '</body>',
  '</html>',
].join('\n')

// 截断场景用的半份 HTML：没有 </html>，finish_reason 为 length。
const truncatedHtml = counterHtml.slice(0, 260)

const editJson = JSON.stringify({
  kind: 'change',
  summary: '在计数器下面加一行说明文字。',
  changes: ['加一行说明文字'],
  criteria: ['计数器下方出现说明文字'],
  verification: {
    checks: [
      {
        criterion: '点一次加一按钮，计数变为 1',
        kind: 'interaction',
        steps: [
          { type: 'click', selector: '[data-test=add]' },
          { type: 'expect', selector: '[data-test=count]', text: '1' },
        ],
      },
    ],
  },
})

const patchJson = JSON.stringify({
  patch: [
    {
      find: '</main>',
      replace: "<footer data-test='note' style='margin-top:16px;color:#8d919c;font-size:13px'>计数保存在平台里</footer></main>",
    },
  ],
})


// react 场景（e2e-22，ADR-0031）：code 回 React 文件清单，补丁带 path；规格与验证项沿用 counter 的。
const reactFilesJson = JSON.stringify({
  files: [
    {
      path: 'index.html',
      content: [
        '<!doctype html>',
        '<html lang="zh">',
        '<head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<title>点击计数器</title>',
        '</head>',
        '<body>',
        '<div id="root"></div>',
        '<script type="module" src="/src/main.jsx"></script>',
        '</body>',
        '</html>',
      ].join('\n'),
    },
    {
      path: 'src/main.jsx',
      content: "import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\nimport './styles.css';\ncreateRoot(document.getElementById('root')).render(<App />);",
    },
    {
      path: 'src/App.jsx',
      content: [
        "import React, { useState } from 'react';",
        '',
        'export default function App() {',
        "  const [n, setN] = useState(() => {",
        '    try {',
        "      const raw = localStorage.getItem('count');",
        '      return raw != null ? Number(JSON.parse(raw)) || 0 : 0;',
        '    } catch (e) { return 0; }',
        '  });',
        '  function add() {',
        '    const v = n + 1;',
        '    setN(v);',
        "    localStorage.setItem('count', JSON.stringify(v));",
        '  }',
        '  return (',
        '    <main className="wrap">',
        '      <span data-test="count" id="count">{n}</span>',
        '      <button data-test="add" id="add" type="button" onClick={add}>加一</button>',
        '    </main>',
        '  );',
        '}',
      ].join('\n'),
    },
    {
      path: 'src/styles.css',
      content: ':root{color-scheme:dark}\nbody{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#111318;color:#e8e8ec;font:16px/1.6 system-ui,sans-serif}\nmain{text-align:center}\n[data-test=count]{display:block;font-size:44px;margin-bottom:16px;font-variant-numeric:tabular-nums}\n[data-test=add]{font:inherit;padding:10px 18px;border:0;border-radius:8px;background:#6366f1;color:#fff;cursor:pointer}',
    },
  ],
})

const reactPlanJson = JSON.stringify({
  plan: {
    summary: 'React 工程：App.jsx 一个组件，计数存 localStorage（平台垫实现）。',
    steps: [
      { title: '初始化工作区', detail: 'index.html 与 src/main.jsx 入口' },
      { title: '计数与持久化', detail: '点击加一，localStorage 写入' },
      { title: '加载恢复', detail: '打开时读取已保存的计数' },
    ],
    decisions: [{ title: '最小实现', reason: '一个组件一个按钮就够' }],
    verification: [
      { criterion: '点一次加一按钮，计数变为 1', how: '点击后计数显示 1' },
      { criterion: '刷新后计数还在', how: '点三次到 3，刷新后仍是 3' },
    ],
  },
})

// 恢复调用的补丁（带 diagnosis，ADR-0029）：react 场景只加一行注释——真实故障是偶发时序，
// 加了功能改动的恢复补丁会与 e2e-22 后续的跟进补丁（同一 footer）叠加成两个相同元素。
const reactRepairJson = JSON.stringify({
  diagnosis: '问题在代码：加载时序需要更明确，功能本身已具备',
  patch: [
    {
      path: 'src/App.jsx',
      find: "import React, { useState } from 'react';",
      replace: "import React, { useState } from 'react';\n// 修复说明：无功能变更，保持行为一致",
    },
  ],
})

const reactPatchJson = JSON.stringify({
  patch: [
    {
      path: 'src/App.jsx',
      find: '      <button data-test="add" id="add" type="button" onClick={add}>加一</button>',
      replace: [
        '      <button data-test="add" id="add" type="button" onClick={add}>加一</button>',
        "      <footer data-test=\"note\" style={{ marginTop: 16, color: '#8d919c', fontSize: 13 }}>计数保存在平台里</footer>",
      ].join('\n'),
    },
  ],
})

// ---------- 一次调用返回什么 ----------

/**
 * 自动判断：按提示词里的输出格式约定识别这一步要什么。
 * 返回 { kind } 或直接给定的内容。
 */
function detectKind(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : []
  const texts = msgs.map((m) => `${m.role || ''}:${m.content || ''}`).join('\n')
  if (msgs.length === 1 && msgs[0].role === 'user' && msgs[0].content.includes('回复 ok')) return 'probe'
  if (/"kind"\s*:\s*"change"/.test(texts)) return 'edit'
  if (/"diagnosis"\s*:\s*"/.test(texts)) return 'repair-patch'
  if (/"patch"\s*:\s*\[\s*\{\s*"find"/.test(texts)) return 'patch'
  if (/"plan"\s*:\s*\{\s*"summary"/.test(texts)) return 'plan'
  if (/"spec"\s*:\s*\{\s*"title"/.test(texts)) return 'spec'
  if (/完整产物|完整的 HTML/.test(texts)) return 'code'
  return 'unknown'
}

function contentFor(kind) {
  switch (kind) {
    case 'probe':
      return { content: 'ok', finish: 'stop' }
    case 'spec':
      return { content: specJson, finish: 'stop' }
    case 'plan':
      return { content: scenario.name === 'react' ? reactPlanJson : planJson, finish: 'stop' }
    case 'edit':
      return { content: editJson, finish: 'stop' }
    case 'repair-patch':
      return { content: scenario.name === 'react' ? reactRepairJson : patchJson, finish: 'stop' }
    case 'patch':
      return { content: scenario.name === 'react' ? reactPatchJson : patchJson, finish: 'stop' }
    case 'code':
      return { content: scenario.name === 'react' ? reactFilesJson : counterHtml, finish: 'stop' }
    case 'truncated-code':
      return { content: truncatedHtml, finish: 'length' }
    case 'plain-ok':
      return { content: 'ok', finish: 'stop' }
    default:
      return { content: 'ok', finish: 'stop' }
  }
}

/** 决定这次调用怎么回：剧本名优先的硬故障，否则按 kind（剧本的 steps 可逐条指定）。 */
function respondPlan(body) {
  const name = scenario.name
  if (name === 'key-invalid') return { kind: 'http', status: 401, body: '{"error":{"code":"1002","message":"invalid api key"}}' }
  let kind = detectKind(body)
  // model-status 的探测（probe）不占限流预算：探测在剧本切换后先于正式调用到达时会把 429 配额吃掉，
  // “重试中”文案与调用数断言就随探测缓存（2 秒）的定时抖动（2026-12-18 实测两种假失败）
  if (name === 'rate-limit' && kind !== 'probe' && rateLimitLeft > 0) {
    rateLimitLeft -= 1
    // Retry-After: 2 让重试文案在界面上停留得久一点，便于断言
    return { kind: 'http', status: 429, body: '{"error":{"code":"1302","message":"rate limited"}}', retryAfter: '2' }
  }
  if (scenario.steps && scenario.steps.length > 0) {
    kind = scenario.steps.shift()
  }
  if (name === 'truncated' && kind === 'code') kind = 'truncated-code'
  return { kind: 'sse', ...contentFor(kind) }
}

// ---------- HTTP 服务 ----------

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders })
  res.end(body)
}

function sendSse(res, content, finish) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  const chunks = []
  for (let i = 0; i < content.length; i += 120) chunks.push(content.slice(i, i + 120))
  let i = 0
  const timer = setInterval(() => {
    if (i < chunks.length) {
      const piece = JSON.stringify({ choices: [{ index: 0, delta: { content: chunks[i] } }] })
      res.write(`data: ${piece}\n\n`)
      i += 1
      return
    }
    clearInterval(timer)
    const last = JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })
    res.write(`data: ${last}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }, 12)
  res.on('close', () => clearInterval(timer))
}

const server = http.createServer((req, res) => {
  const url = req.url || ''
  if (req.method === 'GET' && (url === '/health' || url === '/healthz')) {
    sendJson(res, 200, '{"ok":true}')
    return
  }
  if (req.method === 'GET' && url === '/__stats') {
    sendJson(res, 200, JSON.stringify({ ...stats, scenario: scenario.name }))
    return
  }
  if (req.method === 'POST' && url === '/__scenario') {
    let raw = ''
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}')
        const name = typeof body.name === 'string' ? body.name : ''
        if (!['ok', 'rate-limit', 'key-invalid', 'truncated', 'slow', 'react'].includes(name)) {
          sendJson(res, 400, '{"error":"unknown scenario"}')
          return
        }
        resetCounters(name)
        if (Array.isArray(body.steps)) scenario.steps = body.steps.map(String)
        sendJson(res, 200, JSON.stringify({ ok: true, scenario: scenario.name }))
      } catch {
        sendJson(res, 400, '{"error":"bad json"}')
      }
    })
    return
  }
  if (req.method === 'POST' && (url === '/v4/chat/completions' || url.endsWith('/chat/completions'))) {
    stats.calls += 1
    let raw = ''
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw || '{}')
      } catch {
        body = {}
      }
      const plan = respondPlan(body)
      if (plan.kind === 'http') {
        if (plan.status === 429) stats.rateLimited += 1
        if (plan.status === 401) stats.unauthorized += 1
        const headers = plan.retryAfter ? { 'Retry-After': plan.retryAfter } : {}
        sendJson(res, plan.status, plan.body, headers)
        return
      }
      if (plan.finish === 'length') stats.truncated += 1
      const wantsStream = body.stream === true
      if (wantsStream) {
        sendSse(res, plan.content, plan.finish)
      } else {
        sendJson(
          res,
          200,
          JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: plan.content }, finish_reason: plan.finish }] }),
        )
      }
    })
    return
  }
  if (req.method === 'POST' && url.startsWith('/__slow')) {
    // 挂起不回：用来测单次调用超时（可选场景）
    req.on('close', () => {
      try {
        res.destroy()
      } catch {
        // 连接已断，忽略
      }
    })
    return
  }
  sendJson(res, 404, '{"error":"not found"}')
})

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`fake upstream listening on http://127.0.0.1:${PORT}\n`)
})
