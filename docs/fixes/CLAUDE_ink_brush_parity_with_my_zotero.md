# 画笔增强工具全面对齐 Obsidian My Zotero 与缺陷修复（1.1.57）

## 对比排查结论

对照 Obsidian My Zotero（`my-zobdian`）与 Zotero 原生 `resource/reader/reader.js`，发现 Zotero Notes-Plus 画笔增强工具存在以下核心缺陷与功能断层：

1. **与 Obsidian My Zotero 透明画笔元数据不互通**：My Zotero 将透明度存为 `annotationPosition._myZoteroOpacity`（实测本机 Zotero 库已有 134 条该格式批注），而 Notes-Plus 只读写 `npMarker` / `npOpacity`，导致 My Zotero 的透明笔迹在 Zotero 中显示为不透明、反之亦然；且 `mergeInkPositions` 合并墨迹时会丢弃透明标记。
2. **浅色模式缺少 `mix-blend-mode: multiply`**：Zotero 原生 `Page._applyDisplayList` 把所有矢量路径放进同一个无混合模式的 `<svg class="overlayVector">`，导致半透明高亮画在黑字上发灰遮字；My Zotero 在浅色模式下按 `item.blend` 分组 `<svg>` 并设置 `mix-blend-mode: multiply`。
3. **直线按钮与原生画笔按钮存在交互死循环**：点击工具栏直线按钮只切换布尔值而不切到 `ink` 工具；用户再点 Zotero 原生画笔时，捕获监听反而把直线约束关闭。
4. **Zotero 10 秒 / 50pt 自动合并破坏直线与透明模式**：连续画两条相邻直线（间距通常 12–16pt < 50pt）时，Zotero `_handlePointerUp` 会静默走 `_onUpdateAnnotations` 合并到上一条，导致直线计数卡在 1、取消划线失灵，也会使透明与普通笔迹互相污染。
5. **直线落笔坐标、`smoothPath` 变形与 `shape: "line"` 缺失**：松笔未读取最终坐标；Zotero 的 `chaikinSmoothing` 会把 2 点直线膨胀成 10+ 点；从未写 `position.shape = "line"`；跨页合并后的 `pagePositions` 在 Zotero 原生 `Page._pushInk` 与 `_getPageAnnotations` 中不会渲染。
6. **直线工作流细节缺失**：新画直线时不隐藏浮动提示条；完成/取消按钮及自动复归指针漏用 `cloneInto` 跨 compartment 传参；提取文字未清洗中文 PDF 字距空格与断词连字符；缺少画笔颜色/粗细按模式独立记忆与 Zotero 原生颜色下拉菜单集成。

## 修复内容

- **`src/core/ink-marker.ts`**：`markerOpacity()` 同时识别 `_myZoteroOpacity`（`< 1`）与 `npMarker` / `npOpacity`；`setMarkerPosition()` 双向写入三字段；`applyMarkerToInkDisplayItem()` 在浅色模式下附带 `blend: "multiply"`。
- **`src/core/ink-utils.ts`**：新增 `cleanInkLineText()` 并接入 `extractInkLineText()`；新增 `getInkPositionForPage()` / `inkPositionAffectsPage()`；`constrainInkPathToLine()` 支持 `pointerup` 终坐标覆盖；`mergeInkPositions()` 在合并全透明笔迹时保留透明标记。
- **`src/zotero/ink-marker-renderer.ts`**：同 iframe 原型引用计数包装 `Page.prototype._pushInk` 与 `_applyDisplayList`（仅在含 `blend` 矢量项时按混合模式分组 `<svg>` 并设 `mix-blend-mode`，其余走原方法）；支持跨页 `pagePositions` 渲染（`_pushInk` + `view._getPageAnnotations`）；首次 `pagerendered` 补丁生效时刷新全部已建页面。
- **`src/zotero/reader-enhancements.ts`**：
  - 点击直线 / 透明高亮按钮立即切入 `ink` 工具并恢复该模式独立记忆的颜色与粗细（支持「透明 + 直线」组合为透明直线高亮）；点击原生画笔退出特殊模式切回普通画笔；点击高亮/下划线/便签/文本/截图等原生工具同步取消激活态。
  - 注册 `createColorContextMenu` 监听，在 Zotero 原生颜色/粗细菜单中提供透明高亮画笔、直线约束、圆形画笔开关与不透明度快捷档位（25%/35%/50%/65%/自定义）；右键工具栏透明按钮亦可快速修改不透明度。
  - 完善 `mousedown`（冒泡）/ `pointermove`（冒泡）/ `pointerup`（捕获）/ `_onAddAnnotation` 链路：落笔即标记透明度无闪烁、终坐标收尾、还原精确 2 点直线或 65 点圆形并写入 `position.shape`、提交前清空 `view._lastAddedInkAnnotationID` 阻止 10s/50pt 误合并。
  - 修复直线提示条：新划线立即隐藏提示、阻止 `mousedown`/`pointerdown` 冒泡、所有 `setTool` 统一走 `cloneInto` 安全封装，完成后在边注中定位该条标注。

## 验证

- `npm run check`（`tsc --noEmit` + 25 个测试文件 138 项测试 + esbuild 打包生成 `dist/notes-plus-1.1.57.xpi`）。
