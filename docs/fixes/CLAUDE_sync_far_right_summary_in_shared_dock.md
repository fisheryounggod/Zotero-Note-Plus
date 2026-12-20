# 同步图标置最右与笔记汇总并入共用侧栏

Notes-Plus 1.1.44。

需求：窗口右上角的同步图标放到最右侧；笔记汇总不再单独占一个 Zotero 标签页，而是和 MD Notes / Notes-Plus AI 一起放在右侧共用面板的顶部切换栏里。

修复：

- `tabs-toolbar.ts`：`placeNotesPlusToolbarButton()` 按「笔记汇总 → Excalidraw → Notes-Plus AI」固定顺序重排后，再把 Zotero 自带 `#zotero-tb-sync` 移到工具栏末尾，保证同步按钮始终位于窗口最右上角。
- `global-ai-sidebar.ts`：共用侧栏视图类型扩展为 `ai | md | summary`，新增「笔记汇总」切换按钮和 `summaryHost` 容器；`activateView()` 维护 `is-md-view` / `is-summary-view` 状态与三个按钮的 `aria-pressed`，进入笔记汇总时把侧栏加宽到至少 640px，离开时恢复原宽度。
- `showSummaryForWindow()`：把 `SummaryTabController.mountInto()` 挂载到共用侧栏的 `summaryHost`，支持传入 `parentItemKey` / `attachmentID`；阅读器里的「打开笔记汇总」按钮和主窗口工具栏按钮、Shift+N 都改为走这个入口。
- `summary-ai-drawer.ts`：新增 `width` getter 与 `setWidth()`，供共用侧栏在切换视图时调整宽度。
- `addon.ts` / `hooks.ts`：调整构造顺序，先建 `summaryTab` 再注入 `globalAiSidebar`；卸载窗口时调用 `summaryTab.unmount()`。
- CSS：`is-summary-view` 时隐藏 AI 内容与 MD 视图，只显示 `.np-shared-summary-view`。

测试：修正 `tests/tabs-toolbar.test.ts` 的模拟文档，补上同步按钮的注册；`npm run check` 通过（typecheck、20 个测试文件 106 项测试、esbuild 打包）。真实 Zotero 界面仍需安装 1.1.44 后确认。
