import { describe, expect, it } from "vitest";
import {
  computeFacets,
  createDefaultFilterState,
  filterAndSortRecords,
  paginate,
  SummaryRecord,
} from "../src/core/summary-filter";

const now = new Date("2026-11-25T12:00:00Z").getTime();

const sampleRecords: SummaryRecord[] = [
  {
    uid: "1:AAA",
    itemID: 1,
    key: "AAA",
    libraryID: 1,
    attachmentID: 10,
    attachmentKey: "ATT1",
    parentItemID: 100,
    parentTitle: "Monetary Policy Shocks",
    authors: ["Christina Romer", "David Romer"],
    authorDisplay: "Christina Romer, David Romer",
    year: "2004",
    collectionKeys: ["COL_MACRO"],
    format: "PDF",
    annotationType: "highlight",
    color: "#ffd400",
    text: "Narrative identification isolates exogenous policy changes.",
    comment: "经典识别策略",
    tags: ["宏观", "识别"],
    pageLabel: "1055",
    sortIndex: "00001|00010",
    dateAdded: now - 1 * 86_400_000,
    dateModified: now - 1 * 86_400_000,
    readOnly: false,
  },
  {
    uid: "1:BBB",
    itemID: 2,
    key: "BBB",
    libraryID: 1,
    attachmentID: 20,
    attachmentKey: "ATT2",
    parentItemID: 200,
    parentTitle: "Causal Inference in Economics",
    authors: ["Joshua Angrist"],
    authorDisplay: "Joshua Angrist",
    year: "2009",
    collectionKeys: ["COL_METRICS"],
    format: "EPUB",
    annotationType: "underline",
    color: "#5fb236",
    text: "LATE estimates the effect for compliers.",
    comment: "",
    tags: ["计量"],
    pageLabel: "42",
    sortIndex: "00002|00005",
    dateAdded: now - 12 * 86_400_000,
    dateModified: now - 12 * 86_400_000,
    readOnly: false,
  },
  {
    uid: "1:CCC",
    itemID: 3,
    key: "CCC",
    libraryID: 1,
    parentItemID: 100,
    parentTitle: "Monetary Policy Shocks",
    authors: [],
    authorDisplay: "",
    year: "2004",
    collectionKeys: ["COL_MACRO"],
    format: "NOTE",
    annotationType: "zotero-note",
    color: "#a28ae5",
    text: "文献综述总结",
    comment: "对比 Romer & Romer 与高频识别",
    tags: ["宏观"],
    pageLabel: "",
    sortIndex: "",
    dateAdded: now - 40 * 86_400_000,
    dateModified: now - 2 * 3600_000,
    readOnly: false,
  },
];

describe("summary-filter", () => {
  it("keeps pinned records on top regardless of date sorting", () => {
    const filter = createDefaultFilterState();
    const res = filterAndSortRecords(sampleRecords, filter, new Set(["1:BBB"]), now);
    expect(res[0].uid).toBe("1:BBB");
    expect(res[1].uid).toBe("1:CCC"); // modified 2h ago
  });

  it("filters by query, format, color, tag, collection, author, and comment presence", () => {
    const f1 = { ...createDefaultFilterState(), query: "compliers" };
    expect(filterAndSortRecords(sampleRecords, f1, new Set(), now).map((r) => r.uid)).toEqual(["1:BBB"]);

    const f2 = { ...createDefaultFilterState(), format: "PDF" as const, tag: "宏观" };
    expect(filterAndSortRecords(sampleRecords, f2, new Set(), now).map((r) => r.uid)).toEqual(["1:AAA"]);

    const f3 = { ...createDefaultFilterState(), onlyWithComment: true };
    expect(filterAndSortRecords(sampleRecords, f3, new Set(), now).map((r) => r.uid)).toEqual([
      "1:CCC",
      "1:AAA",
    ]);

    const f4 = { ...createDefaultFilterState(), author: "__unknown__" };
    expect(filterAndSortRecords(sampleRecords, f4, new Set(), now).map((r) => r.uid)).toEqual(["1:CCC"]);

    const f5 = { ...createDefaultFilterState(), collectionKey: "COL_METRICS" };
    expect(filterAndSortRecords(sampleRecords, f5, new Set(), now).map((r) => r.uid)).toEqual(["1:BBB"]);
  });

  it("filters by relative and custom date windows", () => {
    const fWeek = { ...createDefaultFilterState(), dateMode: "week" as const };
    expect(filterAndSortRecords(sampleRecords, fWeek, new Set(), now).map((r) => r.uid)).toEqual([
      "1:CCC",
      "1:AAA",
    ]);

    const fCustom = {
      ...createDefaultFilterState(),
      dateMode: "custom" as const,
      dateFrom: "2026-11-10",
      dateTo: "2026-11-20",
    };
    expect(filterAndSortRecords(sampleRecords, fCustom, new Set(), now).map((r) => r.uid)).toEqual(["1:BBB"]);
  });

  it("computes facets and paginates accurately", () => {
    const facets = computeFacets(sampleRecords);
    expect(facets.formatCounts.get("PDF")).toBe(1);
    expect(facets.formatCounts.get("EPUB")).toBe(1);
    expect(facets.tags).toEqual(["宏观", "计量", "识别"]);
    expect(facets.hasUnknownAuthor).toBe(true);

    const page2 = paginate(sampleRecords, 2, 2);
    expect(page2.page).toBe(2);
    expect(page2.totalPages).toBe(2);
    expect(page2.slice).toHaveLength(1);
  });
});
