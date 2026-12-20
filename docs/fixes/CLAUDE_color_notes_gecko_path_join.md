# 五色目录 PathUtils.join 报错

版本 1.1.34，2026-12-17。

Fisher 在 Zotero 界面遇到 PathUtils.join: Could not append to path: NS_ERROR_FILE_UNRECOGNIZED_PATH。五色默认相对目录 projects/05-Color5notes 被整体当作一个路径名称追加。Gecko 的路径接口需逐个追加目录名称，而早期测试使用宽松的 POSIX 拼接模拟，未覆盖该差异。

修复位于 src/zotero/color-note-store.ts 的 root()。相对目录按分隔符拆成单独名称后传给 PathUtils.join，绝对路径直接保留，去除末尾分隔符以稳定索引相对路径。含 .. 的配置会给出明确提示。没有修改用户配置或实际笔记。

回归将 PathUtils.join 测试替身收紧为拒绝带分隔符的后续参数，先确认旧调用能复现截图错误，再验证默认多层目录解析、iCloud 空格路径及末尾斜杠处理。类型检查、19 个测试文件共 107 项测试、构建、XPI 压缩包完整性通过。输出见 logs/2026-12-17_color-path-fix-check.log 与 logs/2026-12-17_color-path-fix-package.log。尚未在真实 Zotero 界面重测。
