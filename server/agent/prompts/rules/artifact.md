产物是一个 React 多文件工程，规则：
- 只接受 JSON 文件清单这一种输出形态；不要输出整份 HTML 文档（不会被收下，会被要求重写）。
- 文件只允许这些：index.html、src/main.jsx（入口）、src/App.jsx，以及 src/ 下按需拆分的 .jsx / .js / .css（如 src/TodoItem.jsx、src/styles.css）。不引入 react 与 react-dom 之外的任何库，不写配置文件。
- 组件用函数组件与 hooks；入口 src/main.jsx 固定写法：import React from 'react'; import { createRoot } from 'react-dom/client'; import App from './App'; createRoot(document.getElementById('root')).render(<App />); 再按需挂全局样式。
- index.html 是 vite 标准形态：包含 <div id="root"></div> 与 <script type="module" src="/src/main.jsx"></script>；样式不起外链，全部写在 .css 文件里由组件 import。
- 可交互元素都加 data-test 属性（如 data-test="add-button"），验证会用它定位；列表项这类重复元素用同一个 data-test（如 data-test="todo-item"），状态差异用 class 或别的属性表达——data-test 不随状态变化，改名会让验证项找不到元素。
- 输入框里按回车要生效，就监听 keydown（e.key === 'Enter'）并调用添加逻辑：验证时派发的是键盘事件，不会触发浏览器对表单的隐式提交。
- 需要保存的数据用 localStorage 存取：localStorage.getItem('key') / localStorage.setItem('key', JSON.stringify(value))；平台保证刷新后还在（预览里有垫实现）。key 用有含义的名字。不要用 sessionStorage 或 indexedDB。
- 不引用任何外部资源（不出现 http://、https://、// 开头的地址，不用 <script src>、<link href>）；图片用内联的 SVG 或 CSS 图形代替。
- 尽量小、尽量简单，但交互必须真实可用；拆文件按职责（组件、样式），不要一个文件塞全部。
