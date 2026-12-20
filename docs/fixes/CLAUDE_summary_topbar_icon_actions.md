# 顶栏按钮收纳与图标悬停提示

Notes-Plus 1.1.47。

需求：搜索框右侧只保留设置按钮，其余操作按钮移到上一行（标题行）；按钮以图标为主，鼠标悬停时再显示文字说明。

实现：

- `src/zotero/summary-tab.ts`：标题行拆为「标题 + 计数 + 范围徽标」与右侧操作组；清除筛选、分栏、添加日志、AI 助手、导出筛选、刷新移入标题行，搜索行仅保留搜索框与设置（⚙）。
- 操作按钮改为 28px 图标按钮（✕ / ▦ / ＋ / ✦ / ⇩ / ↻），通过 `data-tip` + `aria-label` 提供悬停文字；导出按钮的提示随筛选结果数量更新。
- 分栏切换改为图标外观（▦），原生 `select` 透明覆盖在图标上，保留 1–4 栏直接选择能力，悬停提示显示当前分栏。
- `addon/content/notesPlus.css`：新增 `.np-summary-heading-title` / `.np-summary-heading-actions` / `.np-heading-action` / `.np-columns-control` 与 `.np-has-tip` 悬停气泡样式；设置按钮同样支持悬停文字。

验证：`npm run check` 通过（typecheck、20 个测试文件 106 项测试、esbuild 打包）。实际悬停气泡与按钮排布需安装 1.1.47 后在 Zotero 中确认。
