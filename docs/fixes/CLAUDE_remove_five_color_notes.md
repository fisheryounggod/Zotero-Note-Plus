# 移除五色笔记功能

Notes-Plus 1.1.43。Fisher 要求删除五色笔记（red / yellow / green / blue / orange）相关功能，但保留阅读器 MD Notes 与 Notes-Plus AI 共用右侧面板的改动。

移除范围：

- 核心模块 `src/core/color-notes.ts`、`color-note-index.ts`、`color-note-move.ts`，面板与存储 `src/zotero/color-note-panel.ts`、`color-note-store.ts`、`color-note-graph.ts`。
- MD Notes 侧栏的「笔记库」按钮及其跳转逻辑，`Zotero_Tabs.add` 的五色管理标签页类型 `notesplus-color-notes`。
- 文献右键菜单「打开五色笔记管理」、Zotero 工具栏「五色笔记」按钮。
- 阅读器选中文本浮动条上的「创建五色笔记」按钮与类型下拉框。
- 偏好设置中的「五色笔记根目录」输入框与「五色模板与 AI Prompt」折叠块，以及 `md.colorFolder`、`md.colorTemplate.*`、`md.colorPrompt.*` 偏好读取。
- 对应样式：`.np-color-panel`、`.np-color-manager*`、`.np-color-graph*`、`.np-color-workspace*`、`.np-color-row` 等。笔记汇总工具栏的标注颜色筛选 `.np-color-filters` 与 `.np-color-dot-btn` 保留，它们服务的是标注颜色，与五色笔记无关。

保留范围：MD Notes 侧栏的新建、模板、Obsidian 打开、双链跳转、标签页打开等功能不变；阅读器的 MD Notes 与 Notes-Plus AI 共用侧栏（见 [标签页故障与共用面板](CLAUDE_tab_data_shared_dock.md)）完整保留；`Zotero_Tabs.add` 必须传 `data` 的修复与启动时的标签数据修复保留。

双链跳转改为只经 `MdNotesStore.resolveWikilinkPath` 解析（当前笔记目录与本地 .md 根目录）；此前还有一条针对五色索引的回退路径，已随之删除。无法解析的链接仍回退到 Obsidian 打开，由 Obsidian 自行解析。

`docs/fixes/` 下 1.1.33–1.1.40 的五色实现记录作为历史版本记录保留，不再作为当前实现依据。

验证使用 `npm run check`（类型检查、106 项测试、XPI 构建）。真实 Zotero 界面中五色入口的消失与 MD/AI 共用面板的保留仍需安装 XPI 后确认。
