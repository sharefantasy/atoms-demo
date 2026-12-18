// 职责：演示模式的三条场景记录（待办清单、番茄计时器、习惯打卡）与匹配函数；规格、问题、计划、
// 过程卡片、验证项、内置修改与赛马变体都来自这里，供八步流水线按同一条流程回放。
// 对应决策：ADR-0013（模型不可用时降级到演示数据）；场景清单见 docs/design/limits-and-demo-data.md §5.3。
// 与 Atoms 的取舍：Atoms 没有公开的降级数据形态；这里用预先想好的记录走真实的检查与验证，而不是伪造结果。
// expected.artifactSha256 是对生成物（及补丁后产物）的 UTF-8 sha256，写成常量；
// tests/unit/scenarios.test.ts 会用真实的构建层检查与补丁模块逐条核对，改了生成物而没重算摘要会被测试拦下。
import type {
  CriterionCheck,
  Disposition,
  Language,
  PlanData,
  ReportData,
  SpecData,
  VerificationPlan,
  VerificationResult,
} from '../../../shared/types/platform'
import type { PerspectiveRole } from '../../../shared/team'
import { todoReactFiles, todoReactRaceFiles } from './artifacts/todo'
import { pomodoroReactFiles } from './artifacts/pomodoro'
import { habitReactFiles } from './artifacts/habit'

export type L<T> = { zh: T; en: T }

export interface ExpectedResult {
  artifactSha256: string
  verification: { rendered: boolean; errors: string[]; results: VerificationResult[] }
}

export interface ScenarioPatch {
  id: string
  match: string[]
  changeSpec: L<{ summary: string; changes: string[] }>
  criteria: string[]
  verification: VerificationPlan
  patch: { find: string; replace: string }[]
  /** 编辑赛马第二路的变体补丁（ADR-0028）；没有就两路相同。 */
  racePatch?: { find: string; replace: string }[]
  report: L<ReportData>
  expected: ExpectedResult
}

/** 第 2 步的研讨记录（ADR-0023）：简报、名单上每一位的意见、主助手的汇总。内容要与同一条场景的规格对得上。 */
export interface TeamRecord {
  brief: string
  roles: PerspectiveRole[]
  perspectives: Partial<Record<PerspectiveRole, { point: string; note: string }>>
  assembly: { summary: string; dispositions: Disposition[] }
}

export interface Scenario {
  id: string
  example: L<string>
  match: string[]
  spec: L<SpecData>
  team: L<TeamRecord>
  question: L<{ question: string; options: { id: string; label: string }[] }>
  plan: L<PlanData>
  buildSteps: L<{ title: string; detail: string; items: string[] }[]>
  verification: VerificationPlan
  files: Record<string, string>
  /** react 多文件工程（ADR-0031）：files 是文件映射，演示大脑序列化成清单存库；三条场景都是 react 工程，单文件形态已下线。 */
  react?: boolean
  report: L<ReportData>
  expected: ExpectedResult
  patches: ScenarioPatch[]
  race?: {
    files: Record<string, string>
    plan: L<PlanData>
    buildSteps: L<{ title: string; detail: string; items: string[] }[]>
    report: L<ReportData>
  }
}

function expectedOf(artifactSha256: string, plan: VerificationPlan): ExpectedResult {
  return {
    artifactSha256,
    verification: {
      rendered: true,
      errors: [],
      results: plan.checks.map(
        (c): VerificationResult => ({ criterion: c.criterion, kind: c.kind, passed: true, error: '' }),
      ),
    },
  }
}

// ---------- 待办清单 ----------
// 验证项逐条独立执行（ADR-0018）：每条开始前页面重新加载、数据清空，所以每条都自己准备数据、按自己准备的数量写断言。

const todoVerification: VerificationPlan = {
  checks: [
    {
      criterion: '添加一个任务后，列表里出现它',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '买牛奶' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'expect', selector: '[data-test=task]', count: 1 },
        { type: 'expect', selector: '[data-test=task]', text: '买牛奶' },
      ],
    },
    {
      criterion: '勾选任务后标记为已完成',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '写周报' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'click', selector: '[data-test=toggle]' },
        { type: 'expect', selector: '[data-test=toggle]', text: '✓' },
      ],
    },
    {
      criterion: '删除任务后，它从列表里消失',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '删我吧' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'expect', selector: '[data-test=task]', count: 1 },
        { type: 'click', selector: '[data-test=delete]' },
        { type: 'expect', selector: '[data-test=task]', count: 0 },
      ],
    },
    {
      criterion: '刷新后任务还在',
      kind: 'persistence',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '买水果' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
      ],
      after: [
        { type: 'expect', selector: '[data-test=task]', count: 1 },
        { type: 'expect', selector: '[data-test=task]', text: '买水果' },
      ],
    },
  ]
}

// 新任务插在最前面，所以先加"写周报"并勾选它，再加另外两条
const todoFilterCheck: CriterionCheck = {
  criterion: '筛选：点"未完成"只显示没勾选的任务，点"已完成"只显示勾选过的，点"全部"恢复完整列表',
  kind: 'interaction',
  steps: [
    { type: 'type', selector: '[data-test=input]', value: '写周报' },
    { type: 'press', selector: '[data-test=input]', key: 'Enter' },
    { type: 'click', selector: '[data-test=toggle]' },
    { type: 'type', selector: '[data-test=input]', value: '买牛奶' },
    { type: 'press', selector: '[data-test=input]', key: 'Enter' },
    { type: 'type', selector: '[data-test=input]', value: '删我吧' },
    { type: 'press', selector: '[data-test=input]', key: 'Enter' },
    { type: 'expect', selector: '[data-test=task]', count: 3 },
    { type: 'click', selector: '[data-test=filter-done]' },
    { type: 'expect', selector: '[data-test=task]', count: 1 },
    { type: 'expect', selector: '[data-test=task]', text: '写周报' },
    { type: 'click', selector: '[data-test=filter-active]' },
    { type: 'expect', selector: '[data-test=task]', count: 2 },
    { type: 'click', selector: '[data-test=filter-all]' },
    { type: 'expect', selector: '[data-test=task]', count: 3 },
  ],
}

const todoFilterPatchList: { path: string; find: string; replace: string }[] = [
  {
    // App.jsx：加筛选状态
    path: 'src/App.jsx',
    find: "  const [text, setText] = useState('');",
    replace: [
      "  const [text, setText] = useState('');",
      "  const [filter, setFilter] = useState('all');",
    ].join('\n'),
  },
  {
    // App.jsx：列表上方加一排筛选按钮
    path: 'src/App.jsx',
    find: '      <ul className="list" id="list">',
    replace: [
      '      <div className="filters" id="filters">',
      "        <button className={filter === 'all' ? 'chip on' : 'chip'} data-test=\"filter-all\" type=\"button\" onClick={() => setFilter('all')}>{lang === 'zh' ? '全部' : 'All'}</button>",
      "        <button className={filter === 'active' ? 'chip on' : 'chip'} data-test=\"filter-active\" type=\"button\" onClick={() => setFilter('active')}>{lang === 'zh' ? '未完成' : 'Active'}</button>",
      "        <button className={filter === 'done' ? 'chip on' : 'chip'} data-test=\"filter-done\" type=\"button\" onClick={() => setFilter('done')}>{lang === 'zh' ? '已完成' : 'Done'}</button>",
      '      </div>',
      '      <ul className="list" id="list">',
    ].join('\n'),
  },
  {
    // App.jsx：渲染按筛选走；当前档没有任务时给一句说明
    path: 'src/App.jsx',
    find: [
      '        {items.length === 0 && <li className="empty">{T(\'empty\')}</li>}',
      '        {items.map((t) => (',
    ].join('\n'),
    replace: [
      '        {(() => {',
      "          const visible = items.filter((t) => filter === 'all' || (filter === 'active' ? !t.done : t.done));",
      "          return <>",
      "            {visible.length === 0 && <li className=\"empty\">{items.length === 0 ? T('empty') : (lang === 'zh' ? '这一档里没有任务' : 'Nothing in this view')}</li>}",
      "            {visible.map((t) => (",
    ].join('\n'),
  },
  {
    // App.jsx：收尾括号跟上一步的展开配套
    path: 'src/App.jsx',
    find: [
      '            onDelete={() => commit(items.filter((x) => x.id !== t.id))} />',
      '        ))}',
    ].join('\n'),
    replace: [
      '              onDelete={() => commit(items.filter((x) => x.id !== t.id))} />',
      '            ))}',
      '          </>;',
      '        })()}',
    ].join('\n'),
  },
  {
    // styles.css：筛选按钮一排的样式
    path: 'src/styles.css',
    find: '.row button { padding: 10px 16px; border-radius: 8px; border: none; background: #5b5bd6; color: #fff; font-size: 15px; cursor: pointer; }',
    replace: [
      '.row button { padding: 10px 16px; border-radius: 8px; border: none; background: #5b5bd6; color: #fff; font-size: 15px; cursor: pointer; }',
      '.filters { display: flex; gap: 8px; margin-bottom: 12px; }',
      '.filters .chip { padding: 6px 14px; border-radius: 999px; border: 1px solid #3f3f48; background: transparent; color: #a1a1aa; cursor: pointer; font-size: 13px; }',
      '.filters .chip.on { border-color: #5b5bd6; color: #e8e8ea; background: rgba(91, 91, 214, 0.15); }',
    ].join('\n'),
  },
]

const todoFilterRacePatchList: { path: string; find: string; replace: string }[] = todoFilterPatchList.map((entry) =>
  entry.replace.includes('这一档里没有任务')
    ? { ...entry, replace: entry.replace.replace('这一档里没有任务', '这一档是空的') }
    : entry,
)

const todoFilterVerification: VerificationPlan = { checks: [...todoVerification.checks, todoFilterCheck] }

const todoFilterPatch: ScenarioPatch = {
  id: 'todo-filter',
  match: ['筛选', '只看', '过滤', 'filter'],
  changeSpec: {
    zh: {
      summary: '在待办清单里加一个筛选：全部、未完成、已完成。',
      changes: ['列表上方加一排筛选按钮', '任务按当前筛选显示；当前档没有任务时显示一句说明', '其余行为不变'],
    },
    en: {
      summary: 'Add a filter to the todo list: all, active, done.',
      changes: ['A row of filter buttons above the list', 'Tasks render by the current filter, with a hint when a view is empty', 'Everything else stays the same'],
    },
  },
  criteria: [todoFilterCheck.criterion],
  verification: todoFilterVerification,
  patch: todoFilterPatchList,
  racePatch: todoFilterRacePatchList,
  report: {
    zh: {
      changed: ['在列表上方加了一排筛选：全部、未完成、已完成', '只改了筛选按钮、文案表和渲染函数三处，其余代码未动'],
      verified: ['筛选"已完成"只显示勾选过的任务', '筛选"未完成"只显示没勾选的，切回"全部"恢复完整列表', '原有四条完成标准照常通过'],
      unverified: ['筛选状态不持久化：刷新后回到"全部"——需要记住上次的筛选时，可以说一句再做', '未做：按筛选结果统计条数'],
    },
    en: {
      changed: ['A row of filters above the list: All, Active, Done', 'Only three spots changed: the buttons, the copy table and the render function'],
      verified: ['"Done" shows only checked tasks', '"Active" shows only unchecked ones; "All" restores the full list', 'All four original criteria still pass'],
      unverified: ['The filter state is not persisted: a refresh goes back to "All"', 'Not done: counts per filter view'],
    },
  },
  expected: expectedOf('111dd1ada3909e627abef964c7d903eb2eec0bdb59e546d4735d3031a06b166e', todoFilterVerification),
}

function makeTodo(): Scenario {
  return {
    id: 'todo',
    example: {
      zh: '做一个待办清单：能添加、勾选完成、删除，刷新后数据还在',
      en: 'Build a todo list: add, check off and delete tasks, and they survive a refresh',
    },
    match: ['待办', '清单', '任务', 'todo', 'task'],
    spec: {
      zh: {
        title: '待办清单',
        goal: '做一个单页待办清单：能添加任务、勾选完成、删除任务，数据保存在预览环境里，刷新后不丢。',
        points: [
          '输入框里输入任务，按回车或点"添加"入列；空输入不添加',
          '每条任务可以勾选完成；完成后有明显的完成标记',
          '每条任务可以删除',
          '新任务插在列表最上面',
          '数据用 localStorage 保存（预览环境里有平台的垫实现）；界面深色、简洁，中英文跟随浏览器语言',
        ],
        criteria: ['添加一个任务后，列表里出现它', '勾选任务后标记为已完成', '删除任务后，它从列表里消失', '刷新后任务还在'],
        outOfScope: ['不做截止日期、提醒与标签', '不做多人协作与同步', '不做拖拽排序'],
      },
      en: {
        title: 'Todo list',
        goal: 'A single-page todo list: add tasks, check them off, delete them. Data is kept by the preview environment and survives a refresh.',
        points: [
          'Type a task and press Enter (or tap Add) to enqueue it; empty input is ignored',
          'Each task can be checked off, with a clear done marker',
          'Each task can be deleted',
          'New tasks go to the top of the list',
          'Data is saved through the platform storage bridge; dark, minimal UI following the browser language',
        ],
        criteria: ['A task appears in the list right after it is added', 'Checking a task marks it as done', 'A deleted task disappears from the list', 'Tasks survive a refresh'],
        outOfScope: ['No due dates, reminders or tags', 'No collaboration or sync', 'No drag-to-reorder'],
      },
    },
    team: {
      zh: {
        brief: '你要的是一个最小可用的待办清单：添加、勾选完成、删除，刷新后数据还在。我请四位一起看：产品定范围与边界，设计看第一眼与完成标记，工程看数据怎样保存，验证看怎样证明"刷新后还在"。',
        roles: ['product', 'design', 'engineer', 'verifier'],
        perspectives: {
          product: {
            point: '核心就是记下来、勾掉、删掉，刷新后还在；没提到的功能都不要加',
            note: '最容易做错的是顺手加上标签、截止日期这类没人要求的功能，把范围越做越大。',
          },
          design: {
            point: '新任务放在最上面，完成标记要一眼能认出来',
            note: '第一眼最想看到的是刚记下的事；做完的与没做完的要分得清。',
          },
          engineer: {
            point: '数据用 localStorage 存，刷新后还在（预览环境里平台垫实现）',
            note: '最容易出错的是绕开平台接口自己存本地，换一个预览环境数据就没了。',
          },
          verifier: {
            point: '"刷新后还在"要单独验一条：先添加，再刷新，再数一遍',
            note: '最容易假通过的是看到添加成功就结束；刷新之后还在，才算真的存下来。',
          },
        },
        assembly: {
          summary: '四条意见都写进了规格：范围与"不做什么"来自产品，任务的位置与完成标记来自设计，存储方式来自工程，"刷新后还在"单独成一条完成标准。',
          dispositions: [
            { role: 'product', verdict: 'adopted', reason: '成了目标和"不做什么"的边界', into: '目标、不做什么' },
            { role: 'design', verdict: 'adopted', reason: '新任务在最上面、完成标记明显，都写成了要点', into: '要点 2、4' },
            { role: 'engineer', verdict: 'adopted', reason: '存储方式定成 localStorage，平台在沙箱里垫实现', into: '要点 5' },
            { role: 'verifier', verdict: 'adopted', reason: '刷新后还在，单独成了一条完成标准', into: '完成标准 4' },
          ],
        },
      },
      en: {
        brief: 'You want a minimal todo list: add, check off and delete tasks, and they survive a refresh. Four people join: product sets the scope, design looks at the first glance and the done marker, engineering at storage, QA at proving the refresh.',
        roles: ['product', 'design', 'engineer', 'verifier'],
        perspectives: {
          product: {
            point: 'The core is add, check off, delete and survive a refresh; nothing else',
            note: 'The common mistake is adding tags or due dates nobody asked for, so the scope keeps growing.',
          },
          design: {
            point: 'New tasks go on top, and the done marker must be obvious at a glance',
            note: 'The first thing you want to see is what you just wrote down; done and not done must be told apart.',
          },
          engineer: {
            point: 'Save only through the platform storage bridge, not browser storage',
            note: 'The common mistake is storing locally on your own; in another preview environment the data is gone.',
          },
          verifier: {
            point: '"Still there after a refresh" needs its own check: add, refresh, count again',
            note: 'The easy false pass is stopping at "added"; only a refresh proves it was really saved.',
          },
        },
        assembly: {
          summary: 'All four points went into the spec: scope from product, task order and done marker from design, storage from engineering, and a criterion for the refresh.',
          dispositions: [
            { role: 'product', verdict: 'adopted', reason: 'Became the goal and the out-of-scope list', into: 'Goal, out of scope' },
            { role: 'design', verdict: 'adopted', reason: 'New tasks on top and a clear done marker became points', into: 'Points 2, 4' },
            { role: 'engineer', verdict: 'adopted', reason: 'Storage is fixed to the platform storage bridge', into: 'Point 5' },
            { role: 'verifier', verdict: 'adopted', reason: 'Surviving a refresh became its own criterion', into: 'Criterion 4' },
          ],
        },
      },
    },
    question: {
      zh: {
        question: '新添加的任务放在列表的哪一端？',
        options: [
          { id: 'top', label: '最上面（最新的在前）' },
          { id: 'bottom', label: '最下面（追加在后）' },
        ],
      },
      en: {
        question: 'Where should a newly added task go?',
        options: [
          { id: 'top', label: 'At the top (newest first)' },
          { id: 'bottom', label: 'At the bottom (appended)' },
        ],
      },
    },
    plan: {
      zh: {
        summary: 'React 多文件工程：App.jsx 管状态与输入行，TodoItem.jsx 是任务行，样式进 styles.css；任务数组用 localStorage 读写。',
        steps: [
          { title: '初始化工作区', detail: '搭 React 工程骨架：index.html、main.jsx 入口与全局样式' },
          { title: '任务列表与增删勾选', detail: '输入行回车即添加，每条任务带勾选与删除按钮，新任务插在最上面' },
          { title: '存储与示例数据', detail: '任务数组 JSON 序列化后存 localStorage（平台垫实现，刷新后还在）；首次打开预置 4 条示例任务，带"清空示例"入口' },
        ],
        decisions: [
          { title: '数组整表重绘', reason: '几十条任务的重绘代价可以忽略，代码最短，行为可预期' },
          { title: '新任务插在最上面', reason: '刚输入的往往是接下来要做的，不用滚动就能看到' },
          { title: '数据走 localStorage', reason: '预览沙箱里平台垫了实现，按项目落库；代码写标准 API，将来搬进真工程不用改' },
        ],
        verification: [
          { criterion: '添加一个任务后，列表里出现它', how: '输入"买牛奶"并回车，列表出现这一条' },
          { criterion: '勾选任务后标记为已完成', how: '添加"写周报"并点击它的勾选按钮，按钮变为对勾' },
          { criterion: '删除任务后，它从列表里消失', how: '添加"删我吧"再删除，任务数从 1 回到 0' },
          { criterion: '刷新后任务还在', how: '添加"买水果"，刷新后列表里仍有它' },
        ],
      },
      en: {
        summary: 'Single-file build: an input row plus a task list. State is one task array read and written through the storage bridge, re-rendered on every change.',
        steps: [
          { title: 'Set up the workspace', detail: 'Single-file skeleton: dark styles, bilingual copy table, a fallback for missing storage' },
          { title: 'List with add, check and delete', detail: 'Enter adds from the input row; each task row has check and delete buttons; new tasks go on top' },
          { title: 'Storage and sample data', detail: 'The array is JSON-serialized into localStorage (platform-shimmed; survives refresh); first open seeds 4 sample tasks with a "Clear samples" entry' },
        ],
        decisions: [
          { title: 'Re-render the whole list', reason: 'Redrawing dozens of rows costs nothing; shortest code, predictable behavior' },
          { title: 'New tasks on top', reason: 'What you just typed is usually what you do next; no scrolling needed' },
          { title: 'Storage bridge instead of localStorage', reason: 'The sandbox cannot reach local storage; the platform persists per project, across refreshes and devices' },
        ],
        verification: [
          { criterion: 'A task appears in the list right after it is added', how: 'Type "买牛奶" and press Enter; the row appears' },
          { criterion: 'Checking a task marks it as done', how: 'Add "写周报" and click its check button; it turns into a tick' },
          { criterion: 'A deleted task disappears from the list', how: 'Add "删我吧" then delete it; the count goes from 1 back to 0' },
          { criterion: 'Tasks survive a refresh', how: 'Add "买水果"; after a refresh the list still has that row' },
        ],
      },
    },
    buildSteps: {
      zh: [
        {
          title: '初始化工作区',
          detail: '搭 React 工程的骨架',
          items: ['index.html 与 src/main.jsx：挂载点与入口', '深色底与系统字体的全局样式', '中英双语文案表，按浏览器语言取'],
        },
        {
          title: '写代码：任务列表',
          detail: '实现添加、勾选、删除',
          items: ['输入行：回车与按钮都能添加，空输入忽略', '任务行：勾选按钮、任务文字、删除按钮', '新任务插在最上面，完成后有对勾与划线'],
        },
        {
          title: '写代码：存储与示例',
          detail: '接上 localStorage 并预置示例',
          items: ['任务数组存 localStorage（平台垫实现），键为 todo.tasks', '首次打开预置 4 条示例任务，标记为示例', '"清空示例"只删除示例任务，不动使用者自己的数据'],
        },
      ],
      en: [
        {
          title: 'Set up the workspace',
          detail: 'Scaffold the React project',
          items: ['index.html and src/main.jsx: the mount point and the entry', 'Dark base styles with the system font stack', 'Bilingual copy table picked by browser language'],
        },
        {
          title: 'Write code: the task list',
          detail: 'Add, check and delete',
          items: ['Input row: Enter and the button both add; empty input ignored', 'Task row: check button, task text, delete button', 'New tasks on top, done tasks get a tick and a strikethrough'],
        },
        {
          title: 'Write code: storage and samples',
          detail: 'Wire localStorage and seed samples',
          items: ['The array is stored under key todo.tasks in localStorage (platform-shimmed)', 'First open seeds 4 sample tasks, marked as samples', '"Clear samples" removes sample tasks only'],
        },
      ],
    },
    verification: todoVerification,
    files: todoReactFiles,
    react: true,
    report: {
      zh: {
        changed: ['新建 React 工程：index.html、src/main.jsx、src/App.jsx、src/TodoItem.jsx、src/styles.css 五个文件', '任务数据存 localStorage（平台垫实现）；预置 4 条示例任务与"清空示例"入口'],
        verified: ['添加任务后列表出现该任务', '勾选后显示完成标记', '删除后任务从列表消失', '刷新后任务仍在'],
        unverified: ['未做：截止日期、提醒、标签与排序——规格里明确不做', '建议下一步：试一句内置修改"加一个筛选：全部、未完成、已完成"，会以补丁方式产出 Version 2'],
      },
      en: {
        changed: ['Created a React project: index.html, src/main.jsx, src/App.jsx, src/TodoItem.jsx and src/styles.css', 'Tasks are saved to localStorage (platform-shimmed); 4 sample tasks and a "Clear samples" entry included'],
        verified: ['A task appears in the list right after it is added', 'Checking shows the done marker', 'Deleting removes the task from the list', 'Tasks survive a refresh'],
        unverified: ['Not done: due dates, reminders, tags and reordering — out of scope by the spec', 'Suggested next: try the built-in edit "add a filter: all / active / done", which ships Version 2 as a patch'],
      },
    },
    expected: expectedOf('b038ba9341253e727f48a0ed6a47a3ea6719f8efe9a7a98097b70634ebddd885', todoVerification),
    patches: [todoFilterPatch],
    race: {
      files: todoReactRaceFiles,
      plan: {
        zh: {
          summary: '同样的界面与交互，但数据只放在内存里，不接 localStorage——赛马的第二种实现，验证会如实检验这条取舍。',
          steps: [
            { title: '初始化工作区', detail: '与第一路相同的深色骨架与双语文案表' },
            { title: '任务列表与增删勾选', detail: '同样的输入行与任务行，数据读写走内存对象' },
            { title: '示例数据', detail: '首次打开同样预置 4 条示例任务；因为没有存储，刷新后会重新出现' },
          ],
          decisions: [
            { title: '数据放内存', reason: '省掉一层异步读写，代码更短；代价是刷新即失' },
            { title: '界面与第一路保持一致', reason: '赛马要比的是实现取舍，不是界面花样' },
          ],
          verification: [
            { criterion: '添加一个任务后，列表里出现它', how: '与第一路相同的动作与期望' },
            { criterion: '勾选任务后标记为已完成', how: '与第一路相同' },
            { criterion: '删除任务后，它从列表里消失', how: '与第一路相同' },
            { criterion: '刷新后任务还在', how: '刷新后期望列表里仍有刷新前添加的那一条——这一路预计不通过，因为数据只在内存里' },
          ],
        },
        en: {
          summary: 'Same UI and interactions, but data lives in memory with no localStorage — the second lane of the race. Verification will judge this trade-off honestly.',
          steps: [
            { title: 'Set up the workspace', detail: 'Same dark skeleton and bilingual copy table as lane one' },
            { title: 'List with add, check and delete', detail: 'Same input row and task rows; reads and writes go to an in-memory object' },
            { title: 'Sample data', detail: 'Same 4 sample tasks on first open; with no storage they reappear after every refresh' },
          ],
          decisions: [
            { title: 'Keep data in memory', reason: 'Skips a layer of async reads and writes; the cost is losing everything on refresh' },
            { title: 'Keep the UI identical to lane one', reason: 'The race compares implementation trade-offs, not visual flourishes' },
          ],
          verification: [
            { criterion: 'A task appears in the list right after it is added', how: 'Same steps and expectations as lane one' },
            { criterion: 'Checking a task marks it as done', how: 'Same as lane one' },
            { criterion: 'A deleted task disappears from the list', how: 'Same as lane one' },
            { criterion: 'Tasks survive a refresh', how: 'Expect the row added before the refresh — this lane is expected to fail, since data is memory-only' },
          ],
        },
      },
      buildSteps: {
        zh: [
          {
            title: '初始化工作区',
            detail: '与第一路相同的骨架',
            items: ['深色底、双语文案表', '存储层换成内存对象'],
          },
          {
            title: '写代码：任务列表',
            detail: '同样的添加、勾选、删除',
            items: ['输入行与任务行与第一路一致', '读写走内存对象，不做落库'],
          },
          {
            title: '写代码：示例数据',
            detail: '每次打开都预置示例',
            items: ['4 条示例任务，标记为示例', '刷新后内存清空，示例会重新出现'],
          },
        ],
        en: [
          {
            title: 'Set up the workspace',
            detail: 'Same skeleton as lane one',
            items: ['Dark base, bilingual copy table', 'Storage swapped for an in-memory object'],
          },
          {
            title: 'Write code: the task list',
            detail: 'Same add, check and delete',
            items: ['Input row and task rows identical to lane one', 'Reads and writes hit the memory object; nothing is persisted'],
          },
          {
            title: 'Write code: sample data',
            detail: 'Seeded on every open',
            items: ['4 sample tasks, marked as samples', 'Memory clears on refresh, so samples reappear'],
          },
        ],
      },
      report: {
        zh: {
          changed: ['同样的待办清单界面，但存储层换成内存对象', '预置示例任务的方式与第一路一致'],
          verified: ['添加任务后列表出现该任务', '勾选后显示完成标记', '删除后任务从列表消失'],
          unverified: ['刷新后任务还在——这一条在行为层验证里会不通过：数据只在内存里，刷新即失', '这是这一路的取舍：省掉持久化，换来刷新丢数据；第一路用 localStorage，四条全过'],
        },
        en: {
          changed: ['The same todo UI, but storage swapped for an in-memory object', 'Sample seeding matches lane one'],
          verified: ['A task appears in the list right after it is added', 'Checking shows the done marker', 'Deleting removes the task from the list'],
          unverified: ['Tasks survive a refresh — this criterion fails in behaviour verification: data is memory-only and a refresh wipes it', 'This lane\'s trade-off: skip the storage bridge, lose data on refresh; lane one keeps it and passes all four'],
        },
      },
    },
  }
}

// ---------- 番茄计时器 ----------

const pomodoroVerification: VerificationPlan = {
  checks: [
    {
      criterion: '开始后状态变为进行中，暂停后变为已暂停，重置后回到待开始',
      kind: 'interaction',
      steps: [
        { type: 'click', selector: '[data-test=start]' },
        { type: 'expect', selector: '[data-test=status]', text: '●' },
        { type: 'click', selector: '[data-test=pause]' },
        { type: 'expect', selector: '[data-test=status]', text: '◐' },
        { type: 'click', selector: '[data-test=reset]' },
        { type: 'expect', selector: '[data-test=status]', text: '○' },
      ],
    },
    {
      criterion: '计时一段时间后重置，时间回到 25:00',
      kind: 'interaction',
      steps: [
        { type: 'click', selector: '[data-test=start]' },
        { type: 'wait', ms: 1200 },
        { type: 'click', selector: '[data-test=reset]' },
        { type: 'expect', selector: '[data-test=time]', text: '25:00' },
      ],
    },
    {
      criterion: '点"完成一个"后，今日计数加一',
      kind: 'interaction',
      steps: [
        { type: 'click', selector: '[data-test=complete]' },
        { type: 'expect', selector: '[data-test=count]', text: '1' },
      ],
    },
    {
      criterion: '刷新后今日计数还在',
      kind: 'persistence',
      steps: [
        { type: 'click', selector: '[data-test=complete]' },
        { type: 'click', selector: '[data-test=complete]' },
        { type: 'expect', selector: '[data-test=count]', text: '2' },
      ],
      after: [{ type: 'expect', selector: '[data-test=count]', text: '2' }],
    },
  ],
}

const pomodoroDurationCheck: CriterionCheck = {
  criterion: '时长可以选 15、25、5 分钟：点击后时间显示切换为对应的满格',
  kind: 'interaction',
  steps: [
    { type: 'click', selector: '[data-test=duration-15]' },
    { type: 'expect', selector: '[data-test=time]', text: '15:00' },
    { type: 'click', selector: '[data-test=duration-25]' },
    { type: 'expect', selector: '[data-test=time]', text: '25:00' },
    { type: 'click', selector: '[data-test=duration-5]' },
    { type: 'expect', selector: '[data-test=time]', text: '05:00' },
  ],
}

const pomodoroDurationPatchList: { path: string; find: string; replace: string }[] = [
  {
    // App.jsx：时钟上方加一排时长按钮，当前时长高亮
    path: 'src/App.jsx',
    find: '      <div className="clock" data-test="time">{fmt(left)}</div>',
    replace: [
      '      <div className="durations" id="durations">',
      '        <button className={total === 900 ? \'chip on\' : \'chip\'} data-test="duration-15" type="button" onClick={() => pickDuration(900)}>15 min</button>',
      '        <button className={total === 1500 ? \'chip on\' : \'chip\'} data-test="duration-25" type="button" onClick={() => pickDuration(1500)}>25 min</button>',
      '        <button className={total === 300 ? \'chip on\' : \'chip\'} data-test="duration-5" type="button" onClick={() => pickDuration(300)}>5 min</button>',
      '      </div>',
      '      <div className="clock" data-test="time">{fmt(left)}</div>',
    ].join('\n'),
  },
  {
    // App.jsx：时长切换函数，紧挨重置函数
    path: 'src/App.jsx',
    find: '  function resetTimer() {',
    replace: [
      '  function pickDuration(seconds) {',
      '    setTotal(seconds);',
      '    setLeft(seconds);',
      "    setState('idle');",
      '  }',
      '  function resetTimer() {',
    ].join('\n'),
  },
]

const pomodoroDurationVerification: VerificationPlan = {
  checks: [...pomodoroVerification.checks, pomodoroDurationCheck],
}

const pomodoroDurationPatch: ScenarioPatch = {
  id: 'pomodoro-duration',
  match: ['时长', 'duration', '15 分钟'],
  changeSpec: {
    zh: {
      summary: '给番茄计时器加时长选择：15、25、5 分钟。',
      changes: ['计时器上方加三个时长按钮', '点击即切换时长：回到满格、待开始', '默认仍是 25 分钟'],
    },
    en: {
      summary: 'Add duration choices to the pomodoro timer: 15, 25 and 5 minutes.',
      changes: ['Three duration buttons above the timer', 'Clicking one switches the duration: back to full time and Ready', '25 minutes stays the default'],
    },
  },
  criteria: [pomodoroDurationCheck.criterion],
  verification: pomodoroDurationVerification,
  patch: pomodoroDurationPatchList,
  report: {
    zh: {
      changed: ['在计时器上方加了时长选择：15、25、5 分钟', '只改了 App.jsx 两处：时长按钮一排与一个时长切换函数，计时逻辑未动'],
      verified: ['三个时长都能切换，时间显示变为对应的满格', '开始、暂停、重置与完成计数不受影响'],
      unverified: ['时长选择不持久化：刷新后回到 25 分钟', '未做：自定义时长的输入'],
    },
    en: {
      changed: ['Duration choices above the timer: 15, 25 and 5 minutes', 'Only two spots in App.jsx changed: the row of duration buttons and a small switch function; timer logic untouched'],
      verified: ['All three durations switch, and the clock shows the matching full time', 'Start, pause, reset and the completion count are unaffected'],
      unverified: ['The chosen duration is not persisted: a refresh goes back to 25 minutes', 'Not done: a custom duration input'],
    },
  },
  expected: expectedOf('44181caebb217ca057a99a2de1227a0581a58e739aec9b8cb79e7d3a8ecdceec', pomodoroDurationVerification),
}

function makePomodoro(): Scenario {
  return {
    id: 'pomodoro',
    example: {
      zh: '做一个番茄计时器：25 分钟倒计时，可以开始、暂停、重置，记下今天完成了几个',
      en: 'Build a pomodoro timer: a 25-minute countdown with start, pause and reset, counting how many I finish today',
    },
    match: ['番茄', '计时', '倒计时', '专注', 'pomodoro', 'timer'],
    spec: {
      zh: {
        title: '番茄计时器',
        goal: '做一个 25 分钟番茄计时器：能开始、暂停、重置，并记下今天完成了几个番茄。',
        points: [
          '大字显示剩余时间，初始 25:00；倒计时按系统时间的差值计算',
          '开始后进入"进行中"，可暂停、可重置；重置回到 25:00',
          '"完成一个"按钮把今日计数加一并落库；计数按日期区分，隔天自动归零',
          '计时进行中刷新页面，计时器回到初始 25:00（今日计数不受影响）',
          '界面深色简洁，中英文跟随浏览器语言',
        ],
        criteria: ['开始后状态变为进行中，暂停后变为已暂停，重置后回到待开始', '计时一段时间后重置，时间回到 25:00', '点"完成一个"后，今日计数加一', '刷新后今日计数还在'],
        outOfScope: ['不做长休息与短休息的自动切换', '不做声音提醒', '不做历史统计图表'],
      },
      en: {
        title: 'Pomodoro timer',
        goal: 'A 25-minute pomodoro timer: start, pause and reset, plus a count of how many pomodoros you finished today.',
        points: [
          'A large clock shows the time left, starting at 25:00; the countdown is computed from wall-clock deltas',
          'Starting shows "Running"; you can pause and reset; reset returns to 25:00',
          'A "Complete one" button adds 1 to today\'s count and saves it; the count is per calendar day and resets the next day',
          'Refreshing mid-countdown returns the timer to 25:00 (today\'s count is unaffected)',
          'Dark, minimal UI following the browser language',
        ],
        criteria: ['Starting shows Running; pausing shows Paused; resetting shows Ready', 'After running for a while, reset brings the time back to 25:00', 'Tapping "Complete one" adds 1 to today\'s count', 'Today\'s count survives a refresh'],
        outOfScope: ['No automatic long/short break switching', 'No sound alerts', 'No history charts'],
      },
    },
    team: {
      zh: {
        brief: '你要的是一个番茄计时器：25 分钟一轮，能开始、暂停、重置，并记下今天完成了几个。这句话很清楚，我请三位：产品定"今日"的口径与范围，工程看计时怎样算才准，验证看状态与计数怎样验。',
        roles: ['product', 'engineer', 'verifier'],
        perspectives: {
          product: {
            point: '"今天完成的个数"按日期区分，隔天自动归零；自动休息与提醒这次不做',
            note: '最容易做错的是把计数存成一个总数，过几天还在往上涨。',
          },
          engineer: {
            point: '倒计时按时间差算，不要每秒减一；刷新时的表现也要先定下来',
            note: '最容易出错的是用每秒减一来计时，页面离开一会儿时间就不对了；刷新后回到 25:00 是我建议的简化。',
          },
          verifier: {
            point: '状态变化和"计数加一"各验一条，不要挤在一起',
            note: '最容易被略过的是暂停与重置：只验了开始，后面就没人看了。',
          },
        },
        assembly: {
          summary: '三条意见都采纳了：产品定了"今日"的口径与范围，工程定了按时间差计时、刷新回到 25:00，验证把状态与计数拆成了独立的完成标准。这次没有请设计。',
          dispositions: [
            { role: 'product', verdict: 'adopted', reason: '计数按日期区分、隔天归零写成了要点；自动休息写进"不做什么"', into: '要点 3、不做什么' },
            { role: 'engineer', verdict: 'adopted', reason: '按时间差计算与刷新后的表现都写成了要点', into: '要点 1、4' },
            { role: 'verifier', verdict: 'adopted', reason: '状态与计数各成一条完成标准', into: '完成标准 1、3' },
          ],
        },
      },
      en: {
        brief: 'You want a pomodoro timer: 25-minute rounds with start, pause and reset, counting how many you finish today. The request is clear, so three people join: product on what "today" means, engineering on accurate timing, QA on how to verify.',
        roles: ['product', 'engineer', 'verifier'],
        perspectives: {
          product: {
            point: '"Finished today" is counted per day and resets overnight; no auto-breaks',
            note: 'The common mistake is storing one running total that keeps growing for days.',
          },
          engineer: {
            point: 'Use wall-clock deltas, not per-second ticks; decide what a refresh does',
            note: 'The common mistake is ticking down each second; leave the tab and the time drifts. Resetting to 25:00 on refresh is my suggested simplification.',
          },
          verifier: {
            point: 'Verify the state changes and "count plus one" as separate checks',
            note: 'Pause and reset get skipped most easily: only Start is checked and nobody looks further.',
          },
        },
        assembly: {
          summary: 'All three were adopted: product fixed what "today" means, engineering fixed delta-based timing and the refresh rule, QA split state and count into two criteria.',
          dispositions: [
            { role: 'product', verdict: 'adopted', reason: 'A per-day count that resets overnight became a point; auto-breaks went to out-of-scope', into: 'Point 3, out of scope' },
            { role: 'engineer', verdict: 'adopted', reason: 'Delta-based timing and the behaviour on refresh both became points', into: 'Points 1, 4' },
            { role: 'verifier', verdict: 'adopted', reason: 'State and count became one criterion each', into: 'Criteria 1, 3' },
          ],
        },
      },
    },
    question: {
      zh: {
        question: '计时进行中刷新页面，计时器应该怎样表现？',
        options: [
          { id: 'reset', label: '回到初始 25:00，从新的一轮开始' },
          { id: 'resume', label: '按剩余时间继续走' },
        ],
      },
      en: {
        question: 'If the page refreshes mid-countdown, what should the timer do?',
        options: [
          { id: 'reset', label: 'Return to 25:00 and start a fresh round' },
          { id: 'resume', label: 'Keep counting the remaining time' },
        ],
      },
    },
    plan: {
      zh: {
        summary: 'React 多文件工程：App.jsx 里一个状态机（待开始、进行中、已暂停）加一个大字时钟；剩余时间按 Date.now 的差值算，今日计数存 localStorage（平台垫实现）按日期落库。',
        steps: [
          { title: '初始化工作区', detail: '搭 React 工程骨架：index.html、main.jsx 入口与全局样式，深色底与双语文案表' },
          { title: '计时状态机', detail: '开始记下结束时刻，暂停记下剩余秒数，重置回到满格；计时器用 useEffect 里的 250 毫秒间隔，卸载时清理' },
          { title: '今日计数与示例', detail: '"完成一个"把计数加一并存 localStorage；首次打开预置 3 条示例记录（计数 3），带"清空示例"' },
        ],
        decisions: [
          { title: '倒计时用结束时刻的差值', reason: '不受定时器漂移与标签页休眠影响，走时准确' },
          { title: '刷新后回到初始 25:00', reason: '计时是当下的事，把"继续走"做对要持久化中间状态，复杂度不值；今日计数单独落库不受影响' },
          { title: '状态用符号点表示', reason: '待开始、进行中、已暂停用三个符号点区分，任何语言下验证与读屏都成立' },
        ],
        verification: [
          { criterion: '开始后状态变为进行中，暂停后变为已暂停，重置后回到待开始', how: '依次点击开始、暂停、重置，状态点依次为 ●、◐、○' },
          { criterion: '计时一段时间后重置，时间回到 25:00', how: '开始后等 1.2 秒再重置，时钟显示 25:00' },
          { criterion: '点"完成一个"后，今日计数加一', how: '点击一次，计数显示 1' },
          { criterion: '刷新后今日计数还在', how: '点两次到 2，刷新后计数仍是 2' },
        ],
      },
      en: {
        summary: 'React project: a three-state machine (Ready, Running, Paused) plus a large clock in App.jsx. Remaining time comes from Date.now deltas; today\'s count is persisted per day in localStorage (platform-shimmed).',
        steps: [
          { title: 'Set up the workspace', detail: 'React skeleton: index.html, the main.jsx entry and global styles; dark base and a bilingual copy table' },
          { title: 'Timer state machine', detail: 'Start records the end instant, pause records the seconds left, reset restores the full time; a 250 ms interval inside useEffect, cleared on unmount' },
          { title: 'Today\'s count and samples', detail: '"Complete one" increments and persists the count to localStorage; first open seeds 3 sample records (count 3) with a "Clear samples" entry' },
        ],
        decisions: [
          { title: 'Countdown from the end instant', reason: 'Immune to timer drift and background-tab throttling, so the clock stays honest' },
          { title: 'Refresh returns to 25:00', reason: 'A countdown is an in-the-moment thing; resuming correctly would mean persisting mid-state, which is not worth the complexity. Today\'s count is persisted separately and unaffected' },
          { title: 'States shown as symbol dots', reason: 'Ready, Running and Paused map to three dots that hold up in any language, for verification and screen readers alike' },
        ],
        verification: [
          { criterion: 'Starting shows Running; pausing shows Paused; resetting shows Ready', how: 'Click start, pause, reset in order; the dot reads ●, ◐, ○' },
          { criterion: 'After running for a while, reset brings the time back to 25:00', how: 'Start, wait 1.2 seconds, reset; the clock reads 25:00' },
          { criterion: 'Tapping "Complete one" adds 1 to today\'s count', how: 'One click; the count reads 1' },
          { criterion: 'Today\'s count survives a refresh', how: 'Click twice to reach 2; after a refresh the count still reads 2' },
        ],
      },
    },
    buildSteps: {
      zh: [
        {
          title: '初始化工作区',
          detail: '搭 React 工程的骨架',
          items: ['index.html 与 src/main.jsx：挂载点与入口', '深色底与系统字体的基础样式', '中英双语文案表，按浏览器语言取', '没有存储接口时显示"数据不会保存"的提示，不报错'],
        },
        {
          title: '写代码：计时状态机',
          detail: '实现开始、暂停、重置',
          items: ['开始记下结束时刻，倒计时按 Date.now 的差值算', '暂停记下剩余秒数，重置回到 25:00；计时器用 useEffect 里的 250 毫秒间隔，卸载时清理', '状态点：待开始 ○、进行中 ●、已暂停 ◐'],
        },
        {
          title: '写代码：今日计数与示例',
          detail: '接上 localStorage 并预置示例',
          items: ['"完成一个"把计数加一，按当天日期存 localStorage（平台垫实现），键为 pomodoro.count', '隔天打开自动归零', '首次打开预置 3 条示例记录；"清空示例"只清示例计数'],
        },
      ],
      en: [
        {
          title: 'Set up the workspace',
          detail: 'Scaffold the React project',
          items: ['index.html and src/main.jsx: the mount point and the entry', 'Dark base styles with the system font stack', 'Bilingual copy table picked by browser language', 'A "data will not be saved" notice when no storage is available'],
        },
        {
          title: 'Write code: the timer state machine',
          detail: 'Start, pause, reset',
          items: ['Start records the end instant; the countdown uses Date.now deltas', 'Pause records seconds left; reset restores 25:00; the interval runs inside useEffect and is cleared on unmount', 'State dots: Ready ○, Running ●, Paused ◐'],
        },
        {
          title: 'Write code: today\'s count and samples',
          detail: 'Wire localStorage and seed samples',
          items: ['"Complete one" increments the count and saves it per day under key pomodoro.count in localStorage (platform-shimmed)', 'A new day starts from zero', 'First open seeds 3 sample records; "Clear samples" clears only the sample count'],
        },
      ],
    },
    verification: pomodoroVerification,
    files: pomodoroReactFiles,
    react: true,
    report: {
      zh: {
        changed: ['新建 React 工程：index.html、src/main.jsx、src/App.jsx、src/styles.css 四个文件', '倒计时按结束时刻的差值走；今日计数按日期存 localStorage（平台垫实现），预置 3 条示例记录'],
        verified: ['开始、暂停、重置的状态切换正确', '重置后时间回到 25:00', '"完成一个"使今日计数加一', '刷新后今日计数还在'],
        unverified: ['未做：休息轮换、声音提醒与历史统计——规格里明确不做', '未做完整的 25 分钟走时实测（验证用"完成一个"代替等待）；建议下一步：试一句内置修改"时长可以选 15、25、5 分钟"'],
      },
      en: {
        changed: ['Created a React project: index.html, src/main.jsx, src/App.jsx and src/styles.css', 'The countdown runs on wall-clock deltas; today\'s count is persisted per day in localStorage (platform-shimmed), with 3 sample records'],
        verified: ['Start, pause and reset switch states correctly', 'Reset brings the clock back to 25:00', '"Complete one" adds 1 to today\'s count', 'Today\'s count survives a refresh'],
        unverified: ['Not done: break rotation, sound alerts and history charts — out of scope by the spec', 'A full 25-minute run was not measured (verification uses "Complete one" instead of waiting); suggested next: try the built-in edit "pick a duration of 15, 25 or 5 minutes"'],
      },
    },
    expected: expectedOf('ec73cc01d89dd97b0f82920f3ed8bbf1fc9b9f1fbc009a5fc873ce1f60821ce2', pomodoroVerification),
    patches: [pomodoroDurationPatch],
  }
}

// ---------- 习惯打卡 ----------

const habitVerification: VerificationPlan = {
  checks: [
    {
      criterion: '添加一个习惯后，列表里出现它',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '早起喝水' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'expect', selector: '[data-test=habit]', count: 1 },
        { type: 'expect', selector: '[data-test=habit]', text: '早起喝水' },
      ],
    },
    {
      criterion: '打卡后，连续天数显示为 1',
      kind: 'interaction',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '早起喝水' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'click', selector: '[data-test=check]' },
        { type: 'expect', selector: '[data-test=streak]', text: '1' },
      ],
    },
    {
      criterion: '打卡记录刷新后还在',
      kind: 'persistence',
      steps: [
        { type: 'type', selector: '[data-test=input]', value: '晨间拉伸' },
        { type: 'press', selector: '[data-test=input]', key: 'Enter' },
        { type: 'click', selector: '[data-test=check]' },
        { type: 'expect', selector: '[data-test=streak]', text: '1' },
      ],
      after: [
        { type: 'expect', selector: '[data-test=habit]', text: '晨间拉伸' },
        { type: 'expect', selector: '[data-test=streak]', text: '1' },
      ],
    },
  ],
}

const habitWeekRateCheck: CriterionCheck = {
  criterion: '顶部显示本周完成率：已打卡习惯数 ÷ 习惯总数，打卡后即时更新，全部打卡时为 100%',
  kind: 'interaction',
  steps: [
    { type: 'type', selector: '[data-test=input]', value: '晚间阅读' },
    { type: 'press', selector: '[data-test=input]', key: 'Enter' },
    { type: 'click', selector: '[data-test=check]' },
    { type: 'expect', selector: '[data-test=week-rate]', text: '100%' },
  ],
}

const habitWeekRatePatchList: { path: string; find: string; replace: string }[] = [
  {
    // App.jsx：顶部空卡片填上完成率
    path: 'src/App.jsx',
    find: '      <div className="stat" id="stat"></div>',
    replace: '      <div className="stat" id="stat"><span className="stat-label">{T(\'weekRate\')}</span><span className="stat-value" data-test="week-rate">{weekRateOf(habits)}</span></div>',
  },
  {
    // App.jsx：中文文案表加"本周完成率"
    path: 'src/App.jsx',
    find: "  zh: { title: '习惯打卡表', ph: '添加一个习惯…', add: '添加', empty: '还没有习惯，先添加一条', unit: ' 天', sampleHint: '含示例习惯，可一键清空', clear: '清空示例', noSave: '当前环境没有存储接口，数据不会保存' },",
    replace: "  zh: { title: '习惯打卡表', ph: '添加一个习惯…', add: '添加', empty: '还没有习惯，先添加一条', weekRate: '本周完成率', unit: ' 天', sampleHint: '含示例习惯，可一键清空', clear: '清空示例', noSave: '当前环境没有存储接口，数据不会保存' },",
  },
  {
    // App.jsx：英文文案表加"This week"
    path: 'src/App.jsx',
    find: "  en: { title: 'Habit tracker', ph: 'Add a habit…', add: 'Add', empty: 'No habits yet. Add one above.', unit: ' days', sampleHint: 'Sample habits included', clear: 'Clear samples', noSave: 'No storage bridge here, so data will not be saved.' },",
    replace: "  en: { title: 'Habit tracker', ph: 'Add a habit…', add: 'Add', empty: 'No habits yet. Add one above.', weekRate: 'This week', unit: ' days', sampleHint: 'Sample habits included', clear: 'Clear samples', noSave: 'No storage bridge here, so data will not be saved.' },",
  },
  {
    // App.jsx：完成率函数，紧挨 App 组件
    path: 'src/App.jsx',
    find: 'export default function App() {',
    replace: [
      'function weekRateOf(list) {',
      "  if (list.length === 0) return '0%';",
      '  const done = list.filter((h) => h.days.indexOf(dayKey()) >= 0).length;',
      "  return String(Math.round((done * 100) / list.length)) + '%';",
      '}',
      '',
      'export default function App() {',
    ].join('\n'),
  },
]

const habitWeekRateVerification: VerificationPlan = {
  checks: [...habitVerification.checks, habitWeekRateCheck],
}

const habitWeekRatePatch: ScenarioPatch = {
  id: 'habit-week-rate',
  match: ['完成率', 'week rate', 'completion rate', 'weekrate', 'ratio'],
  changeSpec: {
    zh: {
      summary: '给习惯打卡表加一个"本周完成率"。',
      changes: ['顶部加一张完成率卡片', '数值随打卡与取消即时更新'],
    },
    en: {
      summary: 'Add a "week completion rate" card to the habit tracker.',
      changes: ['A rate card at the top', 'The value updates as you check in or uncheck'],
    },
  },
  criteria: [habitWeekRateCheck.criterion],
  verification: habitWeekRateVerification,
  patch: habitWeekRatePatchList,
  report: {
    zh: {
      changed: ['顶部加了一张"本周完成率"卡片：已打卡习惯数 ÷ 习惯总数', '只改了 App.jsx：完成率卡片、中英文案表与一个计算函数，打卡逻辑未动'],
      verified: ['打卡后完成率即时更新', '全部习惯打卡后显示 100%', '原有三条完成标准照常通过'],
      unverified: ['完成率的口径是"今天已打卡 ÷ 全部习惯"，不是按自然周逐日累计——需要严格按周统计时可以说一句再做', '未做：按周视图逐天展示'],
    },
    en: {
      changed: ['A "week completion rate" card at the top: checked habits ÷ total habits', 'Only App.jsx changed: the rate card, both copy lines and one small function; check-in logic untouched'],
      verified: ['The rate updates right after a check-in', 'It reads 100% once every habit is checked', 'All three original criteria still pass'],
      unverified: ['The rate counts today\'s check-ins over all habits, not a strict per-day week total — ask for one if you need that', 'Not done: a weekly view with per-day columns'],
    },
  },
  expected: expectedOf('63aac09c06aaedceac0211b5dc10f41d98d050626599d0e6974d5c1b89d63d6c', habitWeekRateVerification),
}

function makeHabit(): Scenario {
  return {
    id: 'habit',
    example: {
      zh: '做一个习惯打卡表：列出每天要做的几件事，点一下打卡，显示连续天数',
      en: 'Build a habit tracker: a list of daily habits, tap to check in, and show the streak',
    },
    match: ['习惯', '打卡', '连续', '坚持', 'habit', 'streak'],
    spec: {
      zh: {
        title: '习惯打卡表',
        goal: '做一个习惯打卡表：列出每天要做的几件事，点一下打卡，显示每件事的连续天数。',
        points: [
          '可以添加习惯；首次打开预置 4 条示例习惯',
          '每条习惯今天可打卡、可取消，打卡后有明显的完成标记',
          '每条习惯显示连续天数：按连续自然日计，断一天就归零重来；今天打卡后至少为 1',
          '打卡记录按日期保存，刷新后仍在',
          '界面深色简洁，中英文跟随浏览器语言',
        ],
        criteria: ['添加一个习惯后，列表里出现它', '打卡后，连续天数显示为 1', '打卡记录刷新后还在'],
        outOfScope: ['不做周视图与月视图', '不做提醒推送', '不做习惯归类与目标设定'],
      },
      en: {
        title: 'Habit tracker',
        goal: 'A habit tracker: a list of daily habits, one tap to check in, with a streak shown per habit.',
        points: [
          'Habits can be added; first open seeds 4 sample habits',
          'Each habit can be checked in for today and unchecked, with a clear done marker',
          'Each habit shows its streak: consecutive calendar days, reset by a missed day; at least 1 once checked in today',
          'Check-ins are saved per date and survive a refresh',
          'Dark, minimal UI following the browser language',
        ],
        criteria: ['A habit appears in the list right after it is added', 'After checking in, the streak shows 1', 'Check-in records survive a refresh'],
        outOfScope: ['No weekly or monthly views', 'No reminder push', 'No categories or goal setting'],
      },
    },
    team: {
      zh: {
        brief: '你要的是一个习惯打卡表：每天要做的几件事，点一下打卡，显示连续天数。连续天数怎么算是这句话里最容易含糊的地方，我请三位：工程定算法，验证想清楚怎样验，设计看第一次打开与打卡后的反馈。',
        roles: ['design', 'engineer', 'verifier'],
        perspectives: {
          design: {
            point: '示例习惯放在最前面，打卡后给一个明显的标记；再加一个周视图看趋势',
            note: '最容易做错的是给出一张空表；打卡之后没有反馈，会让人不确定有没有点上。',
          },
          engineer: {
            point: '连续天数按连续自然日算：从今天或昨天往前数，断一天归零',
            note: '最容易做错的是只数总次数；跨月、跨年不用特别处理，按日期相减就行。',
          },
          verifier: {
            point: '"打卡后连续天数为 1"和"刷新后打卡记录还在"要分成两条验',
            note: '最容易假通过的是打卡之后不刷新就看结果；存没存下来，要刷新了才知道。',
          },
        },
        assembly: {
          summary: '工程与验证的意见都采纳了；设计的意见采纳了一半：示例习惯与完成标记进了规格，周视图写进了"不做什么"。',
          dispositions: [
            { role: 'design', verdict: 'partial', reason: '示例习惯与完成标记写成了要点；周视图这次不做', into: '要点 1、2' },
            { role: 'engineer', verdict: 'adopted', reason: '连续自然日的算法写成了要点', into: '要点 3' },
            { role: 'verifier', verdict: 'adopted', reason: '两条各成一条完成标准', into: '完成标准 2、3' },
          ],
        },
      },
      en: {
        brief: 'You want a habit tracker: a few daily habits, one tap to check in, and a streak per habit. How the streak is counted is the fuzzy part, so three people join: engineering on the rule, QA on how to verify it, design on the first open.',
        roles: ['design', 'engineer', 'verifier'],
        perspectives: {
          design: {
            point: 'Show sample habits up front, give a clear done marker, and add a weekly view',
            note: 'The common mistake is an empty table; with no feedback after a tap you cannot tell whether it registered.',
          },
          engineer: {
            point: 'Streak: consecutive calendar days ending today or yesterday; a miss resets it',
            note: 'The common mistake is counting total check-ins; month and year boundaries need nothing special, just subtract dates.',
          },
          verifier: {
            point: '"Streak shows 1" and "check-ins survive a refresh" must be two separate checks',
            note: 'The easy false pass is reading the result without a refresh; only a refresh proves it was saved.',
          },
        },
        assembly: {
          summary: 'Engineering and QA were adopted in full; design was adopted in part: sample habits and the done marker went into the spec, the weekly view went to out-of-scope.',
          dispositions: [
            { role: 'design', verdict: 'partial', reason: 'Sample habits and the done marker became points; the weekly view is not done this time', into: 'Points 1, 2' },
            { role: 'engineer', verdict: 'adopted', reason: 'The calendar-day rule became a point', into: 'Point 3' },
            { role: 'verifier', verdict: 'adopted', reason: 'Each became its own criterion', into: 'Criteria 2, 3' },
          ],
        },
      },
    },
    question: {
      zh: {
        question: '连续天数按什么口径计算？',
        options: [
          { id: 'strict', label: '连续自然日：断一天就归零重来' },
          { id: 'latest', label: '只看最近打卡：今天没打卡也不清零显示' },
        ],
      },
      en: {
        question: 'How should the streak be counted?',
        options: [
          { id: 'strict', label: 'Consecutive calendar days: a missed day resets it to zero' },
          { id: 'latest', label: 'Latest check-in only: no zeroing just because today is unchecked' },
        ],
      },
    },
    plan: {
      zh: {
        summary: 'React 多文件工程：一个习惯数组，每条带打卡日期列表，行渲染拆在 HabitRow.jsx；连续天数从今天（或昨天）往前数连续日期，数据存 localStorage（平台垫实现）。',
        steps: [
          { title: '初始化工作区', detail: '搭 React 工程骨架：index.html、main.jsx 入口与全局样式，深色底与双语文案表' },
          { title: '习惯列表与打卡', detail: '输入行添加习惯，每行带打卡按钮与连续天数；打卡即把今天的日期写进该习惯的日期列表' },
          { title: '存储与示例', detail: '习惯数组 JSON 序列化后存 localStorage（平台垫实现）；首次打开预置 4 条示例习惯，带"清空示例"' },
        ],
        decisions: [
          { title: '连续天数按连续自然日', reason: '口径直观，与常见打卡应用一致；断一天归零才有"坚持"的含义' },
          { title: '只存打卡过的日期', reason: '数据量小、含义清楚；连续天数在展示时现算，不用维护计数器' },
          { title: '预置示例带历史打卡', reason: '有的连续 1 天、有的 2 天、有的没打过，第一眼就能看出连续天数在动' },
        ],
        verification: [
          { criterion: '添加一个习惯后，列表里出现它', how: '输入"早起喝水"并回车，列表出现这一条' },
          { criterion: '打卡后，连续天数显示为 1', how: '添加"早起喝水"后点击它的打卡按钮，连续天数显示 1' },
          { criterion: '打卡记录刷新后还在', how: '添加"晨间拉伸"并打卡，刷新后它还在且连续天数为 1' },
        ],
      },
      en: {
        summary: 'React project: one habit array where each habit keeps the list of dates it was checked, with rows rendered by HabitRow.jsx. The streak counts consecutive dates back from today (or yesterday); data is persisted in localStorage (platform-shimmed).',
        steps: [
          { title: 'Set up the workspace', detail: 'React skeleton: index.html, the main.jsx entry and global styles; dark base and a bilingual copy table' },
          { title: 'Habit list and check-ins', detail: 'An input row adds habits; each row has a check button and its streak. Checking in writes today\'s date into that habit\'s date list' },
          { title: 'Storage and samples', detail: 'The array is JSON-serialized into localStorage (platform-shimmed); first open seeds 4 sample habits with a "Clear samples" entry' },
        ],
        decisions: [
          { title: 'Streaks count calendar days', reason: 'The most intuitive reading, consistent with common trackers; a missed day resetting to zero is what makes a streak mean something' },
          { title: 'Store only checked dates', reason: 'Small data, clear meaning; streaks are computed at render time instead of maintaining a counter' },
          { title: 'Seed samples with history', reason: 'Some at 1 day, some at 2, one never checked — the streak column visibly works on first glance' },
        ],
        verification: [
          { criterion: 'A habit appears in the list right after it is added', how: 'Type "早起喝水" and press Enter; the row appears' },
          { criterion: 'After checking in, the streak shows 1', how: 'Add "早起喝水" and click its check button; the streak reads 1' },
          { criterion: 'Check-in records survive a refresh', how: 'Add "晨间拉伸" and check in; after a refresh it is still there with streak 1' },
        ],
      },
    },
    buildSteps: {
      zh: [
        {
          title: '初始化工作区',
          detail: '搭 React 工程的骨架',
          items: ['index.html 与 src/main.jsx：挂载点与入口', '深色底与系统字体的基础样式', '中英双语文案表，按浏览器语言取', '没有存储接口时显示"数据不会保存"的提示，不报错'],
        },
        {
          title: '写代码：习惯列表与打卡',
          detail: '实现添加与打卡',
          items: ['输入行：回车与按钮都能添加，空输入忽略', '习惯行（HabitRow.jsx）：打卡按钮、名称、连续天数', '打卡即把今天的日期写进该习惯的日期列表，再点一次取消'],
        },
        {
          title: '写代码：连续天数与示例',
          detail: '接上 localStorage 并预置示例',
          items: ['连续天数从今天（或昨天）往前数连续日期，展示时现算', '习惯数组存 localStorage（平台垫实现），键为 habit.list', '首次打开预置 4 条示例习惯（含历史打卡）；"清空示例"只删示例'],
        },
      ],
      en: [
        {
          title: 'Set up the workspace',
          detail: 'Scaffold the React project',
          items: ['index.html and src/main.jsx: the mount point and the entry', 'Dark base styles with the system font stack', 'Bilingual copy table picked by browser language', 'A "data will not be saved" notice when no storage is available'],
        },
        {
          title: 'Write code: habits and check-ins',
          detail: 'Add and check in',
          items: ['Input row: Enter and the button both add; empty input ignored', 'Habit row (HabitRow.jsx): check button, name, streak', 'Checking in writes today\'s date into the habit\'s date list; a second click unchecks'],
        },
        {
          title: 'Write code: streaks and samples',
          detail: 'Wire localStorage and seed samples',
          items: ['The streak counts consecutive dates back from today (or yesterday), computed at render time', 'The array is stored under key habit.list in localStorage (platform-shimmed)', 'First open seeds 4 sample habits (with check-in history); "Clear samples" removes samples only'],
        },
      ],
    },
    verification: habitVerification,
    files: habitReactFiles,
    react: true,
    report: {
      zh: {
        changed: ['新建 React 工程：index.html、src/main.jsx、src/App.jsx、src/HabitRow.jsx、src/styles.css 五个文件', '打卡按日期存 localStorage（平台垫实现）；预置 4 条示例习惯（含历史打卡）与"清空示例"入口'],
        verified: ['添加习惯后列表出现该习惯', '打卡后连续天数显示为 1', '打卡记录刷新后还在'],
        unverified: ['未做：周视图、月视图与提醒推送——规格里明确不做', '连续天数只按自然日粗算，跨年与跨月的边界未专门测；建议下一步：试一句内置修改"加一个本周完成率"'],
      },
      en: {
        changed: ['Created a React project: index.html, src/main.jsx, src/App.jsx, src/HabitRow.jsx and src/styles.css', 'Check-ins are saved per date in localStorage (platform-shimmed); 4 sample habits (with history) and a "Clear samples" entry included'],
        verified: ['A habit appears in the list right after it is added', 'The streak reads 1 after a check-in', 'Check-ins survive a refresh'],
        unverified: ['Not done: weekly/monthly views and reminders — out of scope by the spec', 'Streak math is a simple calendar-day count; year and month boundaries were not specifically tested. Suggested next: try the built-in edit "add a week completion rate"'],
      },
    },
    expected: expectedOf('bf5fd233286fece5d938b1c2ad5dffeb05d403f484792b82d84d700d2e39d5e5', habitVerification),
    patches: [habitWeekRatePatch],
  }
}

export const scenarios: Scenario[] = [makeTodo(), makePomodoro(), makeHabit()]

/** match 里的词任一命中（不区分大小写）即匹配；多条命中取第一条。 */
export function matchScenario(text: string): Scenario | null {
  const t = text.toLowerCase()
  return scenarios.find((s) => s.match.some((w) => t.includes(w.toLowerCase()))) ?? null
}

export function matchPatch(scenario: Scenario, text: string): ScenarioPatch | null {
  const t = text.toLowerCase()
  return scenario.patches.find((p) => p.match.some((w) => t.includes(w.toLowerCase()))) ?? null
}

export function examples(lang: Language): string[] {
  return scenarios.map((s) => s.example[lang])
}
