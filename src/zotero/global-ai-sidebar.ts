/**
 * Global Zotero AI Side-by-Side Panel controller:
 * - Inserts a theme-matched top-right toolbar button in `#zotero-tabs-toolbar`
 * - Binds a configurable global hotkey (default `Shift+A`) to toggle the AI panel from anywhere
 * - Mounts a resizable side-by-side `SummaryAiDrawer` beside Zotero's main content deck
 *   (never covering the main library or PDF reader!)
 * - Automatically loads multi-selected Zotero items / PDFs / EasyRead translated documents
 */

import { ADDON_CONFIG } from "../core/constants";
import { matchesPinShortcut, normalizeShortcut } from "../core/pinned-items";
import { getRawPref } from "../core/prefs";
import { DEFAULT_AI_SHORTCUT } from "../core/summary-ai";
import { SummaryAiDrawer } from "./summary-ai-drawer";
import type { MdSharedDockView, MdSidebarController } from "./md-sidebar-pane";
import type { SummaryTabController } from "./summary-tab";
import type { SummaryRecord } from "../core/summary-filter";
import { AI_TOOLBAR_BUTTON_ID, placeNotesPlusToolbarButton } from "./tabs-toolbar";

const AI_HOST_WRAP_CLASS = "np-global-ai-host";

/** Views hosted by the shared dock, in switch-bar order. */
type DockView = "ai" | "md" | "summary";

/** The summary dashboard needs room; the dock widens to this when it is shown. */
const SUMMARY_MIN_WIDTH = 640;

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.localName || el.tagName || "").toLowerCase();
  return Boolean(
    el.isContentEditable ||
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      tag === "textbox",
  );
}

interface GlobalWindowEntry {
  win: Window;
  drawer: SummaryAiDrawer;
  hostParent: HTMLElement;
  origHostStyle: { display: string; flexDirection: string };
  contentChild: HTMLElement | null;
  origChildFlex: string;
  keyHandler: (ev: KeyboardEvent) => void;
  toolbarBtn: HTMLElement | null;
  mdView: MdSharedDockView;
  aiButton: HTMLButtonElement;
  mdButton: HTMLButtonElement;
  summaryButton: HTMLButtonElement;
  summaryHost: HTMLElement;
  summaryMounted: boolean;
  /** Dock width to restore when leaving the summary view. */
  restoreWidth: number | null;
  activeView: DockView;
}

export class GlobalAiSidebarController {
  private entries = new Map<Window, GlobalWindowEntry>();

  constructor(
    private readonly mdSidebar: MdSidebarController,
    private readonly summaryTab: SummaryTabController,
  ) {}

  getShortcut(): string {
    return normalizeShortcut(
      String(getRawPref("ai.shortcut", DEFAULT_AI_SHORTCUT) || DEFAULT_AI_SHORTCUT),
      DEFAULT_AI_SHORTCUT,
    );
  }

  attachWindow(win: Window): void {
    if (!win?.document || this.entries.has(win)) return;
    const doc = win.document;

    // 1. Insert top-right toolbar button in `#zotero-tabs-toolbar`
    const toolbarBtn = this.insertToolbarButton(win);

    // 2. Find main content container to dock side-by-side without overlapping
    const hostParent = (doc.getElementById("browser") ||
      doc.getElementById("zotero-tab-deck")?.parentElement ||
      doc.getElementById("main-window")) as HTMLElement | null;
    if (!hostParent) return;

    const contentChild = (doc.getElementById("zotero-tab-deck") ||
      doc.getElementById("appcontent") ||
      (hostParent.firstElementChild as HTMLElement | null)) as HTMLElement | null;

    const origHostStyle = {
      display: hostParent.style.display,
      flexDirection: hostParent.style.flexDirection,
    };
    const origChildFlex = contentChild ? contentChild.style.flex : "";

    const drawer = new SummaryAiDrawer(doc, {
      hostWindow: win,
      onApplyToComment: async () => false,
      onToast: (msg) => {
        try {
          const pw = new (Zotero as any).ProgressWindow({ closeOnClick: true });
          pw.changeHeadline("Notes-Plus AI");
          pw.addDescription(msg);
          pw.show();
          pw.startCloseTimer(2400);
        } catch {
          // ignore
        }
      },
      onVisibilityChange: (open) => {
        if (open) {
          hostParent.style.display = "flex";
          hostParent.style.flexDirection = "row";
          if (contentChild) {
            contentChild.style.flex = "1 1 auto";
            contentChild.style.minWidth = "0";
          }
        } else {
          hostParent.style.display = origHostStyle.display;
          hostParent.style.flexDirection = origHostStyle.flexDirection;
          if (contentChild) {
            contentChild.style.flex = origChildFlex;
          }
        }
        toolbarBtn?.classList.toggle("active", open);
        toolbarBtn?.setAttribute("open", open ? "true" : "false");
        this.syncReaderMdButtons(open && this.entries.get(win)?.activeView === "md");
      },
    });
    drawer.root.classList.add(AI_HOST_WRAP_CLASS);
    for (const child of [...drawer.root.children]) {
      if (!child.classList.contains("np-ai-drawer-resizer")) child.classList.add("np-shared-ai-content");
    }
    const switcher = doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as HTMLDivElement;
    switcher.className = "np-shared-dock-switcher";
    const makeButton = (label: string) => {
      const button = doc.createElementNS("http://www.w3.org/1999/xhtml", "button") as HTMLButtonElement;
      button.type = "button";
      button.textContent = label;
      return button;
    };
    const mdButton = makeButton("MD");
    mdButton.title = "MD Notes";
    const summaryButton = makeButton("Summary");
    summaryButton.title = "Notes Cards";
    const aiButton = makeButton("AI");
    aiButton.title = "Notes-Plus AI";
    const closeButton = makeButton("✕");
    closeButton.title = "关闭侧边面板";
    closeButton.className = "np-shared-dock-close";
    closeButton.addEventListener("click", () => drawer.close());
    switcher.append(mdButton, summaryButton, aiButton, closeButton);
    drawer.root.prepend(switcher);
    const mdView = this.mdSidebar.createSharedDockView(win);
    mdView.root.classList.add("np-shared-md-view");
    drawer.root.append(mdView.root);
    const summaryHost = doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as HTMLDivElement;
    summaryHost.className = "np-shared-summary-view";
    drawer.root.append(summaryHost);
    hostParent.appendChild(drawer.root as unknown as Node);

    const keyHandler = (ev: KeyboardEvent) => {
      if (isEditableTarget(ev.target)) return;
      if (matchesPinShortcut(ev, this.getShortcut())) {
        ev.preventDefault();
        ev.stopPropagation();
        void this.toggleForWindow(win);
      }
    };
    win.addEventListener("keydown", keyHandler, true);

    const entry: GlobalWindowEntry = {
      win,
      drawer,
      hostParent,
      origHostStyle,
      contentChild,
      origChildFlex,
      keyHandler,
      toolbarBtn,
      mdView,
      aiButton,
      mdButton,
      summaryButton,
      summaryHost,
      summaryMounted: false,
      restoreWidth: null,
      activeView: "ai",
    };
    mdButton.addEventListener("click", () => void this.showMarkdownForWindow(win));
    summaryButton.addEventListener("click", () => void this.showSummaryForWindow(win));
    aiButton.addEventListener("click", () => void this.showAiForWindow(win));
    this.entries.set(win, entry);
    this.activateView(entry, "ai");
  }

  detachWindow(win: Window): void {
    const entry = this.entries.get(win);
    if (!entry) return;
    this.entries.delete(win);

    win.removeEventListener("keydown", entry.keyHandler, true);
    if (entry.summaryMounted) {
      this.summaryTab.unmount();
      entry.summaryMounted = false;
    }
    this.mdSidebar.disposeSharedDockView(win);
    entry.drawer.close();
    entry.drawer.dispose();
    entry.toolbarBtn?.remove();
    entry.hostParent.style.display = entry.origHostStyle.display;
    entry.hostParent.style.flexDirection = entry.origHostStyle.flexDirection;
    if (entry.contentChild) {
      entry.contentChild.style.flex = entry.origChildFlex;
    }
  }

  stop(): void {
    for (const win of [...this.entries.keys()]) {
      this.detachWindow(win);
    }
  }

  async toggleForWindow(win?: Window | null): Promise<void> {
    const targetWin = win || Zotero?.getMainWindow?.();
    if (!targetWin) return;
    if (!this.entries.has(targetWin)) {
      this.attachWindow(targetWin);
    }
    const entry = this.entries.get(targetWin);
    if (!entry) return;

    if (entry.drawer.openState && entry.activeView === "ai") {
      entry.drawer.close();
      return;
    }
    this.activateView(entry, "ai");
    entry.drawer.open();
    await entry.drawer.loadSelectedZoteroItems({ silentIfEmpty: true });
  }

  private activateView(entry: GlobalWindowEntry, view: DockView): void {
    const previous = entry.activeView;
    if (view === "summary" && previous !== "summary") {
      entry.restoreWidth = entry.drawer.width;
      if (entry.drawer.width < SUMMARY_MIN_WIDTH) {
        entry.drawer.setWidth(SUMMARY_MIN_WIDTH);
      }
    } else if (view !== "summary" && previous === "summary" && entry.restoreWidth != null) {
      entry.drawer.setWidth(entry.restoreWidth);
      entry.restoreWidth = null;
    }
    entry.activeView = view;
    entry.drawer.root.classList.toggle("is-md-view", view === "md");
    entry.drawer.root.classList.toggle("is-summary-view", view === "summary");
    entry.mdButton.setAttribute("aria-pressed", String(view === "md"));
    entry.summaryButton.setAttribute("aria-pressed", String(view === "summary"));
    entry.aiButton.setAttribute("aria-pressed", String(view === "ai"));
    this.syncReaderMdButtons(entry.drawer.openState && view === "md");
  }

  private syncReaderMdButtons(open: boolean): void {
    for (const reader of Zotero.Reader?._readers ?? []) {
      reader?._iframeWindow?.document?.querySelectorAll?.('[data-np-role="md-pane"]')
        ?.forEach((button: HTMLElement) => button.classList.toggle("active", open));
    }
  }

  private selectedItem(win: Window): any | null {
    const selectedTab = String((win as any).Zotero_Tabs?.selectedID || "");
    const readerItem = Zotero.Reader?.getByTabID?.(selectedTab)?.itemID;
    return readerItem || (win as any).ZoteroPane?.getSelectedItems?.()?.[0] || null;
  }

  async showMarkdownForWindow(win?: Window | null, itemOrId?: any): Promise<void> {
    const targetWin = win || Zotero?.getMainWindow?.();
    if (!targetWin) return;
    if (!this.entries.has(targetWin)) this.attachWindow(targetWin);
    const entry = this.entries.get(targetWin);
    if (!entry) return;
    this.activateView(entry, "md");
    entry.drawer.open();
    const tabs = (targetWin as any).Zotero_Tabs;
    const activeTab = tabs?._tabs?.find((tab: any) => tab.id === tabs.selectedID);
    if (itemOrId === undefined && activeTab?.type === `${ADDON_CONFIG.addonRef}-md-tab` && activeTab.data?.path) {
      await entry.mdView.openStandaloneFile(String(activeTab.data.path));
    } else {
      await entry.mdView.setItem(itemOrId ?? this.selectedItem(targetWin));
    }
    entry.mdButton.focus();
  }

  async showSummaryForWindow(
    win?: Window | null,
    options: { parentItemKey?: string; attachmentID?: number } = {},
  ): Promise<void> {
    const targetWin = win || Zotero?.getMainWindow?.();
    if (!targetWin) return;
    if (!this.entries.has(targetWin)) this.attachWindow(targetWin);
    const entry = this.entries.get(targetWin);
    if (!entry) return;
    this.activateView(entry, "summary");
    entry.summaryMounted = true;
    await this.summaryTab.mountInto(entry.summaryHost, options);
    entry.drawer.open();
    entry.summaryButton.focus();
  }

  async showAiForWindow(win?: Window | null): Promise<void> {
    const targetWin = win || Zotero?.getMainWindow?.();
    if (!targetWin) return;
    if (!this.entries.has(targetWin)) this.attachWindow(targetWin);
    const entry = this.entries.get(targetWin);
    if (!entry) return;
    this.activateView(entry, "ai");
    entry.drawer.open();
  }

  toggleMarkdownForReader(reader: any): boolean {
    const win = Zotero?.getMainWindow?.();
    if (!win) return false;
    const entry = this.entries.get(win);
    if (entry?.drawer.openState && entry.activeView === "md") {
      entry.drawer.close();
      return false;
    }
    void this.showMarkdownForWindow(win, reader?.itemID);
    return true;
  }

  isMarkdownOpen(win?: Window | null): boolean {
    const entry = this.entries.get(win || Zotero?.getMainWindow?.());
    return Boolean(entry?.drawer.openState && entry.activeView === "md");
  }

  async appendMarkdownForReader(reader: any, markdown: string): Promise<void> {
    const win = Zotero?.getMainWindow?.();
    if (!win) return;
    await this.showMarkdownForWindow(win, reader?.itemID);
    await this.entries.get(win)?.mdView.appendMarkdownToActiveOrCreate(markdown);
  }

  async appendRecordsForReader(reader: any, records: SummaryRecord[]): Promise<void> {
    if (!records.length) return;
    const win = Zotero?.getMainWindow?.();
    if (!win) return;
    await this.showMarkdownForWindow(win, reader?.itemID);
    await this.entries.get(win)?.mdView.appendRecordsToActiveOrCreate(records);
  }

  async openAndInterpretSelection(
    win?: Window | null,
    options: { autoAction?: "deepread" | "summarize" | "translate" } = {},
  ): Promise<void> {
    const targetWin = win || Zotero?.getMainWindow?.();
    if (!targetWin) return;
    if (!this.entries.has(targetWin)) {
      this.attachWindow(targetWin);
    }
    const entry = this.entries.get(targetWin);
    if (!entry) return;

    this.activateView(entry, "ai");
    entry.drawer.open();
    const loaded = await entry.drawer.loadSelectedZoteroItems({ replace: true });
    if (loaded > 0 && options.autoAction) {
      await entry.drawer.triggerQuickAction(options.autoAction);
    }
  }

  private insertToolbarButton(win: Window): HTMLElement | null {
    const doc = win.document;
    const existing = doc.getElementById(AI_TOOLBAR_BUTTON_ID);
    if (existing) return existing;

    const createXUL = (doc as any).createXULElement;
    const btn: HTMLElement = createXUL
      ? createXUL.call(doc, "toolbarbutton")
      : (doc.createElementNS("http://www.w3.org/1999/xhtml", "button") as unknown as HTMLElement);
    const shortcut = this.getShortcut();
    btn.id = AI_TOOLBAR_BUTTON_ID;
    btn.classList.add("zotero-tb-button", "np-ai-toolbar-button");
    btn.setAttribute("tabindex", "-1");
    btn.setAttribute("tooltiptext", `打开 Notes-Plus AI 侧边解读 (${shortcut})`);
    btn.setAttribute("aria-label", `打开 Notes-Plus AI 侧边解读 (${shortcut})`);
    btn.setAttribute("image", `${rootURI}content/icons/notesplus-ai.svg`);
    btn.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    btn.addEventListener("command", () => void this.toggleForWindow(win));
    if (!createXUL) {
      btn.addEventListener("click", () => void this.toggleForWindow(win));
    }

    placeNotesPlusToolbarButton(doc, btn);

    return btn;
  }
}
