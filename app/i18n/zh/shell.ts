// 界面外壳的文案（中文）：首页、顶栏、预览区、覆盖层与接口错误。
// 文案逐字取自《界面设计》§9 与《限量、限流与演示数据》§3、§6；带 * 的条目文档没有给英文对应句，英文是按同一句式补写的。
export default {
  // 首页
  'home.title': '一句话交办，全程有交代',
  'home.subtitle': '你出想法，智能体来办；所见即所得，改到你满意。',
  'home.placeholder': '描述你想要的应用…',
  'home.send': '发送',
  'home.optPlanDesc': '先出一份计划，你批准后才动手',
  'home.optRaceDesc': '并行两份并排比较，你选一份；同勾先计划时赛的是两份计划',
  'home.optNoneHint': '两个都不勾，就是直接做',
  'home.comboPlan': '先出计划，你批准后再做',
  'home.comboRace': '直接两路赛马，选更好的一路',
  'home.comboPlanRace': '计划赛马：先比两份计划，再定怎么实施',
  'home.modeLabelBuild': '直接做',
  'home.modeLabelPlan': '先计划',
  'home.modeLabelRace': '赛马',
  'home.modeLabelPlanRace': '计划赛马',
  'home.recentCollapse': '收起',
  'home.recentExpand': '展开',
  'home.archivedSection': '已归档',
  'home.archive': '归档',
  'home.unarchive': '取消归档',
  'home.delete': '删除',
  'home.deleteTitle': '删除这个项目？',
  'home.deleteBody': '对话、版本与草稿会一并删除，删除后无法恢复。',
  'home.deleteConfirm': '删除',
  'home.cancel': '取消',
  'home.manageError': '操作没有成功。',
  'home.tryExamples': '试试示例',
  'home.recent': '最近的项目',
  'home.recentEmpty': '还没有项目。从上面开始。',
  'home.recentError': '最近的项目没有加载出来。',
  'home.retry': '重试',
  'home.charLimit': '已经到字数上限。',

  // 顶栏与标记
  'shell.home': '首页',
  'shell.versions': '版本',
  'shell.preset': '预置示例',
  'shell.demo': '演示',
  'shell.demoData': '演示数据',
  'shell.previewTitle': '生成物的预览',

  // 模型状态与演示横幅（《限量、限流与演示数据》§6）
  'shell.modelReady': '模型：可用',
  'shell.modelChecking': '模型：正在检测',
  'shell.modelDemo': '模型：不可用 · 演示模式',
  'shell.banner.noKey': '演示模式：服务端没有配置模型 Key。',
  'shell.banner.keyInvalid': '演示模式：模型 Key 无效。',
  'shell.banner.quota': '演示模式：模型额度已用完。',
  'shell.banner.upstream': '演示模式：模型服务暂时不可用。',
  'shell.banner.tail': '接下来的生成使用内置的示例，流程与真实生成相同，内容带“演示”标记。',
  'shell.demoContentNote': '这个项目里有由内置演示数据生成的内容，都带“演示”标记。', // *

  // 连接与运行状态
  'shell.connectionLost': '连接中断，正在重新连接…',
  'shell.reconnecting': '正在重新连接', // *
  'shell.waitQuestion': '等待你回答一个问题',
  'shell.waitApproval': '等待你批准计划', // *
  'shell.waitQuestionFirst': '先回答上面的问题',
  'shell.waitApprovalFirst': '先批准或拒绝这份计划',
  'shell.verifyWait': '行为层验证在打开着的页面里执行，请保持页面打开',
  'shell.raceRacing': '赛马进行中',
  'shell.raceChoosing': '赛马已结束 · 请选择一个方案',
  'shell.raceNonePassed': '赛马已结束 · 两路都没有通过', // *

  // 输入区上方的等待说明（《限量、限流与演示数据》§3）
  'shell.retry': '重试中（第 {n}/{max} 次，{s} 秒后）',
  'shell.modelWait': '等待模型（已等待 {s} 秒，上限 {max} 秒）',
  'shell.queueWait': '排队中（前面还有 {n} 个）',

  // 预览区
  'shell.previewEmpty': '版本出现后，这里就是预览。',
  'shell.previewLoading': '正在加载 Version {n}',
  'shell.reload': '刷新',
  'shell.draftPreview': '草稿预览 · 没有通过检查，不是版本',
  'shell.backToCurrent': '返回当前版本',
  'shell.viewingVersion': '正在查看 Version {n}',
  'shell.backToLatest': '回到最新',
  'shell.current': '当前',
  'shell.restoredFrom': '恢复自 Version {n}',
  'shell.restore': '恢复到此版',
  'shell.restoreTitle': '恢复到这个版本？',
  'shell.restoreBody': '会把 Version {n} 的内容复制为新的当前版本，历史版本都保留。',
  'shell.restoreBusy': '生成进行中，结束后可恢复。',
  'shell.export': '导出',
  'shell.exportTitle': '导出这一版？',
  'shell.exportBodyReact': '会把这一版的 React 工程和当前数据打包下载：zip 解开后 npm install 即跑；数据是此刻的快照。',
  'shell.exportBodyHtml': '会把这一版的应用和当前数据打包下载：单文件应用是离线可用的 HTML；数据是此刻的快照。',
  'shell.error.restoreBusy': '生成进行中，结束后可恢复。',

  // 覆盖层
  'overlay.cancel': '取消',
  'overlay.confirm': '确认',
  'overlay.close': '关闭',

  // 时间（版本列表）
  'shell.time.justNow': '刚刚',
  'shell.time.minutesAgo': '{n} 分钟前',

  // 接口错误（《限量、限流与演示数据》§2；错误必须带下一步）
  'shell.error.rateLimited': '发起太频繁，请 {minutes} 分钟后再试。',
  'shell.error.messageTooLong': '已经超过 {max} 字的上限。', // *
  'shell.error.queueFull': '队列已满。先删除一条排队消息。',
  'shell.error.storageFull': '存储空间已满，不能开始新的生成。已有的项目照常可用。', // *
  'shell.error.notFound': '找不到这个项目。回到首页看看最近的项目。',
  'shell.error.badRequest': '请求无效，请修改后重试。', // *
  'shell.error.conflict': '状态已经变化，这一步不用再做了。', // *
  'shell.error.internal': '服务端出错了，请稍后重试。', // *
  'shell.error.network': '连不上服务，请检查网络后重试。', // *
  'shell.error.sendFailed': '这条消息没有发出去。输入内容还在，可以直接再发一次。', // *
}
