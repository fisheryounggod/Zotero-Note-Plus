# PDF 批注乱码解码与一键写回修复

Notes-Plus 1.1.50。

问题：部分 PDF 批注显示为 `þÿ...` 乱码。根因是 Zotero 10.0.1 的 PDF worker 在解析 UTF-16BE `/Contents` 时遇到孤立代理项，严格 `TextDecoder({ fatal: true })` 失败后回退到 PDFDocEncoding 字节映射，将每个 UTF-16 字节存成了 Latin-1 字符。

实现（仅修改 Notes-Plus，不直接改 Zotero 数据库）：

- 新增纯工具 `src/core/annotation-comment-encoding.ts`：识别 `þÿ` / `ÿþ` 前缀，按 pdf.js `PDFStringTranslateTable` 反向还原字节，宽松解码 UTF-16BE/LE 并过滤无法恢复的孤立代理项。
- `src/zotero/annotation-store.ts`：读取批注、合并批注和汇总记录时自动解码（仅显示，不改库）；新增 `repairGarbledAnnotationComments({ libraryID })`，扫描真实乱码批注后通过 `item.saveTx()` 写回，逐条统计成功与失败。
- 其余直接读取 `item.annotationComment` 的路径（`reader-enhancements.ts` 的汇总映射与侧边栏引用、`excalidraw-tab.ts`）也接入同一解码函数。
- `src/zotero/summary-tab.ts` + `addon/content/notesPlus.css`：仅当当前库检测到乱码批注时，在列表上方显示提示条与「一键写回修复」按钮；点击后写回并重新加载，手动编辑或 AI 写入批注后同步清除对应标记。
- `src/core/summary-filter.ts`：`SummaryRecord` 增加 `commentGarbled?` 标记。
- 测试：`tests/annotation-comment-encoding.test.ts` 覆盖代理对、孤立代理项、PDFDocEncoding 特殊字节、UTF-16LE 及真实数据库样本。

验证：用临时数据库副本中的 38 条乱码批注跑解码函数，38 条全部还原为可读文本（35 条外部 PDF 批注完整还原；3 条原生批注因原始控制字节已丢失，仅部分还原但仍可读）。`npm run check` 通过（typecheck、21 个测试文件 112 项测试、esbuild 打包）。
