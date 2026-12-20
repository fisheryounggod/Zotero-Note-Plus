import { afterEach, describe, expect, it } from "vitest";
import {
  buildExcalidrawElementsForCards,
  computeExistingBounds,
  summaryRecordToExcalidrawCard,
} from "../src/core/excalidraw-cards";
import {
  adaptElementsForExcalidraw017,
  buildObsidianExcalidrawUrl,
  displayNameFromExcalidrawFile,
  isExcalidrawFileName,
  parseExcalidrawFile,
  restoreStickyNoteElements,
  sanitizeExcalidrawFileName,
  serializeExcalidrawFile,
} from "../src/core/excalidraw-format";
import type { SummaryRecord } from "../src/core/summary-filter";
import { joinPath } from "../src/zotero/excalidraw-store";
import { ExcalidrawTabController } from "../src/zotero/excalidraw-tab";

function makeRecord(overrides: Partial<SummaryRecord> = {}): SummaryRecord {
  return {
    uid: "1:ANN001",
    itemID: 101,
    key: "ANN001",
    libraryID: 1,
    attachmentID: 201,
    attachmentKey: "ATT001",
    parentItemID: 301,
    parentTitle: "Geopolitical Risk and Capital Flows",
    authors: ["Caldara", "Iacoviello"],
    authorDisplay: "Caldara, Iacoviello",
    year: "2024",
    collectionKeys: [],
    format: "PDF",
    annotationType: "highlight",
    color: "#2ea8e5",
    text: "Geopolitical shocks significantly reduce cross-border equity inflows.",
    comment: "核心实证机制，放进博士论文第二章。",
    tags: ["GPR", "资本流动"],
    pageLabel: "12",
    sortIndex: "00012|00001|00000",
    dateAdded: Date.parse("2026-12-10T08:00:00Z"),
    dateModified: Date.parse("2026-12-10T09:00:00Z"),
    readOnly: false,
    ...overrides,
  };
}

describe("Excalidraw Obsidian format codec", () => {
  it("round-trips Obsidian .excalidraw.md compressed-json while preserving frontmatter and Text Elements", () => {
    const record = makeRecord();
    const card = summaryRecordToExcalidrawCard(record);
    const { newElements, newFiles } = buildExcalidrawElementsForCards([card]);

    const customFrontmatter = [
      "---",
      "tags: [excalidraw, 博士研究]",
      "custom-prop: kept",
      "---",
    ].join("\n");

    const md = serializeExcalidrawFile(
      { elements: newElements, files: newFiles },
      { format: "obsidian-md", compressed: true, frontmatter: customFrontmatter },
    );

    expect(md).toContain("excalidraw-plugin: parsed");
    expect(md).toContain("custom-prop: kept");
    expect(md).toContain("## Text Elements");
    expect(md).toContain("```compressed-json");
    expect(md).toContain("Geopolitical shocks significantly reduce");

    const parsed = parseExcalidrawFile(md, "GPR导图.excalidraw.md");
    expect(parsed.format).toBe("obsidian-md");
    expect(parsed.compressed).toBe(true);
    expect(parsed.scene.elements).toHaveLength(2);
    expect(parsed.scene.elements[0].type).toBe("stickynote");
    expect(parsed.scene.elements[0].link).toBe(
      "zotero://open-pdf/library/items/ATT001?page=12&annotation=ANN001",
    );
    expect(parsed.scene.elements[1].type).toBe("text");
    expect(parsed.scene.elements[1].containerId).toBe(parsed.scene.elements[0].id);
    // Clean body: excerpt only (no quotes, no Zotero comment, no source footer or tags)
    expect(parsed.scene.elements[1].originalText).toBe(
      "Geopolitical shocks significantly reduce cross-border equity inflows.",
    );
    expect(parsed.scene.elements[1].originalText).not.toContain("“");
    expect(parsed.scene.elements[1].originalText).not.toContain("”");
    expect(parsed.scene.elements[1].originalText).not.toContain("核心实证机制");
    expect(parsed.scene.elements[1].originalText).not.toContain("Geopolitical Risk and Capital Flows");
    expect(parsed.scene.elements[1].originalText).not.toContain("#GPR");
  });

  it("parses raw .excalidraw JSON and uncompressed .excalidraw.md files", () => {
    const rawJson = serializeExcalidrawFile(
      { elements: [{ id: "r1", type: "rectangle", x: 10, y: 20, width: 100, height: 60 }] },
      { format: "json" },
    );
    const parsedJson = parseExcalidrawFile(rawJson, "board.excalidraw");
    expect(parsedJson.format).toBe("json");
    expect(parsedJson.scene.elements).toHaveLength(1);

    const uncompressedMd = serializeExcalidrawFile(
      { elements: [{ id: "r2", type: "rectangle", x: 0, y: 0, width: 50, height: 50 }] },
      { format: "obsidian-md", compressed: false },
    );
    expect(uncompressedMd).toContain("```json");
    const parsedMd = parseExcalidrawFile(uncompressedMd, "plain.excalidraw.md");
    expect(parsedMd.format).toBe("obsidian-md");
    expect(parsedMd.compressed).toBe(false);
    expect(parsedMd.scene.elements).toHaveLength(1);
  });

  it("sanitizes filenames and builds Obsidian vault deep links for projects/Mindmaps", () => {
    expect(sanitizeExcalidrawFileName("GPR: 资本流动 / 导图")).toBe("GPR- 资本流动 - 导图.excalidraw.md");
    expect(sanitizeExcalidrawFileName("already.excalidraw.md")).toBe("already.excalidraw.md");
    expect(sanitizeExcalidrawFileName("legacy.excalidraw")).toBe("legacy.excalidraw");
    expect(isExcalidrawFileName("a.excalidraw.md")).toBe(true);
    expect(isExcalidrawFileName("a.excalidraw")).toBe(true);
    expect(isExcalidrawFileName("a.md")).toBe(false);
    expect(displayNameFromExcalidrawFile("GPR导图.excalidraw.md")).toBe("GPR导图");

    const url = buildObsidianExcalidrawUrl(
      "/Users/mac/Obsidian/llm-wiki/projects/Mindmaps/GPR导图.excalidraw.md",
      { vaultRoot: "/Users/mac/Obsidian/llm-wiki", vaultName: "llm-wiki" },
    );
    expect(url).toBe(
      "obsidian://open?vault=llm-wiki&file=projects%2FMindmaps%2FGPR%E5%AF%BC%E5%9B%BE.excalidraw.md",
    );
  });
});

describe("Excalidraw note card generation", () => {
  it("places new cards cleanly below existing canvas elements without overlap and embeds images", () => {
    const existing = [
      { id: "old1", type: "rectangle", x: 100, y: 50, width: 300, height: 200, isDeleted: false },
    ];
    const bounds = computeExistingBounds(existing);
    expect(bounds.maxY).toBe(250);

    const easyReadRecord = makeRecord({
      uid: "easyread:abc123:note:n1",
      format: "EASYREAD",
      easyreadUrl: "easyread://open?id=abc123&block=p3-2",
      color: "#5fb236",
    });

    const card = summaryRecordToExcalidrawCard(easyReadRecord, {
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      mimeType: "image/png",
      width: 400,
      height: 220,
    });

    const { newElements, newFiles } = buildExcalidrawElementsForCards([card], existing);
    expect(Object.keys(newFiles)).toHaveLength(1);
    // image + rectangle + bound text = 3 elements
    expect(newElements).toHaveLength(3);
    const imgEl = newElements[0];
    const stickyEl = newElements[1];
    const txtEl = newElements[2];

    expect(imgEl.type).toBe("image");
    expect(imgEl.y).toBeGreaterThanOrEqual(bounds.maxY + 60);
    expect(stickyEl.type).toBe("stickynote");
    expect(stickyEl.y).toBeGreaterThan(imgEl.y);
    expect(stickyEl.link).toBe("easyread://open?id=abc123&block=p3-2");
    expect(stickyEl.backgroundColor).toBe("#bbf7d0");
    expect(txtEl.containerId).toBe(stickyEl.id);
    expect(txtEl.originalText).toBe(
      "Geopolitical shocks significantly reduce cross-border equity inflows.",
    );
    expect(txtEl.originalText).not.toContain("核心实证机制");
    expect(txtEl.originalText).not.toContain("#GPR");
    expect(txtEl.originalText).not.toContain("“");
  });

  it("strips outer quotation marks, drops annotation comments, keeps pure note body fallback, and round-trips stickynote", () => {
    const quotedRecord = makeRecord({
      text: "“Hossain et al., 2024”",
      comment: "**GPR→外汇市场**\nHossain et al., 2024.",
    });
    const card = summaryRecordToExcalidrawCard(quotedRecord);
    const { newElements } = buildExcalidrawElementsForCards([card]);
    expect(newElements[0].type).toBe("stickynote");
    expect(newElements[1].originalText).toBe("Hossain et al., 2024");

    // Explicit excerpt+comment mode includes both excerpt (quotes stripped) and comment
    const withComment = buildExcalidrawElementsForCards([card], [], {
      contentMode: "excerpt+comment",
    });
    expect(withComment.newElements[0].type).toBe("stickynote");
    expect(withComment.newElements[1].originalText).toBe(
      "Hossain et al., 2024\n\n**GPR→外汇市场**\nHossain et al., 2024.",
    );
    expect(withComment.newElements[1].originalText).not.toContain("“");
    expect(withComment.newElements[1].originalText).not.toContain("#GPR");

    // Pure note (empty excerpt text) falls back to note body
    const pureNoteRecord = makeRecord({
      format: "NOTE",
      text: "",
      comment: "独立笔记正文内容",
    });
    const pureCard = summaryRecordToExcalidrawCard(pureNoteRecord);
    const pureBuilt = buildExcalidrawElementsForCards([pureCard]);
    expect(pureBuilt.newElements[1].originalText).toBe("独立笔记正文内容");

    // Adapt for Zotero bundled Excalidraw 0.17.6
    const adapted = adaptElementsForExcalidraw017(newElements);
    expect(adapted[0].type).toBe("rectangle");
    expect(adapted[0].customData?.__npStickyNote).toBe(true);

    // Restore back to Obsidian native stickynote on serialize
    const restored = restoreStickyNoteElements(adapted);
    expect(restored[0].type).toBe("stickynote");
    expect(restored[0].customData).toBeUndefined();

    const md = serializeExcalidrawFile({ elements: adapted }, { format: "obsidian-md" });
    const parsed = parseExcalidrawFile(md, "sticky.excalidraw.md");
    expect(parsed.scene.elements[0].type).toBe("stickynote");
    expect(parsed.scene.elements[0].link).toBe(
      "zotero://open-pdf/library/items/ATT001?page=12&annotation=ANN001",
    );
  });
});

describe("Excalidraw Zotero Gecko runtime regressions", () => {
  const originalPathUtils = (globalThis as any).PathUtils;

  afterEach(() => {
    (globalThis as any).PathUtils = originalPathUtils;
  });

  it("splits nested relative paths like projects/Mindmaps before calling Gecko PathUtils.join", () => {
    const calls: string[][] = [];
    (globalThis as any).PathUtils = {
      join: (...args: string[]) => {
        calls.push(args);
        for (let i = 1; i < args.length; i += 1) {
          if (args[i].includes("/") || args[i].includes("\\")) {
            throw new Error(`PathUtils.join: Invalid path component ${args[i]}`);
          }
        }
        return args.join("/");
      },
    };

    const joined = joinPath("/Users/mac/Obsidian/llm-wiki/", "projects/Mindmaps");
    expect(joined).toBe("/Users/mac/Obsidian/llm-wiki/projects/Mindmaps");
    expect(calls).toEqual([["/Users/mac/Obsidian/llm-wiki", "projects", "Mindmaps"]]);
  });

  it("memoizes ExcalidrawTabController.bridge so React hooks do not infinite-loop", () => {
    const controller = new ExcalidrawTabController({} as any);
    const first = controller.bridge;
    const second = controller.bridge;
    expect(first).toBe(second);
  });
});
