# MD Notes 五色工作台

2026-12-17，版本 1.1.33。

原先五色实现只创建目录，使用正文子串猜测文献关系，且全部创建为附件。现改为 YAML 元数据解析、带 libraryID 的 zotero_items、唯一双链匹配和可重建的内存索引。目录扫描按 mtime 复用解析结果，删除文件时移除索引。损坏 YAML 单独报告，不写回该文件。绿色概念通过标题与 aliases 查重，模糊候选由用户选择。

五色面板支持类型筛选、当前文献与全库切换、搜索、关联、勾选来源、全库数量及橘色研究状态统计。普通 Markdown 创建入口继续可用。五类模板和 AI 指令可在设置中编辑。红色笔记创建 Zotero 链接附件，其余通过元数据关联，避免附件列表膨胀。重名文件追加编号，插件内创建任务串行执行。

PDF 选中文字后可创建五色笔记。面板可批量选择当前文献的文字标注生成原子笔记，保留摘录、用户评论及原文链接，重复标注按完整原文链接跳过。AI 支持元数据、标注、多文献/PDF、已选笔记输入，支持单色或全部五色 JSON 候选生成。逐条勾选、编辑后保存，生成稿标记 generated_by_ai。已有红色笔记返回原文件，已有概念提示关联，均不自动覆盖。

设置中的五色根目录支持绝对路径，默认 projects/05-Color5notes 相对于普通 Markdown 根目录。Fisher 的实际库可配置为 /Users/mac/Library/Mobile Documents/iCloud~md~obsidian/Documents/llm-wiki/projects/05-Color5notes。此次开发未改写实际库笔记。

验证见 logs/ 下的 typecheck、check 和包检查日志。测试覆盖跨库键隔离、歧义链接、别名去重、候选格式校验、重名创建与关联元数据保存。未在真实 Zotero 界面或远程 AI 服务做端到端验证。索引为内存缓存，重启或点击重建索引后恢复。AI 单次输入上限为 100000 字符，超过时要求缩小来源。PDF 菜单和弹窗布局仍需真实 Zotero 使用确认。

npm audit 发现现有开发依赖 vitest、@vitest/mocker、tinypool 的 3 项漏洞，建议另行升级 Vitest 主版本后回归，详见 logs/2026-12-17_dependency-audit.json。
