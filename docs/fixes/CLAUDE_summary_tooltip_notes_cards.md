# 悬停提示中的「笔记汇总」改为 Notes Cards

Notes-Plus 1.1.49。

需求：将悬停提示里的「笔记汇总」统一改名为 `Notes Cards`。

实现：

- `src/zotero/global-ai-sidebar.ts`：共用侧栏 `Summary` 按钮的悬停提示改为 `Notes Cards`。
- `src/zotero/summary-tab.ts`：Zotero 主工具栏入口按钮的 `tooltiptext` / `aria-label` 改为「打开 Notes Cards (Shift+N)」。
- `src/zotero/reader-enhancements.ts`：阅读器工具栏汇总按钮提示改为「Notes-Plus：查看本文 Notes Cards」。

说明：仅改悬停提示文案，菜单项、偏好设置说明、导出标题等非悬停场景保持原样。

验证：`npm run check` 通过（typecheck、20 个测试文件 106 项测试、esbuild 打包）。
