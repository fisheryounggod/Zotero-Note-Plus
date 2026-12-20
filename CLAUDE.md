# Zotero-Note-Plus 项目约定

仓库与插件展示名为 `Zotero-Note-Plus`（为保持 Zotero 已有配置平滑升级，`addonID` 保留 `notes-plus@fisher.zotero`，`prefsPrefix` 保留 `extensions.zotero.notesplus`）。构建使用 npm run check。分析与回归输出存于 logs/，该目录不提交。每次功能修改后打包递增 patch 版本。项目修复记录维护于 FIXES.md 和 docs/fixes/。

Gecko PathUtils.join 的后续参数必须是单独名称，多层相对路径需先拆分。

MD Notes 布局保持正文优先，显示模式使用单一选择框。实时预览采用块级编辑，详见 [实现记录](docs/fixes/CLAUDE_md_notes_layout_and_live_preview.md)。

阅读器的 MD Notes 与 Notes-Plus AI 共用右侧面板，可在顶部切换。Zotero 自定义标签页 `Zotero_Tabs.add` 必须传入 `data` 对象。详见 [标签页修复与共用面板](docs/fixes/CLAUDE_tab_data_shared_dock.md)。主窗口右侧共用面板的顶部切换栏同时包含笔记汇总视图，详见 [同步图标置最右与笔记汇总并入共用侧栏](docs/fixes/CLAUDE_sync_far_right_summary_in_shared_dock.md)。

Notes-Plus 在 Zotero 主窗口标题栏的入口按钮（笔记汇总、Excalidraw、AI）统一放在右上角，位于 Zotero 同步按钮之前；同步按钮始终固定在最右端，插入逻辑见 [tabs-toolbar.ts](src/zotero/tabs-toolbar.ts)。

透明画笔只在墨迹显示项上渲染，不得改写 PDF.js 的通用页面渲染函数；渲染包装 Zotero 自己的 `Page.prototype._pushInk` 与 `_applyDisplayList`（仅在存在 `blend` 项时分组设置 `mix-blend-mode: multiply`），每个阅读器 iframe 分别安装，不逐页包装、也不包装 `view._render`；不透明度必须同时写入 `npMarker` / `npOpacity` 与 `_myZoteroOpacity`（与 Obsidian My Zotero 双向兼容），新增与合并路径都要保留；直线/圆形/透明模式提交前需清空 `view._lastAddedInkAnnotationID` 防止 Zotero 10s/50pt 自动误合并；点击直线或透明按钮自动启用画笔，点击 Zotero 原生画笔按钮退出特殊模式切回普通墨迹。详见 [透明墨迹渲染范围收敛](docs/fixes/CLAUDE_ink_marker_rendering_scope.md)、[透明画笔无透明效果修复](docs/fixes/CLAUDE_ink_marker_transparency_fix.md)、[多阅读器修复](docs/fixes/CLAUDE_ink_marker_reader_instances.md)与[画笔增强工具全面修复](docs/fixes/CLAUDE_ink_brush_parity_with_my_zotero.md)。

五色笔记（red / yellow / green / blue / orange）功能已于 1.1.43 整体移除，相关模块、入口与偏好项不再维护。docs/fixes/ 中的五色记录仅为历史版本留档，详见 [移除记录](docs/fixes/CLAUDE_remove_five_color_notes.md)。
