/**
 * Zotero Literature List Item Pinning Controller.
 *
 * Pins selected library items so they always stay at the top of Zotero's
 * main items list regardless of sort column or sort direction (ascending/descending),
 * with right-click context menu, keyboard shortcut (default Shift+P), and crisp row styling.
 */

import {
  comparePinPriority,
  computeTogglePinAction,
  makePinnedItemKey,
  matchesPinShortcut,
  partitionTopLevelRowsByPin,
} from "../core/pinned-items";
import {
  getLibraryPinnedKeys,
  getPinShortcut,
  onPrefChange,
  saveLibraryPinnedKeys,
} from "../core/prefs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const PIN_BADGE_CLASS = "np-pin-badge";
const PINNED_ROW_CLASS = "np-pinned-row";
const PINNED_LAST_CLASS = "np-pinned-last";

const EXCLUDED_VIEW_MODES = new Set(["duplicates", "trash", "feed", "feeds"]);

interface PatchRecord {
  target: Record<string, any>;
  key: string;
  original: Function;
}

export interface SelectionPinState {
  pinnableKeys: string[];
  allPinned: boolean;
  anyPinned: boolean;
  shortcut: string;
  supportedView: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  if (el.isContentEditable || tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  if (typeof el.closest === "function") {
    if (el.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
      return true;
    }
  }
  return false;
}

function isMainItemTree(itemTree: any): boolean {
  if (!itemTree) return false;
  return itemTree.props?.id === "main" || itemTree.id === "item-tree-main";
}

function isSupportedViewMode(viewMode: unknown): boolean {
  if (typeof viewMode !== "string" || !viewMode) return true;
  return !EXCLUDED_VIEW_MODES.has(viewMode);
}

function createPinBadgeElement(doc: Document, shortcut: string): HTMLElement {
  const badge = doc.createElementNS(HTML_NS, "span") as unknown as HTMLElement;
  badge.className = PIN_BADGE_CLASS;
  badge.setAttribute("title", `已钉住到列表顶部（右键或 ${shortcut} 取消）`);
  badge.setAttribute("aria-label", "已钉住");

  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707s.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146z",
  );
  svg.appendChild(path);
  badge.appendChild(svg as unknown as Node);
  return badge;
}

export class ItemPinningController {
  private started = false;
  private pinnedKeys: Set<string> = new Set();
  private patches: PatchRecord[] = [];
  private patchedPrototypes = new WeakSet<object>();
  private patchedRenderPrototypes = new WeakSet<object>();
  private patchedLegacyTrees = new WeakSet<object>();
  private keyHandlers = new Map<Window, (ev: KeyboardEvent) => void>();
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private unsubPref: (() => void) | null = null;
  private selfUpdatingPref = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    this.pinnedKeys = getLibraryPinnedKeys();

    this.unsubPref = onPrefChange((key) => {
      if (key === "library.pinnedItems") {
        if (this.selfUpdatingPref) return;
        this.pinnedKeys = getLibraryPinnedKeys();
        void this.refreshAllWindows();
      } else if (key === "library.pinShortcut") {
        this.invalidateAllWindows();
      }
    });
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;

    this.unsubPref?.();
    this.unsubPref = null;

    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();

    for (const [win, handler] of this.keyHandlers.entries()) {
      try {
        win.removeEventListener("keydown", handler, false);
      } catch {
        // ignore closed window
      }
    }
    this.keyHandlers.clear();

    // Restore patched methods in reverse order
    for (let i = this.patches.length - 1; i >= 0; i -= 1) {
      const rec = this.patches[i];
      try {
        rec.target[rec.key] = rec.original;
      } catch {
        // ignore
      }
    }
    this.patches = [];
    this.patchedPrototypes = new WeakSet();
    this.patchedRenderPrototypes = new WeakSet();
    this.patchedLegacyTrees = new WeakSet();

    this.refreshAllWindows();
  }

  attachWindow(win: Window): void {
    if (!this.started || !win) return;

    if (!this.keyHandlers.has(win)) {
      const onKeyDown = (ev: KeyboardEvent) => {
        if (!this.started) return;
        if (isEditableTarget(ev.target)) return;

        // Only handle shortcut when the main Library tab is active
        const tabs = (win as any).Zotero_Tabs;
        if (tabs?.selectedID && tabs.selectedID !== "zotero-pane") return;

        const isMac = Boolean(Zotero?.isMac);
        const shortcut = getPinShortcut();
        if (!matchesPinShortcut(ev, shortcut, isMac)) return;

        const state = this.getSelectionPinState(win);
        if (!state.supportedView || !state.pinnableKeys.length) return;

        ev.preventDefault();
        ev.stopPropagation();
        void this.toggleSelectedItems(win);
      };
      win.addEventListener("keydown", onKeyDown, false);
      this.keyHandlers.set(win, onKeyDown);
    }

    this.ensureTreePatched(win, 0);
  }

  detachWindow(win: Window): void {
    const handler = this.keyHandlers.get(win);
    if (handler) {
      try {
        win.removeEventListener("keydown", handler, false);
      } catch {
        // ignore
      }
      this.keyHandlers.delete(win);
    }
  }

  getItemPinKey(item: any): string {
    if (!item) return "";
    if (typeof item.isFeedItem === "boolean" && item.isFeedItem) return "";

    let target = item;
    if (item.parentID) {
      target = item.topLevelItem || Zotero?.Items?.get?.(item.parentID) || item;
    }
    if (!target || (typeof target.isFeedItem === "boolean" && target.isFeedItem)) {
      return "";
    }
    return makePinnedItemKey(target.libraryID, target.key);
  }

  isItemPinned(item: any): boolean {
    if (!this.pinnedKeys.size || !item) return false;
    const key = makePinnedItemKey(item.libraryID, item.key);
    return key ? this.pinnedKeys.has(key) : false;
  }

  isRowPinned(row: any): boolean {
    if (!this.pinnedKeys.size || !row || row.isObjectRow === false) return false;
    if ((row.level ?? 0) !== 0) return false;
    return this.isItemPinned(row.ref);
  }

  getSelectionPinState(win?: Window | null): SelectionPinState {
    const shortcut = getPinShortcut();
    const pane = (win as any)?.ZoteroPane || Zotero?.getActiveZoteroPane?.();
    const itemsView = pane?.itemsView;
    const viewMode = itemsView?.rowProvider?.viewMode ?? itemsView?.viewMode;
    const supportedView = isSupportedViewMode(viewMode);

    const items: any[] = pane?.getSelectedItems?.() || [];
    const seen = new Set<string>();
    const pinnableKeys: string[] = [];

    for (const item of items) {
      const pinKey = this.getItemPinKey(item);
      if (!pinKey || seen.has(pinKey)) continue;
      seen.add(pinKey);
      pinnableKeys.push(pinKey);
    }

    const anyPinned = pinnableKeys.some((k) => this.pinnedKeys.has(k));
    const allPinned = pinnableKeys.length > 0 && pinnableKeys.every((k) => this.pinnedKeys.has(k));

    return {
      pinnableKeys,
      allPinned,
      anyPinned,
      shortcut,
      supportedView,
    };
  }

  async toggleSelectedItems(win?: Window | null): Promise<"pin" | "unpin" | null> {
    const state = this.getSelectionPinState(win);
    if (!state.supportedView || !state.pinnableKeys.length) return null;

    const result = computeTogglePinAction(state.pinnableKeys, this.pinnedKeys);
    if (!result.changedKeys.length) return null;

    this.pinnedKeys = result.nextPinned;
    this.selfUpdatingPref = true;
    try {
      saveLibraryPinnedKeys(this.pinnedKeys);
    } finally {
      this.selfUpdatingPref = false;
    }
    await this.refreshAllWindows();
    return result.mode;
  }

  private ensureTreePatched(win: Window, attempt: number): void {
    if (!this.started) return;
    const pane = (win as any)?.ZoteroPane;
    const itemsView = pane?.itemsView;

    if (!itemsView) {
      if (attempt < 20) {
        const timer = setTimeout(() => {
          this.pendingTimers.delete(timer);
          this.ensureTreePatched(win, attempt + 1);
        }, 250);
        this.pendingTimers.add(timer);
      }
      return;
    }

    const newlyPatched = this.installItemTreePatches(win, itemsView);
    if (newlyPatched && this.pinnedKeys.size > 0) {
      void this.refreshWindowItemsView(itemsView);
    }
  }

  private installItemTreePatches(win: Window, itemsView: any): boolean {
    let didPatch = false;

    // 1. Sort hook: prefer Zotero 8+ ItemTreeRowProvider.prototype._compareRows
    const rowProvider = itemsView.rowProvider;
    const rowProviderProto = this.resolveRowProviderBaseProto(win, rowProvider);

    if (rowProviderProto && typeof rowProviderProto._compareRows === "function") {
      if (!this.patchedPrototypes.has(rowProviderProto)) {
        const origCompareRows = rowProviderProto._compareRows;
        const controller = this;
        rowProviderProto._compareRows = function (this: any, a: any, b: any) {
          if (controller.shouldApplyPinSort(this, a, b)) {
            const cmp = comparePinPriority(
              controller.isRowPinned(a),
              controller.isRowPinned(b),
            );
            if (cmp !== 0) return cmp;
          }
          return origCompareRows.call(this, a, b);
        };
        this.patches.push({
          target: rowProviderProto,
          key: "_compareRows",
          original: origCompareRows,
        });
        this.patchedPrototypes.add(rowProviderProto);
        didPatch = true;
      }
    } else if (typeof itemsView._sort === "function" && !this.patchedLegacyTrees.has(itemsView)) {
      // Fallback for older Zotero 7 builds without ItemTreeRowProvider._compareRows
      const origSort = itemsView._sort;
      const controller = this;
      itemsView._sort = function (this: any, ...args: any[]) {
        const res = origSort.apply(this, args);
        if (
          controller.started &&
          controller.pinnedKeys.size > 0 &&
          isMainItemTree(this) &&
          isSupportedViewMode(this.viewMode) &&
          Array.isArray(this._rows)
        ) {
          this._rows = partitionTopLevelRowsByPin(this._rows, (row) =>
            controller.isRowPinned(row),
          );
          if (typeof this._refreshRowMap === "function") {
            this._refreshRowMap();
          } else if (typeof this.refreshRowMap === "function") {
            this.refreshRowMap();
          }
        }
        return res;
      };
      this.patches.push({
        target: itemsView,
        key: "_sort",
        original: origSort,
      });
      this.patchedLegacyTrees.add(itemsView);
      didPatch = true;
    }

    // 2. Render hook: add pin badge + subtle highlight class on pinned rows
    const itemTreeProto = this.resolveItemTreeRenderProto(itemsView);
    if (itemTreeProto && typeof itemTreeProto._renderItem === "function") {
      if (!this.patchedRenderPrototypes.has(itemTreeProto)) {
        const origRenderItem = itemTreeProto._renderItem;
        const controller = this;
        itemTreeProto._renderItem = function (
          this: any,
          index: number,
          selection: any,
          oldDiv?: HTMLElement | null,
          columns?: any[],
        ) {
          const div: HTMLElement | null = origRenderItem.call(
            this,
            index,
            selection,
            oldDiv,
            columns,
          );
          if (div && isMainItemTree(this)) {
            controller.decorateRenderedRow(this, index, div);
          }
          return div;
        };
        this.patches.push({
          target: itemTreeProto,
          key: "_renderItem",
          original: origRenderItem,
        });
        this.patchedRenderPrototypes.add(itemTreeProto);
        didPatch = true;
      }
    }

    return didPatch;
  }

  private resolveRowProviderBaseProto(win: Window, rowProvider: any): Record<string, any> | null {
    // Prefer the base ItemTreeRowProvider.prototype so CollectionViewItemTreeRowProvider's
    // _groupedByLibrary grouping still executes first before calling super._compareRows().
    try {
      const mod = (win as any).require?.("zotero/itemTree");
      if (mod?.ItemTreeRowProvider?.prototype?._compareRows) {
        return mod.ItemTreeRowProvider.prototype;
      }
    } catch {
      // ignore
    }

    if (!rowProvider) return null;
    let proto = Object.getPrototypeOf(rowProvider);
    let candidate: Record<string, any> | null = null;
    while (proto && proto !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(proto, "_compareRows")) {
        candidate = proto;
      }
      proto = Object.getPrototypeOf(proto);
    }
    return candidate;
  }

  private resolveItemTreeRenderProto(itemsView: any): Record<string, any> | null {
    let proto = Object.getPrototypeOf(itemsView);
    while (proto && proto !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(proto, "_renderItem")) {
        return proto;
      }
      proto = Object.getPrototypeOf(proto);
    }
    return null;
  }

  private shouldApplyPinSort(rowProvider: any, a: any, b: any): boolean {
    if (!this.started || !this.pinnedKeys.size) return false;
    if (!isMainItemTree(rowProvider?.itemTree)) return false;
    if (!isSupportedViewMode(rowProvider?.viewMode)) return false;
    if (!a || !b) return false;
    if (a.isObjectRow === false || b.isObjectRow === false) return false;
    if ((a.level ?? 0) !== 0 || (b.level ?? 0) !== 0) return false;
    return Boolean(a.ref && b.ref);
  }

  private decorateRenderedRow(itemTree: any, index: number, div: HTMLElement): void {
    const rowProvider = itemTree.rowProvider;
    const viewMode = rowProvider?.viewMode ?? itemTree.viewMode;
    const supported = this.started && isSupportedViewMode(viewMode);
    const row = supported ? itemTree.getRow?.(index) : null;
    const pinned = Boolean(supported && this.isRowPinned(row));

    div.classList.toggle(PINNED_ROW_CLASS, pinned);

    let isLastPinned = false;
    if (pinned) {
      const nextRow = itemTree.getRow?.(index + 1);
      if (nextRow && nextRow.isObjectRow !== false && (nextRow.level ?? 0) === 0) {
        isLastPinned = !this.isRowPinned(nextRow);
      }
    }
    div.classList.toggle(PINNED_LAST_CLASS, isLastPinned);

    div.querySelector(`.${PIN_BADGE_CLASS}`)?.remove();
    if (!pinned) return;

    const primaryCell = div.querySelector(".cell.primary") as HTMLElement | null;
    if (!primaryCell) return;

    const doc = div.ownerDocument;
    if (!doc) return;
    const badge = createPinBadgeElement(doc, getPinShortcut());
    const textSpan = primaryCell.querySelector(".cell-text");
    if (textSpan && textSpan.parentNode === primaryCell) {
      primaryCell.insertBefore(badge, textSpan);
    } else {
      primaryCell.prepend(badge);
    }
  }

  private async refreshWindowItemsView(itemsView: any): Promise<void> {
    if (!itemsView) return;
    try {
      if (typeof itemsView.sort === "function") {
        await itemsView.sort();
      }
    } catch (error) {
      Zotero?.logError?.(error);
    }
    try {
      itemsView.tree?.invalidate?.();
    } catch {
      // ignore
    }
  }

  private async refreshAllWindows(): Promise<void> {
    const wins = Zotero?.getMainWindows?.() ?? [];
    await Promise.all(
      wins.map(async (win: any) => {
        const itemsView = win?.ZoteroPane?.itemsView;
        if (itemsView) {
          await this.refreshWindowItemsView(itemsView);
        }
      }),
    );
  }

  private invalidateAllWindows(): void {
    const wins = Zotero?.getMainWindows?.() ?? [];
    for (const win of wins as any[]) {
      try {
        win?.ZoteroPane?.itemsView?.tree?.invalidate?.();
      } catch {
        // ignore
      }
    }
  }
}
