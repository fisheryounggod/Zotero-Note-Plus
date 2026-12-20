# 写回修复去除【译】与批量正则替换

Notes-Plus 1.1.51。

需求：
- 一键写回修复乱码批注时，统一去除「【译】」标记。
- 增加批量文字正则替换，例如批量去除【译】。

实现：
- 新增 `src/core/text-regex.ts`：`stripTranslationMarkers()` 去除 `【译】`、`【 译】` 等带空格的写法；`applyRegexReplacement()` 提供全局 JavaScript 正则替换与错误处理。
- `src/zotero/annotation-store.ts`：`repairGarbledAnnotationComments()` 在解码后调用 `stripTranslationMarkers()`，写回时不再保留【译】标记；提示条同步说明该行为。
- `src/zotero/summary-tab.ts`：批量选择栏新增「正则替换 (N)」按钮，弹窗支持设置查找正则、替换内容、作用范围（批注 / 摘录，默认均勾选）、实时匹配数量预览，以及「示例：去除【译】」快捷填入；执行时区分批注与摘录字段分别保存，并处理日志条目、乱码修复标记与错误提示。
- `addon/content/notesPlus.css`：新增正则替换弹窗样式。
- 新增 `tests/text-regex.test.ts`。

验证：
- 对临时数据库副本的 38 条乱码批注执行「解码 + 去除【译】」后，38 条均发生变化且无残留 `【译】`/`【 译】` 标记。
- `npm run check` 通过（typecheck、22 个测试文件 120 项测试、esbuild 打包）。
