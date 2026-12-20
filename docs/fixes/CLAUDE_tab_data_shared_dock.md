# 标签页故障与 MD/AI 共用侧栏

Notes-Plus 1.1.41。Fisher 报告打开 Excalidraw 时提示 `can't access property "icon", tab.data is undefined`。本机 Zotero `tabs.js` 的 `_update()` 会遍历全部标签并读取 `tab.data.icon`。1.1.40 五色管理页调用 `Zotero_Tabs.add` 时没有提供 `data`，该调用先把标签插入数组再更新标签栏，因此失败后留下的无数据标签还会使后续打开 Excalidraw 等标签失败。现为管理页提供 `data: {}`，启动时修复同一 Zotero 进程中旧版残留的 Notes-Plus 标签数据。

Notes-Plus AI 侧栏现增加 `MD Notes` 与 `Notes-Plus AI` 切换栏。阅读器 MD 按钮打开共用侧栏的 Markdown 视图；AI 工具栏按钮切换到 AI 视图。两个视图共用宽度和关闭按钮，保留各自编辑内容。阅读器的写入笔记入口也改为使用共用视图，避免再打开第二个右侧面板。偏好设置移除旧的阅读器独立面板宽度和自动展开控件。

验证使用 `npm run check` 和 XPI 完整性检查。标签修复有针对性回归测试。真实 Zotero 界面仍需安装后确认。
