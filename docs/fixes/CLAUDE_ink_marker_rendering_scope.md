# 透明墨迹渲染范围收敛与原生画笔退出模式（1.1.53）

1.1.52 为透明画笔在 PDF 阅读器里包了一层通用的页面重绘函数（改写 `view._render`），影响范围过大：任何一次页面渲染都会触发额外重绘，可能与 PDF.js 自身的渲染时机冲突。

现改为只针对墨迹显示项的最小介入：

- 新增 `src/zotero/ink-marker-renderer.ts` 的 `installInkMarkerRendering(view)`：逐页包装该页的 `page._pushInk`，只对本次新增的墨迹显示项应用 `applyMarkerToInkDisplayItem`（透明与不透明度），普通 Zotero 墨迹标注不受影响。
- 不再改写 `view._render`。页面渲染完成后通过 PDF.js 事件总线的 `pagerendered` 事件触发一次该页的 `page.render()`，让懒加载页与重开 PDF 后同样读取标注属性；每页只补画一次（`__npMarkerRefreshed` 标记）。
- 安装函数返回卸载函数，关闭阅读器时还原所有被包装的 `_pushInk` 并移除事件监听。

2. 原生画笔按钮不会退出插件的直线约束／透明画笔模式，用户点回 Zotero 自带画笔后仍处于插件模式。现新增 `attachNormalInkButton()`：在阅读器文档上以捕获阶段监听点击，当命中 Zotero 原生墨迹按钮 `.toolbar .toolbar-button.ink` 且插件的透明画笔或直线约束处于开启状态时，拦截该次点击、关闭这两个模式，并把工具重置为普通墨迹（`setTool({ type: "ink", size: 2 })`）。两个模式都未开启时不拦截，原生按钮行为不变。

验证使用 `npm run check`（类型检查、23 个测试文件 122 项测试、esbuild 打包）。真实 Zotero 界面中透明墨迹的显示、懒加载页的补画，以及点击原生画笔后的模式退出仍需安装后确认。
