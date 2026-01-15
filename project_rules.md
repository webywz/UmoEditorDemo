# 项目规范（umo-editor-demo）

本文件根据当前仓库实际代码与配置整理，作为日常开发的默认约定。

## 技术栈与工程模式

- 前端：Vue 3 + TypeScript + Vite
- 编辑器：`@umoteam/editor`
- 模块模式：`package.json` 的 `"type": "module"`，项目代码统一使用 ESM `import/export`
- 文档转换（CDN 注入全局变量）：
  - Word（DOCX）：`index.html` 引入 `mammoth.browser.min.js`，TS 内使用全局 `mammoth`
  - PDF：`index.html` 引入 `pdfjs-dist`，TS 内使用全局 `pdfjsLib`，并配置 `GlobalWorkerOptions.workerSrc`
- 后端（可选）：根目录 `server.js`（Express，ESM），文档存储在 `documents/`（JSON 文件）

## 常用命令（Windows PowerShell）

- `npm install`：安装依赖
- `npm run dev`：启动前端开发服务（Vite，通常为 http://localhost:5173）
- `npm run build`：类型检查（`vue-tsc -b`）+ 打包（`vite build`）
- `npm run preview`：预览生产构建
- `node .\server.js`：启动本地后端服务（默认 http://localhost:3000）

## 目录与职责

- `index.html`：CDN 脚本注入与全局库初始化（mammoth、pdfjs workerSrc）
- `src/main.ts`：应用入口
- `src/App.vue`：应用根组件（挂载演示组件）
- `src/components/UmoEditorDemo.vue`：演示页面容器（渲染编辑器、触发加载）
- `src/composables/useUmoDocumentLoader.ts`：核心逻辑（下载/解析/分块渲染/资源释放/本地存储防护）
- `documents/`：本地后端保存的文档内容（`*.json`）
- `.vscode/extensions.json`：推荐使用 Volar（`Vue.volar`）

## TypeScript 约定

- 严格模式：开启 `strict`、`noUnusedLocals`、`noUnusedParameters` 等（见 `tsconfig.app.json` / `tsconfig.node.json`）
- 避免 `any`：确有需要时仅用于边界层（如第三方全局对象、外部库返回值的过渡）
- 全局库声明：通过 `declare const mammoth/pfdjsLib: ...` 方式提供最小可用类型

## Vue 与组件写法

- 统一使用 Composition API + `<script setup lang="ts">`
- 组件内状态使用 `ref` / `computed` 管理；可复用逻辑优先抽到 `src/composables/` 下
- 编辑器配置通过 `const options = computed(() => ({}))` 统一输出，并用 `v-bind="options"` 传入
- 事件处理：编辑器创建完成用 `@created` 触发 ready；内容解析异常使用 `@content-error` 兜底收敛 UI 状态

## 文档转换与资源管理约定

### DOCX（mammoth）

- 使用 `mammoth.convertToHtml({ arrayBuffer }, { convertImage: ... })` 的参数顺序
- 图片处理优先走 `element.read('arrayBuffer')`，必要时兜底 `base64`，并统一转为 `Blob` + `blob:` URL
- 生成的 `blob:` URL 必须集中跟踪，并在重新加载或组件卸载时统一 `URL.revokeObjectURL` 释放

### PDF（pdfjs）

- 通过 `pdfjsLib.getDocument({ data: ArrayBuffer })` 解析
- 当前策略：逐页渲染到 canvas，再转图片插入 HTML（保证渲染稳定、减少复杂排版差异）
- `workerSrc` 约定：
  - `index.html` 内优先设置 `pdfjsLib.GlobalWorkerOptions.workerSrc`
  - 组件内 `waitForPdfjs()` 可作为兜底，避免 workerSrc 为空导致解析失败

### 编辑器渲染（大内容性能）

- HTML 进入编辑器前进行一次清理/优化（如移除注释、空段落、无意义 span、为图片补充 `loading/decoding`）
- 大 HTML 分块写入：先 `setContent`，再批量 `insertContent` 补全，期间通过 `requestAnimationFrame` / `requestIdleCallback` 让出主线程

## 本地存储与大数据约定

- 编辑器产生的大字段写入 localStorage 可能触发配额问题，演示组件会在运行时拦截并跳过超大写入
- 如需复现/调试存储行为，优先在 `UmoEditorDemo.vue` 的 onMounted 逻辑内调整拦截阈值与 key 规则
