// 职责：向生成物 HTML 注入一段纯浏览器运行时——存储桥（window.atoms）与行为层验证驱动。
// 对应的决策：ADR-0005（单进程与本地存储，数据经父页面落库）、ADR-0008（流水线固定，沙箱只执行动作）。
// 与 Atoms 的取舍：生成物是单文件、无云端后端；执行只在浏览器的沙箱 iframe 里，服务端只做字符串拼接。

/**
 * 注入的浏览器运行时（ES2018，无构建、无依赖）。
 * 约束：源码里不得出现 "</script>" 字样（它会被原样塞进 <script> 标签），
 * 也不得使用模板字符串（写成 TS 模板字面量，内部一律用字符串拼接）。
 * 读取 window.__ATOMS_BOOT__（由 injectRuntime 注入的引导行）获得 projectId / ref / mode。
 */
export const RUNTIME_SOURCE = `(function () {
  'use strict';
  var boot = window.__ATOMS_BOOT__ || {};
  var MODE = boot.mode === 'verify' ? 'verify' : 'preview';
  var SCOPE = MODE === 'verify' ? 'verify' : 'app';
  var IN_IFRAME = false;
  try { IN_IFRAME = window.parent !== window; } catch (e) { IN_IFRAME = false; }
  var seq = 0;
  var pending = {};
  var errors = [];
  var running = false;

  function post(msg) {
    if (!IN_IFRAME) return;
    try { window.parent.postMessage(msg, '*'); } catch (e) { /* 父页面不可达时忽略 */ }
  }

  function addError(text) {
    if (typeof text !== 'string') text = String(text);
    if (text.length > 300) text = text.slice(0, 300);
    if (errors.length >= 100) return;
    errors.push(text);
  }

  // 存取桥：发请求给父页面，等 value / saved 回复；10 秒没有回复就拒绝。
  function call(op, key, value) {
    if (!IN_IFRAME) {
      if (op === 'get') return Promise.resolve(null);
      return Promise.reject(new Error('不在预览环境里运行，无法存取数据'));
    }
    return new Promise(function (resolve, reject) {
      seq += 1;
      var id = seq;
      pending[id] = { resolve: resolve, reject: reject };
      post({ atoms: op, id: id, key: key, value: value, scope: SCOPE });
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error('存取数据超时：10 秒内没有收到父页面的回复'));
        }
      }, 10000);
    });
  }

  window.atoms = {
    mode: MODE,
    get: function (key) { return call('get', key == null ? '' : String(key)); },
    set: function (key, value) { return call('set', key == null ? '' : String(key), value == null ? '' : String(value)); },
    remove: function (key) { return call('del', key == null ? '' : String(key)); }
  };

  // localStorage 垫片（ADR-0030）：沙箱没有同源，原生 localStorage 访问即抛错；生成物就写标准 API，
  // 平台垫实现——读走注入的快照（同步），写更新内存并异步经存储桥落库（按项目、按验证前缀隔离）。
  var lsData = {};
  var snap = window.__ATOMS_DATA__;
  if (snap && typeof snap === 'object') {
    for (var sk in snap) {
      if (Object.prototype.hasOwnProperty.call(snap, sk) && typeof snap[sk] === 'string') lsData[sk] = snap[sk];
    }
  }
  // 同一个键的写要串行：垫片一次只让一个写在路上，没上路的写合并成最新一条。
  // 否则连点三次是三个并发 PUT，同键并发写没有顺序保证，旧值可能最后落库，
  // 表现为「刷新后仍是 3」偶发不通过（冷启动时最容易复现）。
  var lsQueue = {};   // key -> { op: 'set'|'del', value: string }，只留最新一条
  var lsBusy = {};    // key -> 该键是否有一个写正在路上
  function lsFlush(op, key, value) {
    lsQueue[key] = { op: op, value: value };
    lsDrain(key);
  }
  function lsDrain(key) {
    if (lsBusy[key]) return;
    var job = lsQueue[key];
    if (!job) return;
    delete lsQueue[key];
    lsBusy[key] = true;
    call(job.op, key, job.value).then(function () {
      lsBusy[key] = false;
      lsDrain(key);
    }, function (err) {
      lsBusy[key] = false;
      addError('保存数据没有成功：' + (err && err.message ? err.message : String(err)));
      lsDrain(key);
    });
  }
  var lsShim = {
    get length() { return Object.keys(lsData).length; },
    clear: function () {
      var keys = Object.keys(lsData);
      for (var i = 0; i < keys.length; i++) {
        delete lsData[keys[i]];
        lsFlush('del', keys[i]);
      }
    },
    getItem: function (k) {
      k = k == null ? '' : String(k);
      return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null;
    },
    key: function (i) {
      var keys = Object.keys(lsData);
      i = Number(i);
      return i >= 0 && i < keys.length ? keys[i] : null;
    },
    removeItem: function (k) {
      k = k == null ? '' : String(k);
      if (Object.prototype.hasOwnProperty.call(lsData, k)) delete lsData[k];
      lsFlush('del', k);
    },
    setItem: function (k, v) {
      k = k == null ? '' : String(k);
      lsData[k] = v == null ? '' : String(v);
      lsFlush('set', k, lsData[k]);
    }
  };
  try {
    Object.defineProperty(window, 'localStorage', { configurable: false, enumerable: true, value: lsShim });
  } catch (e) { /* 极老的环境定义不了就算了，window.atoms 仍可用 */ }

  // 捕获脚本报错（error 与 unhandledrejection），累计进 errors，随下一轮 result 一并回报。
  window.addEventListener('error', function (e) {
    var msg = e && e.message ? e.message : String(e);
    if (e && e.filename) msg = msg + ' (' + e.filename + ':' + (e.lineno || 0) + ')';
    addError(msg);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    var msg;
    try { msg = r && r.message ? r.message : String(r); } catch (err) { msg = '未知的 Promise 拒绝'; }
    addError('未处理的 Promise 拒绝：' + msg);
  });

  function announceReady() { post({ atoms: 'ready' }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announceReady);
  else announceReady();

  function needSelector(selector) {
    if (typeof selector !== 'string' || selector === '') throw new Error('步骤缺少 selector');
    return selector;
  }

  // 单次检查期望；返回 null 表示通过，否则返回一句中文的错误描述。
  // 给了 text 时，count / minCount 数的是"包含这段文字的元素"（模型写"任务B 出现 0 次"表达"不显示"，实测 2026-12-17）；
  // 没给 text 时数的是匹配选择器的元素总数。
  function checkExpect(step) {
    var selector = needSelector(step.selector);
    var els = document.querySelectorAll(selector);
    var hasText = step.text != null;
    var text = hasText ? String(step.text) : '';
    var matched = [];
    for (var i = 0; i < els.length; i++) {
      if (!hasText) break;
      var t = els[i].textContent;
      if (typeof t === 'string' && t.indexOf(text) !== -1) matched.push(els[i]);
    }
    var count = hasText ? matched.length : els.length;
    var unit = hasText ? '个包含"' + text + '"的 ' : '个 ';
    if (step.count != null && count !== step.count) {
      return '期望 ' + step.count + ' ' + unit + selector + '，实际 ' + count + ' 个';
    }
    if (step.minCount != null && count < step.minCount) {
      return '期望至少 ' + step.minCount + ' ' + unit + selector + '，实际 ' + count + ' 个';
    }
    if (step.count == null && step.minCount == null && count === 0) {
      return hasText && els.length > 0 ? selector + ' 里没有找到文字"' + text + '"' : '找不到元素 ' + selector;
    }
    return null;
  }

  // 期望最多等多久：应用常在保存或读取数据（经父页面走一次接口）之后才更新界面，刷新后的恢复也是异步的；
  // 给 5 秒，慢网络或机器负载高时不会把正确的应用判成不通过。每 100 毫秒轮询一次。
  var EXPECT_WAIT_MS = 5000;
  function waitExpect(step) {
    return new Promise(function (resolve, reject) {
      // 截止按墙钟不按跳数：后台标签页里计时器被节流到约一秒一跳，按跳数计数会把
      // 5 秒的等待实际拖到约 50 秒（2026-12-18 实测：2048 案例的"验证动作 60 秒内没有返回结果"假阴性）
      var deadline = Date.now() + EXPECT_WAIT_MS;
      function tick() {
        var problem = null;
        try { problem = checkExpect(step); } catch (err) { problem = err && err.message ? err.message : String(err); }
        if (!problem) { resolve(null); return; }
        if (Date.now() >= deadline) { reject(new Error(problem)); return; }
        setTimeout(tick, 100);
      }
      tick();
    });
  }

  var KEY_CODES = { Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ' ': 'Space', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight' };

  function keyCodeOf(key) {
    if (KEY_CODES[key]) return KEY_CODES[key];
    if (/^[a-z]$/i.test(key)) return 'Key' + key.toUpperCase();
    if (/^[0-9]$/.test(key)) return 'Digit' + key;
    return 'Key' + key.charAt(0).toUpperCase() + key.slice(1);
  }

  function fail(message) { return Promise.reject(new Error(message)); }

  // 动作之前先等目标元素出现（最多 3 秒，每 100 毫秒查一次）：生成的应用常在读取数据之后才渲染出控件，
  // 立刻就找会把"还没渲染"误判成"找不到元素"。
  var ELEMENT_WAIT_MS = 3000;
  function waitForElement(selector) {
    return new Promise(function (resolve, reject) {
      // 同 waitExpect：墙钟截止，不随计时器节流放大
      var deadline = Date.now() + ELEMENT_WAIT_MS;
      function tick() {
        var el = null;
        try { el = document.querySelector(selector); } catch (err) { reject(new Error('选择器无效 ' + selector)); return; }
        if (el) { resolve(el); return; }
        if (Date.now() >= deadline) { reject(new Error('找不到元素 ' + selector)); return; }
        setTimeout(tick, 100);
      }
      tick();
    });
  }

  function pressKey(target, key) {
    var name = key == null ? '' : String(key);
    var code = keyCodeOf(name);
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: code, bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keyup', { key: name, code: code, bubbles: true }));
  }

  function runOne(step) {
    if (!step || typeof step !== 'object') return fail('步骤无效');
    var type = step.type;
    if (type === 'type') {
      var selector = needSelector(step.selector);
      return waitForElement(selector).then(function (el) {
        var isInput = typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement;
        var isArea = typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement;
        if (!isInput && !isArea) throw new Error('元素不是文本输入控件 ' + selector);
        // 用原型上的 value setter 设值，框架才能感知输入；再补 input 与 change 事件。
        var proto = isArea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (!desc || typeof desc.set !== 'function') throw new Error('无法给元素设值 ' + selector);
        desc.set.call(el, step.value == null ? '' : String(step.value));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return null;
      });
    }
    if (type === 'click') {
      var selector2 = needSelector(step.selector);
      return waitForElement(selector2).then(function (found) {
        found.click();
        return null;
      });
    }
    if (type === 'press') {
      if (typeof step.selector === 'string' && step.selector !== '') {
        return waitForElement(step.selector).then(function (target) {
          pressKey(target, step.key);
          return null;
        });
      }
      var target = document.body || document.documentElement;
      if (!target) return fail('找不到元素 ' + step.selector);
      pressKey(target, step.key);
      return Promise.resolve(null);
    }
    if (type === 'expect') return waitExpect(step);
    if (type === 'wait') {
      var ms = Number(step.ms);
      if (!isFinite(ms) || ms < 0) ms = 0;
      if (ms > 3000) ms = 3000;
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }
    return fail('未知的步骤类型 ' + String(type));
  }

  // 动作与动作之间给界面留出提交时间：React 这类框架把状态更新排进任务队列，背靠背执行时
  // 下一步的点击可能读到上一步输入提交前的旧闭包（2026-12-18 实测：三连"输入+添加"只落地
  // 一条，持久化验证项因此误报不通过）。50 毫秒够一次普通提交；后台标签页里计时器被节流到
  // 约一秒，十来步的动作也远在 60 秒的动作上限之内。
  var STEP_SETTLE_MS = 50;
  function breath() { return new Promise(function (resolve) { setTimeout(resolve, STEP_SETTLE_MS); }); }

  // 按顺序执行一组动作；任何一步失败立即停止。回复后清空这一轮累计的脚本报错。
  async function runAll(id, steps) {
    if (running) {
      post({ atoms: 'result', id: id, ok: false, error: '上一轮验证还没执行完', errors: [] });
      return;
    }
    running = true;
    var ok = true;
    var error = null;
    try {
      if (!Array.isArray(steps)) throw new Error('steps 不是数组');
      for (var i = 0; i < steps.length; i++) {
        await runOne(steps[i]);
        await breath();
      }
    } catch (e) {
      ok = false;
      error = e && e.message ? e.message : String(e);
    }
    var round = errors.slice();
    errors.length = 0;
    running = false;
    post({ atoms: 'result', id: id, ok: ok, error: error, errors: round });
  }

  window.addEventListener('message', function (ev) {
    var data = ev.data;
    if (!data || typeof data !== 'object') return;
    var kind = data.atoms;
    if (kind === 'value' || kind === 'saved') {
      var waiter = data.id != null ? pending[data.id] : null;
      if (!waiter) return;
      delete pending[data.id];
      if (kind === 'value') {
        if (data.error) waiter.reject(new Error(String(data.error)));
        else waiter.resolve(data.value == null ? null : data.value);
      } else if (data.ok) {
        waiter.resolve(true);
      } else {
        waiter.reject(new Error(data.error ? String(data.error) : '写入数据没有成功'));
      }
      return;
    }
    if (kind === 'run') {
      if (IN_IFRAME && ev.source !== window.parent) return;
      runAll(data.id, data.steps);
    }
  });
})();
`

/** 注入时放进 <script> 开头的引导行：给运行时带上上下文与数据快照。`<` 转义，防止值里出现闭合标签。 */
function bootLine(opts: { projectId: string; ref: string; mode: 'preview' | 'verify'; snapshot?: Record<string, string> }): string {
  const json = JSON.stringify({ projectId: opts.projectId, ref: opts.ref, mode: opts.mode }).replace(/</g, '\\u003c')
  const snap = JSON.stringify(opts.snapshot ?? {}).replace(/</g, '\\u003c')
  return `window.__ATOMS_BOOT__=${json};\nwindow.__ATOMS_DATA__=${snap};\n`
}

/**
 * 把运行时插进生成物 HTML：优先插在 </head> 之前（在正文脚本之前执行）；
 * 没有 </head> 就插在 <html …> 开始标签之后；连 <html> 都没有就放在最前面。
 * 除插入点外，原文一字不动。snapshot 是 localStorage 垫片的启动数据（ADR-0030）。
 */
export function injectRuntime(
  html: string,
  opts: { projectId: string; ref: string; mode: 'preview' | 'verify'; snapshot?: Record<string, string> },
): string {
  const block = '<script>' + bootLine(opts) + RUNTIME_SOURCE + '</script>'
  const headClose = /<\/head\s*>/i.exec(html)
  if (headClose) {
    const idx = headClose.index
    return html.slice(0, idx) + block + html.slice(idx)
  }
  const htmlOpen = /<html[^>]*>/i.exec(html)
  if (htmlOpen) {
    const idx = htmlOpen.index + htmlOpen[0].length
    return html.slice(0, idx) + block + html.slice(idx)
  }
  return block + html
}
