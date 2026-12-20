# 快捷筛选行横向滚动与隐藏选项

Notes-Plus 1.1.46。

需求：搜索栏下方的快捷筛选/排序行改为可左右滑动的一行，并提供隐藏该行的选项，进一步降低顶部占用。

实现：

- `addon/content/notesPlus.css`：`.np-icon-filters` 改为 `flex-wrap: nowrap` + `overflow-x: auto`，子项 `flex: 0 0 auto` 横向排列可滚动；增加 `[hidden] { display: none }`。
- `src/zotero/summary-tab.ts`：新增偏好 `summary.iconFiltersHidden`（默认关）。格式与排版设置行（⚙）内新增「隐藏快捷筛选行」复选框，切换即写入偏好并显示/隐藏筛选行；重新打开侧栏时按偏好恢复。
- `.np-typography-row` 补充复选框标签样式。

验证：`npm run check` 通过（typecheck、20 个测试文件 106 项测试、esbuild 打包）。实际滑动与隐藏效果需安装 1.1.46 后在 Zotero 中确认。
