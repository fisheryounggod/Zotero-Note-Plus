# Notes-Plus 入口图标移到窗口右上角

Notes-Plus 1.1.42。Fisher 要求把插件图标的位置改到窗口右上角、同步按钮旁边。

问题：笔记汇总、Excalidraw、Notes-Plus AI 三个入口按钮此前各自插入 `#zotero-tabs-toolbar`。汇总按钮插在 `.zotero-tb-separator` 之前，Excalidraw 与 AI 按钮插在汇总按钮之后；Excalidraw 在汇总按钮不存在时还会退回「分隔线之前」或「同步按钮之前」。三处定位逻辑分散，最终顺序取决于各自调用时机，位置也落在工具栏中部而不是窗口角落。

修复：新增 `src/zotero/tabs-toolbar.ts` 统一管理窗口标题栏按钮。`placeNotesPlusToolbarButton()` 把按钮 append 到 `#zotero-tabs-toolbar` 末尾（即同步按钮之后、窗口最右上角），再按「笔记汇总 → Excalidraw → Notes-Plus AI」的固定顺序重排三个按钮，与插入先后无关。`summary-tab.ts`、`excalidraw-tab.ts`、`global-ai-sidebar.ts` 改为调用该函数，删掉各自的定位分支；三个按钮 ID 常量收敛到新模块，消除重复定义。按钮样式是 class 驱动（`.np-toolbar-button` 等），与位置无关，无需改 CSS。

验证：`npm run check` 通过（`tsc --noEmit`、22 个测试文件 122 项测试、esbuild 打包），新增 `tests/tabs-toolbar.test.ts` 覆盖「移动到工具栏末尾」「三个按钮顺序稳定」「没有工具栏时不报错」。真实 Zotero 界面仍需安装 1.1.42 后确认。
