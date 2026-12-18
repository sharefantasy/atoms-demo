// 职责：无头验证沙箱的宿主页——与客户端同构的 iframe 结构，转发 run/result 与存储桥（ADR-0032）。
// 决策：ADR-0032；沙箱内部消费同一份注入运行时与 localStorage 垫片（ADR-0030/0031），此处只做转发。
// 与 Atoms 的取舍：竞品没有等价的受控验证宿主；我们把判罚环境做成与预览同引擎的进程内页面。
// 约束同 RUNTIME_SOURCE：不得出现闭合 script 标签字样，内部一律字符串拼接。

export const VERIFY_HOST_PAGE = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>verify-host</title></head>
<body style="margin:0;background:#fff">
<iframe id="f" src="/artifact.html" style="width:1024px;height:768px;border:0"></iframe>
<script>
(function () {
  'use strict';
  var iframe = document.getElementById('f');
  window.__atomsReady = false;
  window.addEventListener('message', function (ev) {
    if (ev.source !== iframe.contentWindow) return;
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || typeof msg.atoms !== 'string') return;
    if (msg.atoms === 'ready') { window.__atomsReady = true; return; }
    if (msg.atoms === 'result') { void window.__hostRpc({ kind: 'result', msg: msg }); return; }
    if (msg.atoms === 'get' || msg.atoms === 'set' || msg.atoms === 'del') {
      void window.__hostRpc({ kind: 'storage', msg: msg }).then(function (rep) {
        if (rep) iframe.contentWindow.postMessage(rep, '*');
      }, function () { /* 桥挂了就让沙箱按 10 秒超时自处 */ });
    }
  });
  window.__atomsRun = function (steps) {
    var id = (window.__atomsSeq = (window.__atomsSeq || 0) + 1);
    iframe.contentWindow.postMessage({ atoms: 'run', id: id, steps: steps }, '*');
    return id;
  };
  window.__atomsReload = function () {
    window.__atomsReady = false;
    iframe.src = '/artifact.html?_t=' + Date.now();
  };
})();
</script>
</body>
</html>`
