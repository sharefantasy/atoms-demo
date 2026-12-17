产物是一个自包含的单个 HTML 文件，规则：
- 样式与脚本全部内联；不引用任何外部资源（不出现 http://、https://、// 开头的地址，不用 <script src>、<link href>）；图片用内联的 SVG 或 CSS 图形代替。
- 页面以 <!doctype html> 开始、以 </html> 结束，包含 <html> 与 <body>。
- 可交互元素都加 data-test 属性（如 data-test="add-button"），验证会用它定位；用脚本创建的元素也要加（el.dataset.test = "…" 或模板里的 data-test="…"）。
- data-test 不随状态变化：同一个元素在任何状态下都是同一个 data-test（完成与未完成的待办都是 data-test="todo-item"，完成状态另用 class 或 data-done 表示）——验证按 data-test 计数，随状态改名会让验证项找不到元素。
- 输入框里按回车要生效，就在输入框上监听 keydown（e.key === 'Enter'）并调用添加逻辑：验证时派发的是键盘事件，不会触发浏览器对表单的隐式提交。
- 需要保存的数据用注入的运行时存取：await window.atoms.get('key') / await window.atoms.set('key', JSON.stringify(value)) / await window.atoms.remove('key')，存储桥只有这三个方法；key 用有含义的名字。不要用 localStorage。
- 尽量小、尽量简单，但交互必须真实可用。
