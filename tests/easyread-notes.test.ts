import { describe, expect, it } from "vitest";
import {
  buildEasyReadDeepLink,
  cleanEasyReadText,
  extractEasyReadPaperMatchHints,
  normalizeMatchDoi,
  normalizeMatchTitle,
  parseEasyReadPaperToSummaryRecords,
} from "../src/core/easyread-notes";
import {
  buildZoteroBacklink,
  buildZoteroMergedNoteHtml,
  exportRecordsToHtml,
  exportRecordsToMarkdown,
  formatSingleRecordMarkdown,
} from "../src/core/export";
import {
  computeFacets,
  createDefaultFilterState,
  filterAndSortRecords,
  recordBookKey,
} from "../src/core/summary-filter";

const SAMPLE_PAPER = {
  meta: {
    title_zh: "地缘政治风险与跨境资本流动",
    title_en: "Geopolitical Risk and Cross-Border Capital Flows",
    authors: "Caldara, Dario; Iacoviello, Matteo",
    year: 2024,
    doi: "https://doi.org/10.1257/aer.20240001",
    source_sha256: "abcdef1234567890",
  },
  blocks: [
    { id: "p1-1", type: "heading", level: 1, page: 1, zh: "引言" },
    { id: "p2-3", type: "paragraph", page: 2, zh: "第一句‖第二句" },
    { id: "p5-7", type: "paragraph", page: 5, zh: "实证结论" },
  ],
};

const SAMPLE_ITEM = {
  added: "2026-04-01T10:00:00Z",
  updated: "2026-04-02T10:00:00Z",
  tags: ["国际金融", "GPR"],
};

const SAMPLE_READER = {
  notes: {
    n1: {
      id: "n1",
      anchor: "p2-3",
      quote: "地缘政治冲击显著抑制‖跨境股权资本流入。",
      body: "核心实证机制，值得放进文献综述。",
      kind: "highlight",
      color: "yellow",
      created: "2026-04-02T11:00:00Z",
      updated: "2026-04-02T11:05:00Z",
    },
    n2: {
      id: "n2",
      anchor: "p5-7",
      quote: "高不确定性时期债券流出加剧",
      body: "这里是否控制了 VIX？",
      kind: "question",
      color: "pink",
      created: "2026-04-02T12:00:00Z",
    },
    n3: {
      id: "n3",
      anchor: "p5-7",
      quote: "已删除高亮",
      kind: "highlight",
      color: "green",
      deleted: true,
    },
  },
  paper_note: {
    body: "## 全文总结\n\n使用季度国际收支数据验证了 GPR 对资本流动的非对称冲击。",
    at: "2026-04-03T09:00:00Z",
  },
};

const SAMPLE_DISCUSSION = {
  entries: [
    {
      id: "d-reply",
      anchor: "p5-7",
      reply_to: "n2",
      kind: "reply",
      by: "assistant",
      body: "Table 4 第 3 列控制了 VIX 与联邦基金利率，系数依然显著。",
      at: "2026-04-02T12:05:00Z",
    },
    {
      id: "d-qa",
      anchor: "p5-7",
      quote: "Panel threshold regression results",
      kind: "qa",
      by: "user",
      q: "门槛变量是如何选取的？",
      body: "作者采用资本账户开放度 Chinn-Ito 指数作为门槛变量。",
      at: "2026-04-02T13:00:00Z",
    },
    {
      id: "d-check",
      anchor: "p2-3",
      kind: "check",
      by: "translator",
      title: "术语核对",
      body: "自动生成的译文核对提示，默认应忽略。",
      at: "2026-04-01T10:05:00Z",
    },
  ],
};

describe("EasyRead notes integration", () => {
  it("cleans EasyRead alignment markers and builds deep links", () => {
    expect(cleanEasyReadText("第一句 ‖ 第二句\r\n\r\n\r\n第三句")).toBe(
      "第一句 第二句\n\n第三句",
    );
    expect(buildEasyReadDeepLink("abcdef123456", "p2-3")).toBe(
      "easyread://open?id=abcdef123456&block=p2-3",
    );
    expect(buildEasyReadDeepLink("abcdef123456")).toBe(
      "easyread://open?id=abcdef123456",
    );
  });

  it("extracts normalized DOI and title hints for Zotero matching", () => {
    expect(normalizeMatchDoi("https://doi.org/10.1257/AER.20240001")).toBe(
      "10.1257/aer.20240001",
    );
    expect(normalizeMatchTitle("Geopolitical Risk: A Study!")).toBe(
      "geopolitical risk a study",
    );

    const hints = extractEasyReadPaperMatchHints(SAMPLE_PAPER);
    expect(hints.doi).toBe("10.1257/aer.20240001");
    expect(hints.titles).toContain("geopolitical risk and cross border capital flows");
    expect(hints.titles).toContain("地缘政治风险与跨境资本流动");
  });

  it("parses highlights, questions with AI replies, whole-paper notes, and user AI discussions while excluding deleted notes and translator checks", () => {
    const records = parseEasyReadPaperToSummaryRecords({
      paperId: "abcdef123456",
      libraryID: 1,
      paperJson: SAMPLE_PAPER,
      readerJson: SAMPLE_READER,
      discussionJson: SAMPLE_DISCUSSION,
      itemJson: SAMPLE_ITEM,
      includeDiscussions: true,
    });

    // n1 (highlight), n2 (question + merged d-reply), paper_note, d-qa -> 4 records
    // n3 (deleted) and d-check (translator check) are excluded; d-reply is merged into n2
    expect(records).toHaveLength(4);

    const highlight = records.find((r) => r.uid === "easyread:abcdef123456:note:n1")!;
    expect(highlight.format).toBe("EASYREAD");
    expect(highlight.annotationType).toBe("highlight");
    expect(highlight.color).toBe("#ffd400");
    expect(highlight.text).toBe("地缘政治冲击显著抑制 跨境股权资本流入。");
    expect(highlight.comment).toBe("核心实证机制，值得放进文献综述。");
    expect(highlight.pageLabel).toBe("2");
    expect(highlight.tags).toEqual(["EasyRead", "国际金融", "GPR"]);
    expect(highlight.easyreadUrl).toBe("easyread://open?id=abcdef123456&block=p2-3");
    expect(highlight.readOnly).toBe(true);

    const question = records.find((r) => r.uid === "easyread:abcdef123456:note:n2")!;
    expect(question.annotationType).toBe("note");
    expect(question.color).toBe("#e56eee");
    expect(question.pageLabel).toBe("5");
    expect(question.tags).toContain("待答问题");
    expect(question.comment).toContain("这里是否控制了 VIX？");
    expect(question.comment).toContain("Table 4 第 3 列控制了 VIX");

    const paperNote = records.find((r) => r.uid === "easyread:abcdef123456:paper-note")!;
    expect(paperNote.annotationType).toBe("zotero-note");
    expect(paperNote.tags).toContain("整篇笔记");
    expect(paperNote.comment).toContain("全文总结");
    expect(paperNote.easyreadUrl).toBe("easyread://open?id=abcdef123456");

    const qa = records.find((r) => r.uid === "easyread:abcdef123456:disc:d-qa")!;
    expect(qa.tags).toContain("AI讨论");
    expect(qa.comment).toContain("**问：** 门槛变量是如何选取的？");
    expect(qa.comment).toContain("Chinn-Ito");
  });

  it("respects includeDiscussions=false and groups unmatched vs matched papers cleanly", () => {
    const unmatched = parseEasyReadPaperToSummaryRecords({
      paperId: "abcdef123456",
      paperJson: SAMPLE_PAPER,
      readerJson: SAMPLE_READER,
      discussionJson: SAMPLE_DISCUSSION,
      includeDiscussions: false,
    });
    expect(unmatched).toHaveLength(3);
    expect(recordBookKey(unmatched[0])).toBe("easyread:abcdef123456");

    const matched = parseEasyReadPaperToSummaryRecords({
      paperId: "abcdef123456",
      paperJson: SAMPLE_PAPER,
      readerJson: SAMPLE_READER,
      includeDiscussions: false,
      matchedParent: {
        itemID: 888,
        title: "Geopolitical Risk (Zotero)",
        collectionKeys: ["COL1"],
      },
    });
    expect(matched[0].parentItemID).toBe(888);
    expect(matched[0].parentTitle).toBe("Geopolitical Risk (Zotero)");
    expect(matched[0].collectionKeys).toEqual(["COL1"]);
    expect(recordBookKey(matched[0])).toBe("888");
  });

  it("integrates seamlessly with Summary filters, facets, and Markdown/HTML/Zotero exports", () => {
    const records = parseEasyReadPaperToSummaryRecords({
      paperId: "abcdef123456",
      paperJson: SAMPLE_PAPER,
      readerJson: SAMPLE_READER,
      discussionJson: SAMPLE_DISCUSSION,
      itemJson: SAMPLE_ITEM,
    });

    const facets = computeFacets(records);
    expect(facets.formatCounts.get("EASYREAD")).toBe(4);
    expect(facets.tags).toContain("EasyRead");

    const filter = createDefaultFilterState();
    filter.format = "EASYREAD";
    filter.tag = "待答问题";
    const filtered = filterAndSortRecords(records, filter, new Set());
    expect(filtered).toHaveLength(1);
    expect(filtered[0].uid).toBe("easyread:abcdef123456:note:n2");

    // Backlinks & exports use easyread:// deep links
    expect(buildZoteroBacklink(records[0])).toBe(
      "easyread://open?id=abcdef123456&block=p2-3",
    );
    const singleMd = formatSingleRecordMarkdown(records[0]);
    expect(singleMd).toContain("easyread://open?id=abcdef123456&block=p2-3");

    const fullMd = exportRecordsToMarkdown(records, "EasyRead 笔记汇总");
    expect(fullMd).toContain("# EasyRead 笔记汇总");
    expect(fullMd).toContain("地缘政治风险与跨境资本流动");

    const html = exportRecordsToHtml(records, { title: "EasyRead 导出" });
    expect(html).toContain("easyread://open?id=abcdef123456&amp;block=p2-3");

    const zoteroNoteHtml = buildZoteroMergedNoteHtml(records, "EasyRead 汇总笔记");
    expect(zoteroNoteHtml).toContain("easyread://open?id=abcdef123456&amp;block=p2-3");
  });
});
