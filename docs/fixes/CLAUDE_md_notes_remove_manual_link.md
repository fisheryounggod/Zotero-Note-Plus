# MD Notes 手动关联文件入口移除

Notes-Plus 1.1.39。Fisher 报告点击「关联文件」后出现 `Could not convert JavaScript argument arg 0 [nsIFilePicker.init]`。按要求移除 MD Notes 工具栏及空白页中的手动关联按钮，并删去对应的文件选择器调用。设置说明同步调整。默认路径自动识别现有 Markdown 文件以及已关联附件的读取流程仍保留。

验证使用 `npm run check`，检查类型、测试与 XPI 构建；检查构建版本和文件内容。真实 Zotero 界面的交互仍需安装 XPI 后确认。
