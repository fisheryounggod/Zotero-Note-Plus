import { describe, expect, it } from "vitest";
import {
  buildMergedAnnotationPayload,
  MergeableAnnotationInput,
  renderInkPathsToSvg,
} from "../src/core/annotation-merge";
import {
  createDefaultFilterState,
  formatDateGroupKey,
  formatDateGroupLabel,
  formatTimeHHmm,
  groupRecordsByDate,
  SummaryRecord,
} from "../src/core/summary-filter";

function makeInput(partial: Partial<MergeableAnnotationInput> & { itemID: number }): MergeableAnnotationInput {
  return {
    key: `K${partial.itemID}`,
    attachmentID: 100,
    type: "highlight",
    color: "#ffd400",
    text: "",
    comment: "",
    tags: [],
    pageLabel: "1",
    sortIndex: `00001|000001|0000${partial.itemID}`,
    position: { pageIndex: 0, rects: [[10, 20, 100, 35]] },
    ...partial,
  };
}

describe("annotation-merge", () => {
  it("merges adjacent highlights across pages using nextPageRects and deduplicates tags/comments", () => {
    const a = makeInput({
      itemID: 1,
      pageLabel: "3",
      sortIndex: "00002|000010|00001",
      text: "First paragraph excerpt.",
      comment: "Note A",
      tags: ["macro", "core"],
      position: { pageIndex: 2, rects: [[10, 10, 200, 30]] },
    });
    const b = makeInput({
      itemID: 2,
      pageLabel: "4",
      sortIndex: "00003|000001|00002",
      text: "Second paragraph excerpt.",
      comment: "Note B",
      tags: ["core", "policy"],
      position: { pageIndex: 3, rects: [[15, 500, 220, 520]] },
    });

    const merged = buildMergedAnnotationPayload([b, a]); // intentionally unordered
    expect(merged.primaryItemID).toBe(1);
    expect(merged.absorbedItemIDs).toEqual([2]);
    expect(merged.text).toBe("First paragraph excerpt.\nSecond paragraph excerpt.");
    expect(merged.comment).toBe("Note A\n\nNote B");
    expect(merged.tags).toEqual(["macro", "core", "policy"]);
    expect(merged.pageLabel).toBe("3, 4");
    expect(merged.position?.pageIndex).toBe(2);
    expect(merged.position?.rects).toEqual([[10, 10, 200, 30]]);
    expect(merged.position?.nextPageRects).toEqual([[15, 500, 220, 520]]);
  });

  it("merges cross-page straight-line ink strokes and preserves overrideText", () => {
    const l1 = makeInput({
      itemID: 10,
      type: "ink",
      pageLabel: "5",
      sortIndex: "00004|000001|00001",
      position: { pageIndex: 4, width: 2, shape: "line", paths: [[50, 100, 300, 100]] },
    });
    const l2 = makeInput({
      itemID: 11,
      type: "ink",
      pageLabel: "6",
      sortIndex: "00005|000001|00001",
      position: { pageIndex: 5, width: 2, shape: "line", paths: [[50, 700, 300, 700]] },
    });

    const merged = buildMergedAnnotationPayload([l1, l2], {
      overrideText: "Extracted cross-page line text",
    });
    expect(merged.primaryItemID).toBe(10);
    expect(merged.absorbedItemIDs).toEqual([11]);
    expect(merged.text).toBe("Extracted cross-page line text");
    expect(merged.pageLabel).toBe("5, 6");
    expect(merged.position?.pageIndex).toBe(4);
    expect(merged.position?.pagePositions?.length).toBe(1);
    expect(merged.position?.pagePositions?.[0]?.pageIndex).toBe(5);
  });

  it("rejects merging annotations from different attachments", () => {
    const a = makeInput({ itemID: 1, attachmentID: 100 });
    const b = makeInput({ itemID: 2, attachmentID: 200 });
    expect(() => buildMergedAnnotationPayload([a, b])).toThrow(/同一篇文献/);
  });

  it("renders fallback SVG preview for ink paths", () => {
    const svg = renderInkPathsToSvg([[10, 20, 120, 20]], "#ff6666");
    expect(svg).toContain("<svg");
    expect(svg).toContain('stroke="#ff6666"');
    expect(svg).toContain("M8.0");
  });
});

describe("summary date grouping and HH:mm formatting", () => {
  it("defaults groupByDate to true in createDefaultFilterState", () => {
    const state = createDefaultFilterState();
    expect(state.groupByDate).toBe(true);
    expect(state.sortMode).toBe("modified-desc");
  });

  it("formats HH:mm and groups records by calendar day in descending order with pinned first", () => {
    const now = new Date(2026, 10, 26, 22, 15, 0);
    const tsToday = new Date(2026, 10, 26, 9, 5, 0).getTime();
    const tsYesterday = new Date(2026, 10, 25, 18, 42, 0).getTime();
    const tsOlder = new Date(2026, 10, 20, 14, 0, 0).getTime();

    expect(formatTimeHHmm(tsToday)).toBe("09:05");
    expect(formatTimeHHmm(tsYesterday)).toBe("18:42");
    expect(formatDateGroupKey(tsToday)).toBe("2026-11-26");
    expect(formatDateGroupLabel("2026-11-26", now)).toContain("今天");
    expect(formatDateGroupLabel("2026-11-25", now)).toContain("昨天");

    const mkRec = (uid: string, ts: number): SummaryRecord => ({
      uid,
      itemID: Number(uid),
      key: uid,
      libraryID: 1,
      parentTitle: "Paper",
      authors: [],
      authorDisplay: "",
      year: "2026",
      collectionKeys: [],
      format: "PDF",
      annotationType: "highlight",
      color: "#ffd400",
      text: "x",
      comment: "",
      tags: [],
      pageLabel: "1",
      sortIndex: "",
      dateAdded: ts,
      dateModified: ts,
      readOnly: false,
    });

    const groups = groupRecordsByDate(
      [mkRec("1", tsOlder), mkRec("2", tsToday), mkRec("3", tsYesterday)],
      new Set(["1"]),
      "modified-desc",
      now,
    );

    expect(groups.map((g) => g.key)).toEqual(["__pinned__", "2026-11-26", "2026-11-25"]);
    expect(groups[0].records[0].uid).toBe("1");
    expect(groups[1].records[0].uid).toBe("2");
    expect(groups[2].records[0].uid).toBe("3");
  });
});
