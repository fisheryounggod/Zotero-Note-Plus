import { describe, expect, it } from "vitest";
import { hasMarkdownSyntax, renderMarkdownToHtml, stripHtmlToPlainText } from "../src/core/markdown";

describe("markdown", () => {
  it("renders headings, inline formatting, highlight, and task lists", () => {
    const md = [
      "## 核心发现",
      "",
      "这是 **加粗**、*斜体*、~~删除~~、==重点==、H~2~O、x^2^ 与 `code`。",
      "",
      "- [x] 已完成任务",
      "- [ ] 待办任务",
    ].join("\n");

    const html = renderMarkdownToHtml(md);
    expect(html).toContain("<h2>核心发现</h2>");
    expect(html).toContain("<strong>加粗</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>删除</del>");
    expect(html).toContain('<mark class="np-hl">重点</mark>');
    expect(html).toContain("<sub>2</sub>");
    expect(html).toContain("<sup>2</sup>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("disabled checked");
  });

  it("renders images (standard Markdown and Obsidian wiki embeds)", () => {
    const html = renderMarkdownToHtml(
      '![架构图](https://example.com/a.png "图1")\n\n![[/Users/mac/pic.png|320]]',
    );
    expect(html).toContain('<img class="np-md-img" src="https://example.com/a.png"');
    expect(html).toContain('title="图1"');
    expect(html).toContain('src="file:///Users/mac/pic.png"');
    expect(html).toContain('style="max-width:320px"');
  });

  it("renders syntax-highlighted fenced code blocks with copy button", () => {
    const md = "```python\ndef reg(x):\n    # OLS\n    return 42\n```";
    const html = renderMarkdownToHtml(md);
    expect(html).toContain("np-code-wrap");
    expect(html).toContain("np-tok-kw");
    expect(html).toContain("np-tok-com");
    expect(html).toContain("np-tok-num");
    expect(html).toContain("data-np-code-copy");
  });

  it("renders inline and display LaTeX math into native MathML via KaTeX", () => {
    const md = [
      "行内公式 $E = mc^2$、括号公式 \\(\\hat{\\beta}_1 = \\frac{\\sum (x_i - \\bar{x}) y_i}{\\sum (x_i - \\bar{x})^2}\\) 与集合 $\\{x_1, x_2\\}$。",
      "",
      "带空格行内公式 $ \\sigma^2 = E[(X-\\mu)^2] $，价格 $100 与 $200 不应误判为公式。",
      "",
      "$$\n\\hat{\\beta} = (X'X)^{-1}X'y\n$$",
    ].join("\n");
    const html = renderMarkdownToHtml(md);
    expect(html).toContain("np-math-inline");
    expect(html).toContain("np-math-block");
    expect(html).toContain("<math");
    expect(html).toContain("</math>");
    expect(html).not.toContain("\\(\\hat");
    expect(html).not.toContain("$E = mc^2$");
    expect(html).not.toContain("$\\{x_1");
    expect(html).toContain("$100");
    expect(html).toContain("$200");
  });

  it("renders Mermaid flowchart, sequenceDiagram, pie, and mindmap to offline SVG", () => {
    const flow = renderMarkdownToHtml("```mermaid\ngraph LR\n  A[冲击] -->|传导| B(利率)\n  B --> C{产出}\n```");
    expect(flow).toContain("np-mermaid-wrap");
    expect(flow).toContain("<svg class=\"np-mermaid-svg\"");
    expect(flow).toContain("冲击");
    expect(flow).toContain("传导");

    const seq = renderMarkdownToHtml("```mermaid\nsequenceDiagram\n  央行->>市场: 降息\n  市场-->>央行: 预期调整\n```");
    expect(seq).toContain("<svg class=\"np-mermaid-svg\"");
    expect(seq).toContain("降息");

    const pie = renderMarkdownToHtml('```mermaid\npie\n  title 样本分布\n  "发达" : 40\n  "新兴" : 60\n```');
    expect(pie).toContain("<svg class=\"np-mermaid-svg\"");
    expect(pie).toContain("样本分布");

    const mind = renderMarkdownToHtml("```mermaid\nmindmap\n  root((货币政策))\n    利率渠道\n    汇率渠道\n```");
    expect(mind).toContain("<svg class=\"np-mermaid-svg\"");
    expect(mind).toContain("利率渠道");
  });

  it("renders GFM tables and Obsidian callouts safely", () => {
    const md = [
      "| 变量 | 系数 |",
      "| :--- | ---: |",
      "| GPR | -0.42 |",
      "",
      "> [!TIP] 提示",
      "> 注意变量内生性",
    ].join("\n");
    const html = renderMarkdownToHtml(md);
    expect(html).toContain("<table>");
    expect(html).toContain('style="text-align:right"');
    expect(html).toContain('data-callout="tip"');
    expect(html).toContain("注意变量内生性");
  });

  it("escapes unsafe HTML tags and detects Markdown syntax", () => {
    const html = renderMarkdownToHtml('<script>alert("xss")</script> [ok](https://example.com)');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a href="https://example.com"');
    expect(hasMarkdownSyntax("plain academic excerpt")).toBe(false);
    expect(hasMarkdownSyntax("includes $x^2$ and ==mark==")).toBe(true);
  });

  it("strips HTML note content cleanly to plain text", () => {
    expect(stripHtmlToPlainText("<h1>标题</h1><p>第一行<br/>第二行</p>")).toBe("标题\n第一行\n第二行");
  });

  it("renders YAML frontmatter, relative baseDir images, and wikilinks", () => {
    const md = [
      "---",
      'title: "Paper A"',
      "year: 2025",
      "---",
      "",
      "见 [[相关笔记|概念说明]] 与 [译文](paper.zh.md)。",
      "",
      "![图1](images/fig1.png)",
      "",
      "![[images/fig2.png|280]]",
    ].join("\n");
    const html = renderMarkdownToHtml(md, { baseDir: "/Users/mac/MdNotes" });
    expect(html).toContain('<details class="np-frontmatter">');
    expect(html).toContain("属性 (2)");
    expect(html).toContain('data-np-wikilink="相关笔记"');
    expect(html).toContain(">概念说明</a>");
    expect(html).toContain('data-np-wikilink="paper.zh.md"');
    expect(html).toContain('src="file:///Users/mac/MdNotes/images/fig1.png"');
    expect(html).toContain('src="file:///Users/mac/MdNotes/images/fig2.png"');
    expect(html).toContain('style="max-width:280px"');
  });

  it("supports Obsidian foldable callouts, tags, comments, nested lists, and footnotes", () => {
    const md = [
      "这是一段带 #资本流动/实证 标签和 %%隐藏注释%% 的文本[^1]。",
      "",
      "> [!abstract]- 摘要",
      "> 折叠摘要正文",
      "",
      "- 一级条目",
      "  - 二级子条目",
      "  - [ ] 待办子项",
      "",
      "[^1]: 脚注详细说明",
    ].join("\n");
    const html = renderMarkdownToHtml(md, { interactiveTasks: true });
    expect(html).toContain('<span class="np-md-tag">#资本流动/实证</span>');
    expect(html).not.toContain("隐藏注释");
    expect(html).toContain('<details class="np-callout np-callout-foldable" data-callout="abstract" data-callout-group="abstract">');
    expect(html).toContain("<ul><li>一级条目<ul><li>二级子条目</li>");
    expect(html).toContain('data-np-task-index="0"');
    expect(html).not.toContain("disabled");
    expect(html).toContain('class="np-fn-ref"');
    expect(html).toContain('<section class="np-footnotes">');
    expect(html).toContain("脚注详细说明");
  });

  it("renders safe inline styling tags (<mark>, <u>, <span>) for SideMark/Obsidian while blocking XSS", () => {
    const md = [
      '> <mark style="background: rgba(46, 168, 229, 0.26);">蓝色**高亮**文本</mark>',
      '> <u style="text-decoration-color: #5fb236; text-decoration-thickness: 2px;">绿色下划线</u>',
      '> <span style="color: #ff6666; background: url(javascript:alert(1))">红色便签</span>',
      '<mark onclick="alert(1)" style="background: red">坏标签</mark>',
      '<mark style="background: rgba(255, 212, 0, 0.36);"><script>alert(1)</script></mark>',
    ].join("\n\n");

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('<mark style="background: rgba(46, 168, 229, 0.26)">蓝色<strong>高亮</strong>文本</mark>');
    expect(html).toContain('<u style="text-decoration-color: #5fb236; text-decoration-thickness: 2px">绿色下划线</u>');
    expect(html).toContain('<span style="color: #ff6666">红色便签</span>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<mark onclick");
    expect(html).toContain("&lt;mark onclick=");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(hasMarkdownSyntax('<mark style="background: rgba(46, 168, 229, 0.26);">hi</mark>')).toBe(true);
  });

  it("preserves explicit multi-blank-line gaps without adding spacers for normal paragraph breaks", () => {
    expect(renderMarkdownToHtml("第一段\n\n第二段")).not.toContain("np-md-blank-gap");
    expect(renderMarkdownToHtml("第一条摘录\n\n\n第二条摘录")).toContain('<div class="np-md-blank-gap" aria-hidden="true"></div>');
  });

  it("renders rich safe HTML tags (<b>, <i>, <font>, <kbd>, <details>, <a>) and entities while blocking XSS", () => {
    const md = [
      "<b>GPR &rarr; 商品期货</b>",
      "",
      '<i>斜体</i> 与 <font color="#2563eb">蓝色</font> 与 <kbd>Shift+A</kbd> 与 <a href="easyread://open?id=abc">跳回原文</a>',
      "",
      "<details open>",
      "<summary><b>展开推导</b></summary>",
      "- 第一步：**构建模型**",
      "</details>",
      "",
      '<b onclick="alert(1)">恶意加粗</b> <a href="javascript:alert(1)">恶意链接</a>',
    ].join("\n");

    const html = renderMarkdownToHtml(md);
    expect(html).toContain("<b>GPR &rarr; 商品期货</b>");
    expect(html).toContain("<i>斜体</i>");
    expect(html).toContain('<span style="color: #2563eb">蓝色</span>');
    expect(html).toContain("<kbd>Shift+A</kbd>");
    expect(html).toContain('<a href="easyread://open?id=abc"');
    expect(html).toContain('<details class="np-html-details" open><summary><b>展开推导</b></summary>');
    expect(html).toContain("<strong>构建模型</strong>");
    expect(html).not.toContain("<b onclick");
    expect(html).toContain("&lt;b onclick=");
    expect(html).not.toContain('<a href="javascript:');
    expect(html).toContain("&lt;a href=");
    expect(hasMarkdownSyntax("<b>GPR → 商品期货</b>")).toBe(true);
    expect(hasMarkdownSyntax("- **adjective** 有关的")).toBe(true);
  });

  it("preserves loose nested Markdown lists (Obsidian dictionary/summary style) with blank lines", () => {
    const md = [
      "**pertinent** UK /ˈpɜː.tɪ.nənt/ US /ˈpɝː.tən.ənt/",
      "",
      "- **adjective** 有关的，直接相关的 — *relating directly to the subject being considered*",
      "",
      "  - a pertinent question/remark（切中要害的问题／评论）",
      "",
      "  - Chapter One is pertinent to the post-war period.（第一章讲述的是战后时期。）",
    ].join("\n");

    const html = renderMarkdownToHtml(md);
    expect(html).toContain("<strong>pertinent</strong>");
    expect(html).toContain('<ul class="np-list-loose"><li><strong>adjective</strong>');
    expect(html).toContain("<em>relating directly to the subject being considered</em>");
    // Child bullets must remain nested inside the parent <li>!
    expect(html).toContain('<ul class="np-list-loose"><li>a pertinent question/remark');
    expect(html).toContain("</li><li>Chapter One is pertinent to the post-war period.");
  });
});
