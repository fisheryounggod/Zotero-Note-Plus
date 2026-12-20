# 侧栏切换标题统一为英文并移除汇总页大标题

Notes-Plus 1.1.48。

需求：共用侧栏顶部的视图切换文字统一为英文 `MD / Summary / AI`；笔记汇总页内不再显示「笔记摘录汇总」大标题。

实现：

- `src/zotero/global-ai-sidebar.ts`：切换按钮文案改为 `MD`、`Summary`、`AI`，并分别保留 `MD Notes`、`笔记汇总`、`Notes-Plus AI` 的悬停标题。
- `src/zotero/summary-tab.ts`：移除汇总页标题行中的 `h2`「笔记摘录汇总」，保留条数统计与当前文献范围徽标；右侧图标操作组不变。
- `addon/content/notesPlus.css`：删除已无用的 `.np-summary-heading h2` 样式。
- `addon/content/preferences.xhtml`、`src/zotero/reader-enhancements.ts`：相关说明文字同步为 `MD / Summary / AI`。

验证：`npm run check` 通过（typecheck、20 个测试文件 106 项测试、esbuild 打包）。实际显示需安装 1.1.48 后确认。
