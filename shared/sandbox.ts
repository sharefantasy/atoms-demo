// 生成物的沙箱权限（不变量 3）：预览的 iframe 与取生成物的响应头共用同一份，改一处就都改（ADR-0019）。
// allow-scripts：脚本可运行。allow-forms：表单可以提交——模型最自然的写法是 <form> 加 submit 事件，
// 不放行时"添加"一类按钮完全失效（2026-12-17 在 Chrome 里实测）。
// 不放行的仍然不放行：同源（allow-same-origin）、顶层跳转（allow-top-navigation）、弹窗（allow-popups）。
export const SANDBOX_PERMISSIONS = 'allow-scripts allow-forms'
