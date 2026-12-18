// 职责：导出组装器——原始生成物 + 数据快照拼成一个离线可用的自包含单文件。
// 决策：export PRD §2.1、技术设计 §4.1；桥与运行时同名同异步语义（ADR-0017）；localStorage 直用的快照引导（ADR-0030）。
// 与 Atoms 的取舍：竞品走发布 / 分享的在线交付路线；我们交付无账号也能带走的文件。
export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 60) : 'project'
}

export function assembleExportHtml(artifactHtml: string, data: Record<string, string>): string {
  // 每个导出文件一个命名空间：file:// 下多个导出文件共用 localStorage，键前缀隔离开
  const ns = `atoms-${Math.random().toString(36).slice(2, 10)}:`
  // < 转义成 \u003c，杜绝数据里的 </script> 截断注入块
  const payload = JSON.stringify(data).replace(/</g, '\\u003c')
  const shim = `<script>(function(){var NS=${JSON.stringify(ns)};var SEED;try{SEED=JSON.parse(${JSON.stringify(
    payload,
  )});}catch(e){SEED={};}try{for(var k in SEED){if(localStorage.getItem(NS+k)===null)localStorage.setItem(NS+k,SEED[k]);}}catch(e){}try{for(var k in SEED){if(localStorage.getItem(k)===null)localStorage.setItem(k,SEED[k]);}}catch(e){}function call(op,key,value){try{if(op==='get')return Promise.resolve(localStorage.getItem(NS+key));if(op==='set'){localStorage.setItem(NS+key,String(value));return Promise.resolve(true);}if(op==='del'){localStorage.removeItem(NS+key);return Promise.resolve(true);}}catch(e){return Promise.reject(e);}return Promise.resolve(null);}window.atoms={mode:'export',get:function(key){return call('get',key== null?'':String(key));},set:function(key,value){return call('set',key== null?'':String(key),value== null?'':String(value));},remove:function(key){return call('del',key== null?'':String(key));}};})();</script>`
  const idx = artifactHtml.indexOf('</head>')
  if (idx === -1) return shim + artifactHtml
  return artifactHtml.slice(0, idx) + shim + artifactHtml.slice(idx)
}
