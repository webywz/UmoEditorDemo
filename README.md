# Umo Editor Demo

这是一个基于 Vue3 和 Umo Editor 的文档编辑器演示项目。

## 项目简介

Umo Editor 是一个本地化的开源文档编辑器，基于 Vue3 和 Tiptap 构建，提供类似 Microsoft Word 的在线编辑功能。

## 功能特性

- 📝 富文本编辑
- 📄 分页模式
- 🎨 经典工具栏
- 🌏 中文本地化
- ⚡ 基于 Vite 的快速开发体验

## 技术栈

- Vue 3
- TypeScript
- Vite
- Umo Editor (@umoteam/editor)

## 安装依赖

```bash
npm install
```

## 运行开发服务器

```bash
npm run dev
```

开发服务器启动后，在浏览器中打开显示的本地地址（通常是 http://localhost:5173）。

## 构建生产版本

```bash
npm run build
```

## 预览生产构建

```bash
npm run preview
```

## 项目结构

```
src/
├── components/
│   └── UmoEditorDemo.vue  # Umo Editor 组件
├── App.vue                # 主应用组件
├── main.ts                # 应用入口
└── style.css              # 全局样式
```

## 配置说明

编辑器配置位于 `src/components/UmoEditorDemo.vue` 中：

- `editorKey`: 编辑器唯一标识
- `locale`: 语言设置（zh-CN）
- `height`: 编辑器高度
- `toolbar.defaultMode`: 工具栏模式（classic）
- `page.defaultMode`: 页面模式（page）

## 相关链接

- [Umo Editor 官方文档](https://dev.umodoc.com/cn/docs/editor)
- [在线演示](https://www.umodoc.com/demo)
- [GitHub](https://github.com/umodoc/editor)
