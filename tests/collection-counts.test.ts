import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeCollectionCounts,
  formatCollectionCountBadge,
  formatSimpleCountBadge,
  normalizeCollectionCountMode,
} from "../src/core/collection-counts";
import {
  COLLECTION_COUNT_NOTIFIER_TYPES,
  CollectionCountsController,
} from "../src/zotero/collection-counts";

describe("collection-counts hierarchy and deduplication", () => {
  it("computes direct and deduplicated recursive counts across nested subcollections", () => {
    // Papers (1)
    //   ├── 栋哥 (2)           -> items 101, 102
    //   └── 经济理论 (3)       -> direct item 103
    //       ├── 国际金融经典 (4) -> items 102 (duplicate with 栋哥!), 104
    //       └── Macro-Econ (5)  -> items 103 (duplicate with 经济理论!), 105
    // EmptyFolder (6)           -> no items
    const collections = [
      { collectionID: 1, parentCollectionID: null },
      { collectionID: 2, parentCollectionID: 1 },
      { collectionID: 3, parentCollectionID: 1 },
      { collectionID: 4, parentCollectionID: 3 },
      { collectionID: 5, parentCollectionID: 3 },
      { collectionID: 6, parentCollectionID: null },
    ];
    const memberships = [
      { collectionID: 2, itemID: 101 },
      { collectionID: 2, itemID: 102 },
      { collectionID: 3, itemID: 103 },
      { collectionID: 4, itemID: 102 },
      { collectionID: 4, itemID: 104 },
      { collectionID: 5, itemID: 103 },
      { collectionID: 5, itemID: 105 },
    ];

    const counts = computeCollectionCounts(collections, memberships);

    expect(counts.get(1)).toEqual({ direct: 0, recursive: 5, hasSubcollections: true });
    expect(counts.get(2)).toEqual({ direct: 2, recursive: 2, hasSubcollections: false });
    expect(counts.get(3)).toEqual({ direct: 1, recursive: 4, hasSubcollections: true });
    expect(counts.get(4)).toEqual({ direct: 2, recursive: 2, hasSubcollections: false });
    expect(counts.get(5)).toEqual({ direct: 2, recursive: 2, hasSubcollections: false });
    expect(counts.get(6)).toEqual({ direct: 0, recursive: 0, hasSubcollections: false });
  });

  it("handles cyclic parent references gracefully without infinite recursion", () => {
    const collections = [
      { collectionID: 10, parentCollectionID: 11 },
      { collectionID: 11, parentCollectionID: 10 },
    ];
    const memberships = [
      { collectionID: 10, itemID: 1 },
      { collectionID: 11, itemID: 2 },
    ];

    const counts = computeCollectionCounts(collections, memberships);
    expect(counts.get(10)?.direct).toBe(1);
    expect(counts.get(10)?.recursive).toBe(2);
    expect(counts.get(11)?.direct).toBe(1);
    expect(counts.get(11)?.recursive).toBe(2);
  });
});

describe("collection-counts badge formatting", () => {
  it("formats badges cleanly across recursive, both, direct, and followZotero modes", () => {
    const parentEntry = { direct: 1, recursive: 4, hasSubcollections: true };
    const leafEntry = { direct: 12, recursive: 12, hasSubcollections: false };

    expect(formatCollectionCountBadge(parentEntry, "recursive")).toEqual({
      text: "4",
      tooltip: "含子分类共 4 条（直属 1 条）",
    });
    expect(formatCollectionCountBadge(parentEntry, "both")).toEqual({
      text: "1/4",
      tooltip: "直属 1 条 · 含子分类共 4 条",
    });
    expect(formatCollectionCountBadge(parentEntry, "direct")).toEqual({
      text: "1",
      tooltip: "直属 1 条（含子分类共 4 条）",
    });
    expect(formatCollectionCountBadge(parentEntry, "followZotero", true).text).toBe("4");
    expect(formatCollectionCountBadge(parentEntry, "followZotero", false).text).toBe("1");

    // Leaf collection never displays redundant "12/12" even in `both` mode
    expect(formatCollectionCountBadge(leafEntry, "both")).toEqual({
      text: "12",
      tooltip: "共 12 条",
    });
  });

  it("normalizes modes and formats simple library/virtual collection counts", () => {
    expect(normalizeCollectionCountMode("both")).toBe("both");
    expect(normalizeCollectionCountMode("unknown")).toBe("recursive");
    expect(formatSimpleCountBadge(256, "文库条目")).toEqual({
      text: "256",
      tooltip: "文库条目：共 256 条",
    });
    expect(formatSimpleCountBadge(-3)).toEqual({
      text: "0",
      tooltip: "共 0 条",
    });
  });
});

describe("CollectionCountsController live notifier & note items", () => {
  const ZOTERO_VALID_NOTIFIER_TYPES = new Set([
    "collection",
    "search",
    "share",
    "share-items",
    "item",
    "file",
    "collection-item",
    "item-tag",
    "tag",
    "setting",
    "group",
    "trash",
    "bucket",
    "relation",
    "feed",
    "feedItem",
    "sync",
    "api-key",
    "tab",
    "itemtree",
    "itempane",
    "infobox",
  ]);

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).Zotero;
  });

  it("registers only valid Zotero.Notifier types and updates counts live when standalone notes are added", async () => {
    vi.useFakeTimers();

    let registeredObserver: { notify: (event: string, type: string) => void } | null = null;
    let colRows: Array<{ collectionID: number; parentCollectionID: number | null }> = [
      { collectionID: 100, parentCollectionID: null },
      { collectionID: 101, parentCollectionID: 100 },
    ];
    let memberRows: Array<{ collectionID: number; itemID: number }> = [];

    const queryAsync = vi.fn(async (sql: string) => {
      if (sql.includes("FROM collections c")) return colRows;
      if (sql.includes("FROM collectionItems ci")) return memberRows;
      if (sql.includes("FROM items i")) return [{ libraryID: 1, cnt: memberRows.length }];
      return [];
    });

    (globalThis as any).Zotero = {
      Prefs: {
        get: vi.fn((key: string) => (key.endsWith("collectionCount.enabled") ? true : undefined)),
        registerObserver: vi.fn(() => Symbol("obs")),
        unregisterObserver: vi.fn(),
      },
      Notifier: {
        registerObserver: vi.fn((ref: any, types: string[]) => {
          for (const t of types) {
            if (!ZOTERO_VALID_NOTIFIER_TYPES.has(t)) {
              throw new Error(`Invalid type '${t}'`);
            }
          }
          registeredObserver = ref;
          return "obs-counts";
        }),
        unregisterObserver: vi.fn(),
      },
      DB: { queryAsync },
      Libraries: { userLibraryID: 1, get: () => ({ libraryType: "user" }) },
      Items: { getLastRead: vi.fn(async () => []) },
      logError: vi.fn(),
    };

    for (const t of COLLECTION_COUNT_NOTIFIER_TYPES) {
      expect(ZOTERO_VALID_NOTIFIER_TYPES.has(t)).toBe(true);
    }

    const controller = new CollectionCountsController();
    controller.start();
    expect(registeredObserver).not.toBeNull();
    expect((globalThis as any).Zotero.logError).not.toHaveBeenCalled();

    // Initial recompute
    await vi.advanceTimersByTimeAsync(100);
    expect(
      (controller as any).getBadgeForRow({ isCollection: () => true, ref: { id: 100 } }, "recursive")
        ?.text,
    ).toBe("0");

    // Add 3 standalone notes into child collection 101 (e.g. 五色文献笔记 -> 🔴)
    memberRows = [
      { collectionID: 101, itemID: 5001 },
      { collectionID: 101, itemID: 5002 },
      { collectionID: 101, itemID: 5003 },
    ];
    registeredObserver!.notify("add", "collection-item");
    await vi.advanceTimersByTimeAsync(250);

    expect(
      (controller as any).getBadgeForRow({ isCollection: () => true, ref: { id: 101 } }, "recursive")
        ?.text,
    ).toBe("3");
    expect(
      (controller as any).getBadgeForRow({ isCollection: () => true, ref: { id: 100 } }, "recursive")
        ?.text,
    ).toBe("3");

    controller.stop();
  });
});
