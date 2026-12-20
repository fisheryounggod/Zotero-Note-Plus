import { describe, expect, it } from "vitest";
import {
  buildZoteroAppendEntryHtml,
  buildZoteroBacklink,
  buildZoteroMergedNoteHtml,
  exportRecordsToHtml,
  exportRecordsToMarkdown,
  formatGroupedRecordsForLocalMd,
  formatRecordForSideMark,
  formatSelectionForSideMark,
  formatSingleRecordMarkdown,
  insertHtmlIntoZoteroNote,
} from "../src/core/export";
import type { SummaryRecord } from "../src/core/summary-filter";

const sample: SummaryRecord = {
  uid: "1:ANN1",
  itemID: 1,
  key: "ANN1",
  libraryID: 1,
  attachmentID: 10,
  attachmentKey: "ATT1",
  parentItemID: 100,
  parentTitle: "Deep Work",
  authors: ["Cal Newport"],
  authorDisplay: "Cal Newport",
  year: "2016",
  collectionKeys: [],
  format: "PDF",
  annotationType: "highlight",
  color: "#ffd400",
  text: "Deep work is valuable, rare, and meaningful.",
  comment: "**核心主张**",
  tags: ["专注", "方法论"],
  pageLabel: "14",
  sortIndex: "00014",
  dateAdded: 1700000000000,
  dateModified: 1700000000000,
  readOnly: false,
};

describe("export", () => {
  it("builds valid zotero://open-pdf backlink", () => {
    expect(buildZoteroBacklink(sample)).toBe("zotero://open-pdf/library/items/ATT1?page=14&annotation=ANN1");
  });

  it("formats single and batch Markdown with quotes, comments, tags, and backlinks", () => {
    const single = formatSingleRecordMarkdown(sample);
    expect(single).toContain("> Deep work is valuable");
    expect(single).toContain("**核心主张**");
    expect(single).toContain("#专注 #方法论");
    expect(single).toContain("zotero://open-pdf/library/items/ATT1?page=14&annotation=ANN1");

    const batch = exportRecordsToMarkdown([sample], "测试导出");
    expect(batch).toContain("# 测试导出");
    expect(batch).toContain("## Deep Work");
  });

  it("generates self-contained HTML and Zotero merged note HTML", () => {
    const html = exportRecordsToHtml([sample], { title: "HTML 导出", fontSize: 15 });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<strong>核心主张</strong>");
    expect(html).toContain("font-size: 15px");

    const noteHtml = buildZoteroMergedNoteHtml([sample], "合并测试");
    expect(noteHtml).toContain('data-schema-version="9"');
    expect(noteHtml).toContain("<h1>合并测试</h1>");
    expect(noteHtml).toContain("<blockquote>");

    const appendHtml = buildZoteroAppendEntryHtml([sample]);
    expect(appendHtml).toContain("<hr/>");
    expect(appendHtml).toContain("Deep work is valuable");
    expect(appendHtml).toContain("zotero://open-pdf/library/items/ATT1?page=14&amp;annotation=ANN1");
    expect(appendHtml).toContain("#专注 #方法论");
  });

  it("inserts appended HTML inside Zotero note schema wrappers cleanly", () => {
    const existing = '<div class="zotero-note znv1"><div data-schema-version="9"><h1>标题</h1><p>原文</p></div></div>';
    const merged = insertHtmlIntoZoteroNote(existing, "<hr/><p>新内容</p>");
    expect(merged).toBe(
      '<div class="zotero-note znv1"><div data-schema-version="9"><h1>标题</h1><p>原文</p>\n<hr/><p>新内容</p>\n</div></div>',
    );
    expect(insertHtmlIntoZoteroNote("", "<p>首条</p>")).toBe(
      '<div data-schema-version="9"><p>首条</p></div>',
    );
  });

  it("includes area screenshot image placeholder when exporting image annotations", () => {
    const imgRecord: SummaryRecord = {
      ...sample,
      annotationType: "image",
      text: "",
      comment: "",
      imagePath: "/Users/mac/Zotero/cache/shot.png",
    };
    const merged = buildZoteroMergedNoteHtml([imgRecord], "地缘政治风险");
    expect(merged).toContain("<h1>地缘政治风险</h1>");
    expect(merged).toContain('data-np-image-path="/Users/mac/Zotero/cache/shot.png"');
    expect(merged).toContain("跳转至原文截图");

    const appended = buildZoteroAppendEntryHtml([imgRecord]);
    expect(appended).toContain('data-np-image-path="/Users/mac/Zotero/cache/shot.png"');
  });

  it("separates local Markdown note exports with H2 headings per source item", () => {
    const secondSamePaper: SummaryRecord = {
      ...sample,
      uid: "1:ANN2",
      key: "ANN2",
      text: "Second excerpt from Deep Work.",
      comment: "",
    };
    const otherPaper: SummaryRecord = {
      ...sample,
      uid: "1:ANN3",
      key: "ANN3",
      parentItemID: 200,
      parentTitle: "Geopolitical Risk and Capital Flows",
      text: "GPR shocks reduce cross-border inflows.",
      comment: "关键结论",
    };

    const md = formatGroupedRecordsForLocalMd([
      { record: sample, imageMarkdown: "![区域截图](images/zotero-ANN1.png)" },
      { record: secondSamePaper },
      { record: otherPaper },
    ]);

    expect(md).toContain("## Deep Work\n\n![区域截图](images/zotero-ANN1.png)");
    expect(md).toContain("> Second excerpt from Deep Work.");
    expect(md).toContain("\n\n## Geopolitical Risk and Capital Flows\n\n> GPR shocks");
    // No redundant horizontal rule immediately before the second H2 section
    expect(md).not.toContain("---\n\n## Geopolitical Risk");
  });

  it("formats SideMark entries with direct annotation color/format styling and blank lines", () => {
    const blueHighlight: SummaryRecord = {
      ...sample,
      annotationType: "highlight",
      color: "#2ea8e5",
      text: "第一行高亮\n第二行高亮",
      comment: "短期资本流动",
    };
    const hlMd = formatRecordForSideMark(blueHighlight);
    expect(hlMd).toContain('> <mark style="background: rgba(46, 168, 229, 0.26);">第一行高亮</mark>');
    expect(hlMd).toContain('> <mark style="background: rgba(46, 168, 229, 0.26);">第二行高亮</mark>');
    expect(hlMd).toContain("\n\n短期资本流动\n\n— [Deep Work p.14]");
    expect(hlMd).not.toContain("高亮 · 蓝色");

    const greenUnderline: SummaryRecord = {
      ...sample,
      annotationType: "underline",
      color: "#5fb236",
      text: "下划线重点句",
      comment: "",
    };
    const ulMd = formatRecordForSideMark(greenUnderline);
    expect(ulMd).toContain('> <u style="text-decoration-color: #5fb236; text-decoration-thickness: 2px;">下划线重点句</u>');

    const redNote: SummaryRecord = {
      ...sample,
      annotationType: "note",
      color: "#ff6666",
      text: "",
      comment: "需要补充内生性检验",
    };
    const noteMd = formatRecordForSideMark(redNote);
    expect(noteMd).toContain('<span style="color: #ff6666;">需要补充内生性检验</span>');

    const imgShot: SummaryRecord = {
      ...sample,
      annotationType: "image",
      text: "",
      comment: "样本方差的期望 = 总体方差",
      imagePath: "/Users/mac/Zotero/cache/library/6B7DQH6X.png",
    };
    const imgMd = formatRecordForSideMark(imgShot, "![区域截图](images/zotero-6B7DQH6X.png)");
    expect(imgMd).toContain("![区域截图](images/zotero-6B7DQH6X.png)\n\n样本方差的期望 = 总体方差\n\n— [Deep Work p.14]");

    const selMd = formatSelectionForSideMark({
      text: "选中的文本",
      title: "国际资本流动",
      pageLabel: "5",
      link: "zotero://open-pdf/library/items/ATT1?page=5",
      annotationType: "highlight",
      color: "#5fb236",
    });
    expect(selMd).toContain('> <mark style="background: rgba(95, 178, 54, 0.26);">选中的文本</mark>');
    expect(selMd).toContain("\n\n— [国际资本流动 p.5](zotero://open-pdf/library/items/ATT1?page=5)");
  });
});
