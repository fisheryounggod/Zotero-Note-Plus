/**
 * Zotero Collection Tree Item Count Controller.
 *
 * Displays fast, cached item counts on the right side of each row in Zotero's
 * left-hand collections tree (libraries, collections, subcollections, unfiled,
 * recently read, publications, retracted, trash).
 */

import {
  CollectionCountBadge,
  CollectionCountEntry,
  CollectionMembership,
  CollectionNode,
  computeCollectionCounts,
  formatCollectionCountBadge,
  formatSimpleCountBadge,
} from "../core/collection-counts";
import { getCollectionCountPreferences, onPrefChange } from "../core/prefs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const COUNT_BADGE_CLASS = "np-collection-count";

/**
 * Valid Zotero.Notifier types (see Zotero `xpcom/notifier.js` `_types`).
 * Note: `"refresh"` is an *event*, NOT a notifier type — passing it to
 * `registerObserver` throws `Invalid type 'refresh'` and aborts registration.
 */
export const COLLECTION_COUNT_NOTIFIER_TYPES = [
  "item",
  "collection",
  "collection-item",
  "trash",
  "sync",
] as const;

interface PatchedCollectionTree {
  treeView: any;
  originalRenderItem: Function;
}

export class CollectionCountsController {
  private started = false;
  private notifierID: string | undefined;
  private zoteroRecursiveObsSymbol: any;
  private unsubPref: (() => void) | null = null;
  private patchedViews = new Map<Window, PatchedCollectionTree>();
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private recomputing = false;
  private recomputeQueued = false;

  // Cached counts (O(1) lookup during virtualized row rendering)
  private hasLoadedCounts = false;
  private libraryCounts = new Map<number, number>();
  private collectionCounts = new Map<number, CollectionCountEntry>();
  private unfiledCounts = new Map<number, number>();
  private trashCounts = new Map<number, number>();
  private recentlyReadCounts = new Map<number, number>();
  private retractedCounts = new Map<number, number>();
  private publicationsCount = 0;

  start(): void {
    if (this.started) return;
    this.started = true;

    this.unsubPref = onPrefChange((key) => {
      if (key === "collectionCount.enabled" || key === "collectionCount.mode") {
        const prefs = getCollectionCountPreferences();
        if (prefs.enabled && !this.hasLoadedCounts) {
          this.scheduleRecompute(20);
        } else {
          this.invalidateAllTrees();
        }
      }
    });

    try {
      if (Zotero.Prefs?.registerObserver) {
        this.zoteroRecursiveObsSymbol = Zotero.Prefs.registerObserver(
          "recursiveCollections",
          () => {
            if (this.started) this.invalidateAllTrees();
          },
        );
      }
    } catch {
      // ignore
    }

    try {
      if (Zotero.Notifier?.registerObserver) {
        this.notifierID = Zotero.Notifier.registerObserver(
          {
            notify: (event: string, type: string) => {
              if (!this.started) return;
              if (!getCollectionCountPreferences().enabled) return;
              if (
                type === "item" ||
                type === "collection" ||
                type === "collection-item" ||
                type === "trash" ||
                type === "sync"
              ) {
                if (
                  type === "trash" ||
                  type === "sync" ||
                  event === "add" ||
                  event === "delete" ||
                  event === "trash" ||
                  event === "remove" ||
                  event === "modify" ||
                  event === "refresh" ||
                  event === "move"
                ) {
                  this.scheduleRecompute(180);
                }
              }
            },
          },
          [...COLLECTION_COUNT_NOTIFIER_TYPES],
          "notesplus-collection-counts",
        );
      }
    } catch (error) {
      Zotero?.logError?.(error);
    }

    if (getCollectionCountPreferences().enabled) {
      this.scheduleRecompute(60);
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;

    this.unsubPref?.();
    this.unsubPref = null;

    if (this.zoteroRecursiveObsSymbol !== undefined) {
      try {
        Zotero.Prefs?.unregisterObserver?.(this.zoteroRecursiveObsSymbol);
      } catch {
        // ignore
      }
      this.zoteroRecursiveObsSymbol = undefined;
    }

    if (this.notifierID) {
      try {
        Zotero.Notifier?.unregisterObserver?.(this.notifierID);
      } catch {
        // ignore
      }
      this.notifierID = undefined;
    }

    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();

    for (const win of [...this.patchedViews.keys()]) {
      this.detachWindow(win);
    }
    this.patchedViews.clear();
  }

  attachWindow(win: Window): void {
    if (!this.started || !win) return;
    this.ensureTreePatched(win, 0);
  }

  detachWindow(win: Window): void {
    const rec = this.patchedViews.get(win);
    if (!rec) return;
    this.patchedViews.delete(win);
    try {
      rec.treeView.renderItem = rec.originalRenderItem;
      if (typeof rec.treeView.forceUpdate === "function") {
        rec.treeView.forceUpdate(() => {
          try {
            rec.treeView.tree?.invalidate?.();
          } catch {
            // ignore
          }
        });
      } else {
        rec.treeView.tree?.invalidate?.();
      }
    } catch {
      // ignore closed window
    }
  }

  private ensureTreePatched(win: Window, attempt: number): void {
    if (!this.started) return;
    const collectionsView = (win as any)?.ZoteroPane?.collectionsView;
    if (!collectionsView || typeof collectionsView.renderItem !== "function") {
      if (attempt < 25) {
        const timer = setTimeout(() => {
          this.pendingTimers.delete(timer);
          this.ensureTreePatched(win, attempt + 1);
        }, 250);
        this.pendingTimers.add(timer);
      }
      return;
    }

    const existing = this.patchedViews.get(win);
    if (existing && existing.treeView === collectionsView) {
      return;
    }

    const originalRenderItem = collectionsView.renderItem;
    const controller = this;

    const wrappedRenderItem = (
      index: number,
      selection: any,
      oldDiv?: HTMLElement | null,
      columns?: any[],
    ) => {
      const div: HTMLElement | null = originalRenderItem(index, selection, oldDiv, columns);
      if (div && controller.started) {
        controller.decorateRow(collectionsView, index, div);
      }
      return div;
    };

    collectionsView.renderItem = wrappedRenderItem;
    this.patchedViews.set(win, {
      treeView: collectionsView,
      originalRenderItem,
    });

    try {
      // Trigger React re-render so VirtualizedTree receives the wrapped renderItem prop,
      // then invalidate rows once React commits the updated prop.
      if (typeof collectionsView.forceUpdate === "function") {
        collectionsView.forceUpdate(() => {
          try {
            collectionsView.tree?.invalidate?.();
          } catch {
            // ignore
          }
        });
      } else {
        collectionsView.tree?.invalidate?.();
      }
    } catch {
      // ignore
    }

    if (getCollectionCountPreferences().enabled && !this.hasLoadedCounts) {
      this.scheduleRecompute(40);
    }
  }

  private decorateRow(collectionsView: any, index: number, div: HTMLElement): void {
    div.querySelector(`.${COUNT_BADGE_CLASS}`)?.remove();

    const prefs = getCollectionCountPreferences();
    if (!prefs.enabled || !this.hasLoadedCounts) return;

    const treeRow = collectionsView.getRow?.(index);
    if (!treeRow || treeRow === collectionsView._editing) return;

    const badgeInfo = this.getBadgeForRow(treeRow, prefs.mode);
    if (!badgeInfo) return;

    const cell = div.querySelector(".cell.primary") as HTMLElement | null;
    if (!cell) return;

    const doc = div.ownerDocument;
    if (!doc) return;

    const badge = doc.createElementNS(HTML_NS, "span") as unknown as HTMLElement;
    badge.className = COUNT_BADGE_CLASS;
    badge.textContent = badgeInfo.text;
    badge.setAttribute("title", badgeInfo.tooltip);
    badge.setAttribute("aria-label", badgeInfo.tooltip);
    cell.appendChild(badge as unknown as Node);
  }

  private getBadgeForRow(
    treeRow: any,
    mode: ReturnType<typeof getCollectionCountPreferences>["mode"],
  ): CollectionCountBadge | null {
    try {
      if (
        treeRow.isHeader?.() ||
        treeRow.isSeparator?.() ||
        treeRow.isFeed?.() ||
        treeRow.isFeeds?.() ||
        treeRow.isSearch?.() ||
        treeRow.isDuplicates?.()
      ) {
        return null;
      }

      if (treeRow.isCollection?.()) {
        const cid = Number(treeRow.ref?.id);
        let entry = this.collectionCounts.get(cid);
        if (!entry) {
          if (Number.isFinite(cid) && !this.recomputing && !this.refreshTimer) {
            this.scheduleRecompute(60);
          }
          entry = {
            direct: 0,
            recursive: 0,
            hasSubcollections: false,
          };
        }
        const zoteroRecursive = Boolean(Zotero.Prefs?.get?.("recursiveCollections"));
        return formatCollectionCountBadge(entry, mode, zoteroRecursive);
      }

      const libID = Number(treeRow.ref?.libraryID);
      if (!Number.isFinite(libID)) return null;

      if (treeRow.isLibrary?.(true)) {
        return formatSimpleCountBadge(this.libraryCounts.get(libID) ?? 0, "文库条目");
      }
      if (treeRow.isUnfiled?.()) {
        return formatSimpleCountBadge(this.unfiledCounts.get(libID) ?? 0, "未分类条目");
      }
      if (treeRow.isTrash?.()) {
        return formatSimpleCountBadge(this.trashCounts.get(libID) ?? 0, "回收站");
      }
      if (treeRow.isRecentlyRead?.()) {
        return formatSimpleCountBadge(this.recentlyReadCounts.get(libID) ?? 0, "最近阅读");
      }
      if (treeRow.isPublications?.()) {
        return formatSimpleCountBadge(this.publicationsCount, "我的出版物");
      }
      if (treeRow.isRetracted?.()) {
        return formatSimpleCountBadge(this.retractedCounts.get(libID) ?? 0, "已撤稿条目");
      }
    } catch {
      // ignore row inspection error
    }
    return null;
  }

  private scheduleRecompute(delayMs: number): void {
    if (!this.started) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.recomputeAllCounts();
    }, delayMs);
  }

  private async recomputeAllCounts(): Promise<void> {
    if (!this.started) return;
    if (this.recomputing) {
      this.recomputeQueued = true;
      return;
    }
    this.recomputing = true;

    try {
      const topLevelFilter = `
        LEFT JOIN deletedItems di ON di.itemID = i.itemID
        LEFT JOIN itemAnnotations ian ON ian.itemID = i.itemID
        LEFT JOIN itemAttachments iat ON iat.itemID = i.itemID
        LEFT JOIN itemNotes ino ON ino.itemID = i.itemID
        WHERE di.itemID IS NULL
          AND ian.itemID IS NULL
          AND (iat.itemID IS NULL OR iat.parentItemID IS NULL)
          AND (ino.itemID IS NULL OR ino.parentItemID IS NULL)
      `;

      const [
        libRows,
        colRows,
        memberRows,
        unfiledRows,
        trashRows,
        pubRows,
        retractedRows,
      ] = await Promise.all([
        Zotero.DB.queryAsync(
          `SELECT i.libraryID, COUNT(*) AS cnt FROM items i ${topLevelFilter} GROUP BY i.libraryID`,
        ),
        Zotero.DB.queryAsync(
          `SELECT c.collectionID, c.parentCollectionID
           FROM collections c
           LEFT JOIN deletedCollections dc ON dc.collectionID = c.collectionID
           WHERE dc.collectionID IS NULL`,
        ),
        Zotero.DB.queryAsync(
          `SELECT ci.collectionID, ci.itemID
           FROM collectionItems ci
           JOIN collections c ON c.collectionID = ci.collectionID
           LEFT JOIN deletedCollections dc ON dc.collectionID = c.collectionID
           JOIN items i ON i.itemID = ci.itemID
           LEFT JOIN deletedItems di ON di.itemID = i.itemID
           LEFT JOIN itemAnnotations ian ON ian.itemID = i.itemID
           WHERE dc.collectionID IS NULL
             AND di.itemID IS NULL
             AND ian.itemID IS NULL`,
        ),
        Zotero.DB.queryAsync(
          `SELECT i.libraryID, COUNT(*) AS cnt
           FROM items i
           LEFT JOIN deletedItems di ON di.itemID = i.itemID
           LEFT JOIN itemAnnotations ian ON ian.itemID = i.itemID
           LEFT JOIN itemAttachments iat ON iat.itemID = i.itemID
           LEFT JOIN itemNotes ino ON ino.itemID = i.itemID
           WHERE di.itemID IS NULL
             AND ian.itemID IS NULL
             AND (iat.itemID IS NULL OR iat.parentItemID IS NULL)
             AND (ino.itemID IS NULL OR ino.parentItemID IS NULL)
             AND NOT EXISTS (
               SELECT 1
               FROM collectionItems ci
               LEFT JOIN deletedCollections dc ON dc.collectionID = ci.collectionID
               WHERE ci.itemID = i.itemID AND dc.collectionID IS NULL
             )
           GROUP BY i.libraryID`,
        ),
        Zotero.DB.queryAsync(
          `SELECT i.libraryID, COUNT(*) AS cnt
           FROM items i
           JOIN deletedItems di ON di.itemID = i.itemID
           LEFT JOIN itemAnnotations ian ON ian.itemID = i.itemID
           LEFT JOIN itemAttachments iat ON iat.itemID = i.itemID
           LEFT JOIN itemNotes ino ON ino.itemID = i.itemID
           WHERE ian.itemID IS NULL
             AND (iat.itemID IS NULL OR iat.parentItemID IS NULL)
             AND (ino.itemID IS NULL OR ino.parentItemID IS NULL)
           GROUP BY i.libraryID`,
        ),
        Zotero.DB.queryAsync(
          `SELECT COUNT(*) AS cnt
           FROM publicationsItems pi
           JOIN items i ON i.itemID = pi.itemID
           LEFT JOIN deletedItems di ON di.itemID = i.itemID
           WHERE di.itemID IS NULL`,
        ).catch(() => []),
        Zotero.DB.queryAsync(
          `SELECT i.libraryID, COUNT(*) AS cnt
           FROM retractedItems ri
           JOIN items i ON i.itemID = ri.itemID
           LEFT JOIN deletedItems di ON di.itemID = i.itemID
           WHERE di.itemID IS NULL
           GROUP BY i.libraryID`,
        ).catch(() => []),
      ]);

      const nextLib = new Map<number, number>();
      for (const r of libRows || []) {
        nextLib.set(Number(r.libraryID), Number(r.cnt) || 0);
      }

      const nodes: CollectionNode[] = (colRows || []).map((r: any) => ({
        collectionID: Number(r.collectionID),
        parentCollectionID: r.parentCollectionID == null ? null : Number(r.parentCollectionID),
      }));
      const memberships: CollectionMembership[] = (memberRows || []).map((r: any) => ({
        collectionID: Number(r.collectionID),
        itemID: Number(r.itemID),
      }));
      const nextCols = computeCollectionCounts(nodes, memberships);

      const nextUnfiled = new Map<number, number>();
      for (const r of unfiledRows || []) {
        nextUnfiled.set(Number(r.libraryID), Number(r.cnt) || 0);
      }

      const nextTrash = new Map<number, number>();
      for (const r of trashRows || []) {
        nextTrash.set(Number(r.libraryID), Number(r.cnt) || 0);
      }

      const nextRetracted = new Map<number, number>();
      for (const r of retractedRows || []) {
        nextRetracted.set(Number(r.libraryID), Number(r.cnt) || 0);
      }

      const nextPub = Number(pubRows?.[0]?.cnt) || 0;

      // Recently Read per known non-feed library
      const nextRecentlyRead = new Map<number, number>();
      if (typeof Zotero.Items?.getLastRead === "function") {
        const libsToCheck = new Set<number>([...nextLib.keys()]);
        if (Zotero.Libraries?.userLibraryID != null) {
          libsToCheck.add(Number(Zotero.Libraries.userLibraryID));
        }
        await Promise.all(
          [...libsToCheck].map(async (libID) => {
            try {
              const lib = Zotero.Libraries?.get?.(libID);
              if (lib?.libraryType === "feed") return;
              const ids = await Zotero.Items.getLastRead(libID);
              if (Array.isArray(ids)) {
                nextRecentlyRead.set(libID, ids.length);
              }
            } catch {
              // ignore unsupported library
            }
          }),
        );
      }

      this.libraryCounts = nextLib;
      this.collectionCounts = nextCols;
      this.unfiledCounts = nextUnfiled;
      this.trashCounts = nextTrash;
      this.retractedCounts = nextRetracted;
      this.publicationsCount = nextPub;
      this.recentlyReadCounts = nextRecentlyRead;
      this.hasLoadedCounts = true;

      this.invalidateAllTrees();
    } catch (error) {
      Zotero?.logError?.(error);
    } finally {
      this.recomputing = false;
      if (this.recomputeQueued && this.started) {
        this.recomputeQueued = false;
        this.scheduleRecompute(120);
      }
    }
  }

  private invalidateAllTrees(): void {
    for (const rec of this.patchedViews.values()) {
      try {
        rec.treeView.tree?.invalidate?.();
      } catch {
        // ignore
      }
    }
  }
}
