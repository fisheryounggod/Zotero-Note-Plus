# 透明画笔无透明效果修复（1.1.54）

## 现象

打开 PDF 阅读器，开启「透明画笔」后画墨迹，墨迹仍是不透明的，界面上看不到任何透明效果。

## 排查

Zotero 的墨迹渲染链路（取自 `resource/reader/reader.js`）：

1. `Page._pushInk(items, annotation)` 为每一笔压入一个 `{ kind: 'path', d, stroke, strokeWidth, cap, join }` 显示项，**不带 `opacity`**。
2. `Page._createVectorElement()` 会把显示项的 `item.opacity` 写成 SVG 的 `opacity` 属性——这就是透明度的唯一入口。
3. `Page._p2v(position)` 只读取 `rects` / `paths` / `pageIndex` / `width`，但它**不修改**传入的 `annotation.position`，所以 `_pushInk` 里拿到的仍是带 `npMarker` / `npOpacity` 的原始位置。

结论：透明度机制本身没问题，问题出在这条链路上有两个断点。

**断点一（渲染）**：1.1.53 的 `installInkMarkerRendering` 是逐页包装 `page._pushInk`。阅读器是在处理 PDF.js 的 `pagerendered` 事件时才创建 `Page` 对象并放进 `view._pages`，安装钩子时通常一页都还没有，于是首次渲染走的是未被包装的方法；补丁是否生效完全依赖事件回调的先后与 `view._pages` 的填充时机。

**断点二（元数据）**：`npMarker` / `npOpacity` 只能靠指针事件写在「正在绘制的那一笔」上。而 Zotero 提交墨迹时，若这一笔与 10 秒内、同一页、同样宽度与颜色、距离小于 50pt 的上一笔合并，走的是 `_onUpdateAnnotations([{ id, position, sortIndex }])`，`position` 取自**上一笔**的标注——这一笔上写好的透明标记会被整个丢掉。

实测本机文库：`itemAnnotations` 共 1071 条，`position` 中含 `npMarker` 的为 **0 条**；`extensions.zotero.notesplus.annotation.inkMarkerDefault` 从未被写入过用户偏好。没有元数据就没有透明度可言。

## 修改

- `src/zotero/ink-marker-renderer.ts`：改为包装 Zotero 自己的 `Page.prototype._pushInk`（所有阅读器页面共用同一份原型），因此已渲染的页面与之后才创建的页面都会生效，也不依赖 PDF.js 的页面事件。安装后主动 `page.render()` 一次重画已显示的页面（`Page.render()` 比较显示项签名，未变化的页面会自动跳过）。同时移除了对 `view._render` 的包装。
- `src/zotero/reader-enhancements.ts`：包装 `view._onAddAnnotation` 与 `view._onUpdateAnnotations`，在标注提交前把 `npMarker` / `npOpacity` 写进墨迹位置，新增与合并两条路径都覆盖；另在「新建标注」通知里补一道兜底，若入库的墨迹仍缺元数据则回写 `annotationPosition`。
- `src/zotero/ink-diagnostics.ts`：新增 `notesplus-ink.log`，写入 Zotero 数据目录，记录开关状态与元数据写入结果，便于复查。
- 顺手把绘制过程中的重绘从「重画全部页面」收窄为「只重画当前页」。

## 适用范围

透明画笔只作用于**开启之后新画的墨迹**：这些笔画会把不透明度写进标注位置，永久保持半透明；此前已有的标注保持原样，数据不被改写。未安装插件的 Zotero 原生阅读器与导出的标注截图仍按原生不透明墨迹显示。

## 验证

`npm run check`（类型检查、24 个测试文件 126 项测试、esbuild 打包）。真实 Zotero 阅读器中的透明显示仍需安装后确认；若仍无透明效果，请查看 Zotero 数据目录下的 `notesplus-ink.log`。
