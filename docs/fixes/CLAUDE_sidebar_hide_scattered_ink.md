# 左侧批注栏与边注默认隐藏零散画笔片段及透明缩略图修复（1.1.58）

## 现象

用透明高亮画笔在 PDF 上划重点后，虽然正文页面已经正常显示为半透明正片叠底高亮，但 Zotero 左侧批注栏会为每一小段笔迹生成一张卡片，不仅刷屏，而且缩略图还是不透明实心黄条遮挡文字。

## 方案（对照 Obsidian My Zotero）

1. **默认隐藏无批注、无摘录文字、无标签的零散画笔（`ink`）卡片**：
   - 在 `src/core/ink-marker.ts` 新增 `isScatteredInkAnnotation()`：仅当 `type === "ink"` 且无 `comment`、无 `text`（含 Zotero DB 中直线提取的 `annotationText`）、无 `tags` 时判定为零散画笔。
   - **不修改 `AnnotationManager` 的 `_hidden` 过滤器**（避免把 PDF 页面本身的笔迹隐藏掉），而是通过自定义属性 `data-np-hidden-ink="1"` + CSS 隐藏 `#annotations` 中的对应卡片（React 重绘 `className` 不会覆盖自定义属性），并由 `MutationObserver` 与 Zotero Notifier 自动同步。
   - 在 `#annotationsView` 顶部插入一行紧凑切换条（`已隐藏 N 条零散画笔 [显示]`），存在零散画笔时才出现，随时可一键展开/收起；Notes-Plus 设置页同步新增 `annotation.hideSidebarInk` 开关（默认开启）。
   - `src/zotero/margin-comments.ts` 同步遵循 `annotation.hideSidebarInk`，避免空画笔卡片刷屏边注区；有批注、有摘录文字、有标签或手动定位的笔迹照常显示。
2. **修复透明画笔缩略图不透明遮字**：
   - 在 `src/zotero/ink-marker-renderer.ts` 按阅读器 iframe 原型引用计数包装 `PDFRenderer.prototype._renderAnnotationImage`，仅对含透明标记的 `ink` 标注在 `ctx.stroke()` 期间应用 `ctx.globalAlpha = opacity` 与 `ctx.globalCompositeOperation = "multiply"`，新生成的画笔缩略图文字清晰可见。

## 验证

- `npm run check`（`tsc --noEmit` + 25 个测试文件 141 项测试全绿 + esbuild 打包生成 `dist/notes-plus-1.1.58.xpi`）。
