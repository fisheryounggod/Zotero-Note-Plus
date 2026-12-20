/**
 * Zotero Excalidraw Viewer & Editor Tab Controller + Obsidian `projects/Mindmaps` Bridge.
 *
 * Inspired by `018/zotero-excalidraw`, upgraded with:
 * - Native Obsidian `.excalidraw.md` (compressed-json + Text Elements) two-way compatibility
 * - Auto-detection of Obsidian vault `projects/Mindmaps` directory
 * - Live push of selected Notes Summary / Zotero Library notes into open Excalidraw tabs
 * - Collapsible in-tab Zotero & EasyRead notes sidebar + clickable zotero:// & easyread:// links
 */

import { ADDON_CONFIG } from "../core/constants";
import {
  buildExcalidrawElementsForCards,
  ExcalidrawCardContentMode,
  ExcalidrawNoteCardInput,
  normalizeExcalidrawCardContentMode,
} from "../core/excalidraw-cards";
import { recoverGarbledPdfComment } from "../core/annotation-comment-encoding";
import {
  displayNameFromExcalidrawFile,
  ExcalidrawSceneData,
  isExcalidrawFileName,
  ParsedExcalidrawFile,
} from "../core/excalidraw-format";
import { formatRecordDate } from "../core/export";
import { stripHtmlToPlainText } from "../core/markdown";
import { getRawPref, setRawPref } from "../core/prefs";
import { SummaryRecord } from "../core/summary-filter";
import { AnnotationStore } from "./annotation-store";
import { EasyReadStore } from "./easyread-store";
import { ExcalidrawCanvasInfo, ExcalidrawStore } from "./excalidraw-store";
import {
  EXCALIDRAW_TOOLBAR_BUTTON_ID,
  placeNotesPlusToolbarButton,
} from "./tabs-toolbar";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const EXCALIDRAW_TAB_TYPE = `${ADDON_CONFIG.addonRef}-excalidraw`;
const SANDBOXED_SCRIPTS = 0x80;

interface ExcalidrawLiveHandlers {
  appendElements?: (elements: any[], files: Record<string, any>) => void;
  reloadFromDisk?: () => void;
  saveBeforeClose?: () => Promise<void> | void;
}

interface ExcalidrawTabSession {
  sessionId: string;
  tabID: string;
  win: any;
  filePath: string;
  browser: any;
  handlers?: ExcalidrawLiveHandlers;
}

function htmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  return node;
}

function xulEl(doc: Document, tag: string): any {
  const xulDoc = doc as Document & { createXULElement?: (name: string) => any };
  return xulDoc.createXULElement
    ? xulDoc.createXULElement(tag)
    : doc.createElement(tag);
}

function safeGetField(item: any, field: string): string {
  if (!item || typeof item.getField !== "function") return "";
  try {
    return String(item.getField(field, false, true) || "").trim();
  } catch {
    return "";
  }
}

function getSelectedZoteroItems(win?: Window): any[] {
  try {
    const pane = (win as any)?.ZoteroPane || Zotero.getActiveZoteroPane?.();
    return pane?.getSelectedItems?.() || [];
  } catch {
    return [];
  }
}

function showZoteroNotification(title: string, body: string): void {
  try {
    const PW = (Zotero as any)?.ProgressWindow;
    if (PW) {
      const pw = new PW({ closeOnClick: true });
      pw.changeHeadline(title);
      pw.addDescription(body);
      pw.show();
      pw.startCloseTimer(3200);
    }
  } catch {
    // ignore
  }
}

export class ExcalidrawTabController {
  readonly store: ExcalidrawStore;
  private readonly annotationStore: AnnotationStore;
  private readonly easyReadStore: EasyReadStore;
  private readonly sessions = new Map<string, ExcalidrawTabSession>();
  private sessionSeq = 0;
  private cachedBridge?: ReturnType<ExcalidrawTabController["createBridge"]>;

  constructor(annotationStore: AnnotationStore, excalidrawStore?: ExcalidrawStore) {
    this.annotationStore = annotationStore;
    this.store = excalidrawStore || new ExcalidrawStore();
    this.easyReadStore = new EasyReadStore();
  }

  /**
   * Public bridge exposed as `Zotero.NotesPlus.excalidrawBridge` for `excalidraw-app.js`.
   * Memoized so React hooks receiving `bridge` keep a stable object reference.
   */
  get bridge() {
    if (!this.cachedBridge) {
      this.cachedBridge = this.createBridge();
    }
    return this.cachedBridge;
  }

  private createBridge() {
    return {
      getSession: (sessionId: string) => {
        const s = this.sessions.get(sessionId);
        return s ? { sessionId: s.sessionId, filePath: s.filePath, tabID: s.tabID } : null;
      },
      getFolderPath: () => this.store.resolveExcalidrawFolder(),
      pickFile: () => this.pickLocalExcalidrawFile(),
      listCanvases: () => this.store.listCanvases(),
      loadCanvas: (filePath: string) => this.store.readCanvas(filePath),
      saveCanvas: async (
        filePath: string,
        scene: Partial<ExcalidrawSceneData>,
        meta?: Partial<ParsedExcalidrawFile>,
      ) => {
        await this.store.saveCanvas(filePath, scene, meta);
        setRawPref("excalidraw.lastFilePath", filePath);
      },
      createCanvas: async (name: string) => {
        const created = await this.store.createCanvas(name);
        setRawPref("excalidraw.lastFilePath", created.filePath);
        return created;
      },
      switchSessionFile: (sessionId: string, newFilePath: string) => {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        session.filePath = newFilePath;
        setRawPref("excalidraw.lastFilePath", newFilePath);
        this.updateTabTitle(session, displayNameFromExcalidrawFile(newFilePath.split(/[\\/]/).pop() || ""));
      },
      openInObsidian: (filePath: string) => this.store.openInObsidian(filePath),
      openLink: (url: string) => this.openExternalOrZoteroLink(url),
      getCardContentMode: () => this.store.getCardContentMode(),
      setCardContentMode: (mode: string) => this.store.setCardContentMode(mode),
      listQuickNotes: (query: string) => this.listQuickNotesForSidebar(query),
      buildElementsForRecords: async (
        records: SummaryRecord[],
        existingElements: any[],
        contentMode?: ExcalidrawCardContentMode,
      ) => {
        const cards = await this.store.convertSummaryRecordsToCards(records);
        return buildExcalidrawElementsForCards(cards, existingElements, {
          contentMode: contentMode
            ? normalizeExcalidrawCardContentMode(contentMode)
            : this.store.getCardContentMode(),
        });
      },
      registerLiveHandlers: (sessionId: string, handlers: ExcalidrawLiveHandlers) => {
        const session = this.sessions.get(sessionId);
        if (session) session.handlers = handlers;
      },
      unregisterLiveHandlers: (sessionId: string) => {
        const session = this.sessions.get(sessionId);
        if (session) session.handlers = undefined;
      },
    };
  }

  private updateTabTitle(session: ExcalidrawTabSession, displayName: string): void {
    try {
      const title = displayName ? `Excalidraw · ${displayName}` : "Excalidraw 白板";
      const tabs = session.win?.Zotero_Tabs;
      if (typeof tabs?.rename === "function") {
        tabs.rename(session.tabID, title);
      } else if (Array.isArray(tabs?._tabs)) {
        const t = tabs._tabs.find((x: any) => x.id === session.tabID);
        if (t) t.title = title;
      }
    } catch {
      // ignore
    }
  }

  private findSessionByFilePath(filePath: string): ExcalidrawTabSession | undefined {
    const norm = filePath.replace(/\\/g, "/");
    for (const s of this.sessions.values()) {
      if (s.filePath.replace(/\\/g, "/") === norm) {
        const tabs = s.win?.Zotero_Tabs;
        if (!s.win?.closed && tabs?._tabs?.some((t: any) => t.id === s.tabID)) {
          return s;
        }
      }
    }
    return undefined;
  }

  /**
   * Opens an Excalidraw editor tab inside Zotero for the specified `.excalidraw.md` / `.excalidraw` file
   * (or the most recently used / first board in Obsidian `projects/Mindmaps`).
   */
  async openCanvas(filePath?: string): Promise<void> {
    try {
      const win = (Zotero.getMainWindow?.() || Zotero.getMainWindows?.()?.[0]) as any;
      const tabs = win?.Zotero_Tabs || (typeof Zotero_Tabs !== "undefined" ? Zotero_Tabs : null);
      if (!win || !tabs) {
        showZoteroNotification("Notes-Plus Excalidraw", "无法获取 Zotero 主窗口标签页控制器");
        return;
      }

      let targetPath = (filePath || "").trim();
      if (!targetPath) {
        try {
          const lastPath = String(getRawPref("excalidraw.lastFilePath", "") || "").trim();
          const canvases = await this.store.listCanvases();
          if (lastPath && canvases.some((c) => c.filePath === lastPath)) {
            targetPath = lastPath;
          } else if (canvases.length > 0) {
            targetPath = canvases[0].filePath;
          } else {
            const created = await this.store.createCanvas(
              `思维导图-${new Date().toISOString().slice(0, 10)}`,
            );
            targetPath = created.filePath;
          }
        } catch (err) {
          Zotero?.logError?.(err);
          showZoteroNotification(
            "Notes-Plus Excalidraw",
            `初始化白板目录失败（仍会打开白板，可手动点击「打开文件」）：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      // Reuse existing tab if this canvas is already open
      if (targetPath) {
        const existing = this.findSessionByFilePath(targetPath);
        if (existing) {
          existing.win.Zotero_Tabs.select(existing.tabID);
          return;
        }
        setRawPref("excalidraw.lastFilePath", targetPath);
      }

      const displayName = targetPath
        ? displayNameFromExcalidrawFile(targetPath.split(/[\\/]/).pop() || "")
        : "";
      const sessionId = `ex-${Date.now().toString(36)}-${++this.sessionSeq}`;

      const added = tabs.add({
        type: EXCALIDRAW_TAB_TYPE,
        title: displayName ? `Excalidraw · ${displayName}` : "Excalidraw 白板",
        data: { filePath: targetPath, sessionId },
        select: true,
        onClose: () => {
          const s = this.sessions.get(sessionId);
          if (s?.handlers?.saveBeforeClose) {
            try {
              void s.handlers.saveBeforeClose();
            } catch {
              // ignore
            }
          }
          this.sessions.delete(sessionId);
        },
      });

      const container: HTMLElement = added.container;
      const doc = container.ownerDocument!;

      // Wrap in a XUL <vbox flex="1"> instead of mutating <tab-content> inline display,
      // so Zotero 10's #tabs-deck visibility & tab switching stay intact.
      const root = xulEl(doc, "vbox");
      root.setAttribute("class", "np-excalidraw-tab-root");
      root.setAttribute("flex", "1");
      root.style.cssText =
        "flex: 1 1 0; display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; overflow: hidden;";

      const browser = xulEl(doc, "browser");
      browser.setAttribute("class", "np-excalidraw-browser");
      browser.setAttribute("type", "content");
      browser.setAttribute("flex", "1");
      browser.setAttribute("disableglobalhistory", "true");
      browser.style.cssText =
        "flex: 1 1 0; width: 100%; height: 100%; min-height: 0; border: 0; display: block;";

      const url = `chrome://${ADDON_CONFIG.addonRef}/content/excalidraw/excalidraw.html?session=${encodeURIComponent(sessionId)}`;
      browser.setAttribute("src", url);

      const session: ExcalidrawTabSession = {
        sessionId,
        tabID: added.id,
        win,
        filePath: targetPath,
        browser,
      };
      this.sessions.set(sessionId, session);

      root.appendChild(browser as unknown as Node);
      container.appendChild(root as unknown as Node);

      const configureBrowser = () => {
        if (!browser || !browser.isConnected) return;
        try {
          if (browser.browsingContext) {
            browser.browsingContext.sandboxFlags &= ~SANDBOXED_SCRIPTS;
          }
          if (browser.docShell) {
            browser.docShell.windowDraggingAllowed = true;
          }
          browser.docShellIsActive = true;
        } catch {
          // ignore
        }
      };

      configureBrowser();

      // Fallback only if Gecko left the <browser> on about:blank after initial mount
      win.setTimeout(() => {
        if (!browser || !browser.isConnected) return;
        configureBrowser();
        try {
          const currentSpec = String(browser.currentURI?.spec || "");
          if (
            (!currentSpec || currentSpec === "about:blank") &&
            typeof browser.loadURI === "function" &&
            typeof Services !== "undefined"
          ) {
            const uri = Services.io.newURI(url);
            browser.loadURI(uri, {
              triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            });
          }
        } catch (err) {
          Zotero?.logError?.(err);
        }
      }, 250);

      container.addEventListener("tab-selection-change", (ev: any) => {
        try {
          browser.docShellIsActive = Boolean(ev?.detail?.selected);
        } catch {
          // ignore
        }
      });
    } catch (err) {
      Zotero?.logError?.(err);
      showZoteroNotification(
        "Notes-Plus Excalidraw",
        `打开白板失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Opens a native file picker to select any local `.excalidraw.md` or `.excalidraw` file
   * (e.g. from any Obsidian subfolder such as `projects/文献精读/...`).
   */
  async pickLocalExcalidrawFile(): Promise<string | null> {
    try {
      const win = Zotero.getMainWindow?.() as any;
      const FP = (win as any)?.FilePicker || (Zotero as any)?.FilePicker;
      if (FP) {
        const fp = new FP();
        fp.init(win, "选择 Excalidraw 白板文件 (.excalidraw.md / .excalidraw)", fp.modeOpen);
        fp.appendFilter("Excalidraw (*.excalidraw.md, *.excalidraw)", "*.excalidraw.md; *.excalidraw; *.md");
        fp.appendFilters(fp.filterAll);
        const res = await fp.show();
        if (res === fp.returnOK && fp.file) {
          return String(fp.file);
        }
        return null;
      }
      const classes = typeof Components !== "undefined" ? Components.classes : Cc;
      const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
      const fp = classes["@mozilla.org/filepicker;1"].createInstance(interfaces.nsIFilePicker);
      fp.init(win, "选择 Excalidraw 白板文件 (.excalidraw.md / .excalidraw)", interfaces.nsIFilePicker.modeOpen);
      fp.appendFilter("Excalidraw (*.excalidraw.md, *.excalidraw)", "*.excalidraw.md; *.excalidraw; *.md");
      fp.appendFilters(interfaces.nsIFilePicker.filterAll);
      return await new Promise<string | null>((resolve) => {
        fp.open((rv: number) => {
          resolve(rv === interfaces.nsIFilePicker.returnOK && fp.file?.path ? String(fp.file.path) : null);
        });
      });
    } catch {
      return null;
    }
  }

  /**
   * Opens a Zotero attachment item if it points to an `.excalidraw.md` or `.excalidraw` file.
   */
  async openAttachmentIfExcalidraw(item: any): Promise<boolean> {
    if (!item?.isAttachment?.()) return false;
    const filePath = String(item.getFilePath?.() || "").trim();
    const title = String(item.getField?.("title") || "").trim();
    if (!filePath || (!isExcalidrawFileName(filePath) && !isExcalidrawFileName(title))) {
      return false;
    }
    await this.openCanvas(filePath);
    return true;
  }

  /**
   * Appends SummaryRecords to a target `.excalidraw.md` file (and live-pushes them into the
   * open Excalidraw tab if that file is already open!).
   */
  async addRecordsToCanvas(
    filePath: string,
    records: SummaryRecord[],
    options: {
      openTab?: boolean;
      linkToParentItems?: boolean;
      contentMode?: ExcalidrawCardContentMode;
    } = {},
  ): Promise<{ filePath: string; count: number }> {
    const cards = await this.store.convertSummaryRecordsToCards(records);
    const res = await this.store.appendCardsToCanvas(filePath, cards, {
      contentMode: options.contentMode,
    });
    setRawPref("excalidraw.lastFilePath", filePath);

    if (options.linkToParentItems) {
      const parentIDs = [
        ...new Set(records.map((r) => r.parentItemID).filter((id): id is number => Boolean(id))),
      ];
      for (const pid of parentIDs) {
        await this.store.linkCanvasToZoteroItem(filePath, pid);
      }
    }

    const openSession = this.findSessionByFilePath(filePath);
    if (openSession?.handlers?.appendElements) {
      openSession.handlers.appendElements(res.addedElements, res.addedFiles);
      if (options.openTab !== false) {
        openSession.win.Zotero_Tabs.select(openSession.tabID);
      }
    } else if (options.openTab !== false) {
      await this.openCanvas(filePath);
    }

    return { filePath, count: cards.length };
  }

  /**
   * Creates a new `.excalidraw.md` canvas in Obsidian `projects/Mindmaps` pre-populated with
   * the selected notes, and optionally opens it in Zotero immediately.
   */
  async createCanvasWithRecords(
    name: string,
    records: SummaryRecord[],
    options: {
      openTab?: boolean;
      linkToParentItems?: boolean;
      contentMode?: ExcalidrawCardContentMode;
    } = {},
  ): Promise<{ filePath: string; displayName: string; count: number }> {
    const cards = await this.store.convertSummaryRecordsToCards(records);
    const created = await this.store.createCanvas(name, cards, {
      contentMode: options.contentMode,
    });
    setRawPref("excalidraw.lastFilePath", created.filePath);

    if (options.linkToParentItems) {
      const parentIDs = [
        ...new Set(records.map((r) => r.parentItemID).filter((id): id is number => Boolean(id))),
      ];
      for (const pid of parentIDs) {
        await this.store.linkCanvasToZoteroItem(created.filePath, pid);
      }
    }

    if (options.openTab !== false) {
      await this.openCanvas(created.filePath);
    }

    return {
      filePath: created.filePath,
      displayName: created.displayName,
      count: cards.length,
    };
  }

  /**
   * Handles clicking a card link inside Excalidraw (`zotero://`, `easyread://`, `obsidian://`, `https://`).
   */
  async openExternalOrZoteroLink(rawUrl: string): Promise<void> {
    const url = String(rawUrl ?? "").trim();
    if (!url) return;

    // Handle zotero://open-pdf/library/items/<key>?page=...&annotation=... natively inside Zotero
    const openPdfMatch = url.match(/^zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/([A-Z0-9]+)(?:\?(.*))?$/i);
    if (openPdfMatch) {
      try {
        const key = openPdfMatch[1];
        const params = new URLSearchParams(openPdfMatch[2] || "");
        const libID = Number(Zotero.Libraries?.userLibraryID ?? 1);
        const item = Zotero.Items.getByLibraryAndKey?.(libID, key);
        if (item) {
          await Zotero.Reader.open(item.id, {
            annotationKey: params.get("annotation") || undefined,
            pageLabel: params.get("page") || undefined,
          });
          return;
        }
      } catch {
        // fall through to launchURL
      }
    }

    // Handle zotero://select/library/items/<key>
    const selectMatch = url.match(/^zotero:\/\/select\/(?:library|groups\/\d+)\/items\/([A-Z0-9]+)/i);
    if (selectMatch) {
      try {
        const key = selectMatch[1];
        const libID = Number(Zotero.Libraries?.userLibraryID ?? 1);
        const item = Zotero.Items.getByLibraryAndKey?.(libID, key);
        if (item) {
          const pane = Zotero.getActiveZoteroPane?.();
          await pane?.selectItem?.(item.id);
          return;
        }
      } catch {
        // fall through
      }
    }

    Zotero.launchURL?.(url);
  }

  /**
   * Collects quick notes (Zotero PDF/EPUB annotations + EasyRead notes) for the in-tab sidebar.
   * Prioritizes notes belonging to currently selected Zotero item(s).
   */
  private async listQuickNotesForSidebar(query: string): Promise<SummaryRecord[]> {
    const libID = Number(Zotero.Libraries?.userLibraryID ?? 1);
    const [zoteroRecords, easyReadRecords] = await Promise.all([
      this.annotationStore.listAllSummaryRecords({ libraryID: libID }).catch(() => []),
      Boolean(getRawPref("summary.includeEasyRead", true))
        ? this.easyReadStore
            .listSummaryRecords({
              libraryID: libID,
              includeDiscussions: Boolean(getRawPref("summary.easyReadIncludeDiscussions", true)),
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const all = [...zoteroRecords, ...easyReadRecords];
    const selectedItems = getSelectedZoteroItems();
    const selectedParentIDs = new Set<number>();
    for (const it of selectedItems) {
      if (!it) continue;
      selectedParentIDs.add(Number(it.id));
      if (it.parentID) selectedParentIDs.add(Number(it.parentID));
    }

    const q = String(query ?? "").trim().toLowerCase();
    const filtered = q
      ? all.filter((r) =>
          `${r.parentTitle} ${r.text} ${r.comment} ${r.authorDisplay} ${r.tags.join(" ")}`
            .toLowerCase()
            .includes(q),
        )
      : all;

    filtered.sort((a, b) => {
      const aSel = a.parentItemID && selectedParentIDs.has(a.parentItemID) ? 1 : 0;
      const bSel = b.parentItemID && selectedParentIDs.has(b.parentItemID) ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      return (b.dateModified || b.dateAdded || 0) - (a.dateModified || a.dateAdded || 0);
    });

    return filtered.slice(0, 80);
  }

  /**
   * Converts currently selected Zotero library items (regular items, notes, annotations) into
   * SummaryRecord[] so they can be sent straight to an Excalidraw board from the item context menu.
   */
  async buildRecordsFromLibraryItems(items: any[]): Promise<SummaryRecord[]> {
    const records: SummaryRecord[] = [];
    const libID = Number(Zotero.Libraries?.userLibraryID ?? 1);
    const now = Date.now();

    for (const item of items) {
      if (!item || item.deleted) continue;

      if (item.isNote?.()) {
        const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
        const plain = stripHtmlToPlainText(String(item.getNote?.() || ""));
        if (!plain) continue;
        const title =
          (parent ? safeGetField(parent, "title") : "") ||
          String(item.getNoteTitle?.() || "").trim() ||
          "Zotero 笔记";
        records.push({
          uid: `${item.libraryID || libID}:${item.key}`,
          itemID: Number(item.id),
          key: String(item.key),
          libraryID: Number(item.libraryID || libID),
          parentItemID: parent ? Number(parent.id) : undefined,
          parentTitle: title,
          authors: [],
          authorDisplay: "",
          year: "",
          collectionKeys: [],
          format: "NOTE",
          annotationType: "zotero-note",
          color: "#a28ae5",
          text: "",
          comment: plain.slice(0, 1200),
          tags: (item.getTags?.() || []).map((t: any) => String(t?.tag || t || "")).filter(Boolean),
          pageLabel: "",
          sortIndex: "",
          dateAdded: now,
          dateModified: now,
          readOnly: false,
        });
        continue;
      }

      if (item.isAnnotation?.()) {
        const att = item.parentID ? Zotero.Items.get(item.parentID) : null;
        const parent = att?.parentID ? Zotero.Items.get(att.parentID) : null;
        const title = safeGetField(parent || att, "title") || "未命名文献";
        records.push({
          uid: `${item.libraryID || libID}:${item.key}`,
          itemID: Number(item.id),
          key: String(item.key),
          libraryID: Number(item.libraryID || libID),
          attachmentID: att ? Number(att.id) : undefined,
          attachmentKey: att ? String(att.key) : undefined,
          parentItemID: parent ? Number(parent.id) : undefined,
          parentTitle: title,
          authors: [],
          authorDisplay: "",
          year: safeGetField(parent, "year"),
          collectionKeys: [],
          format: "PDF",
          annotationType: item.annotationType || "highlight",
          color: String(item.annotationColor || "#ffd400"),
          text: String(item.annotationText || ""),
          comment: recoverGarbledPdfComment(String(item.annotationComment || "")),
          tags: (item.getTags?.() || []).map((t: any) => String(t?.tag || t || "")).filter(Boolean),
          pageLabel: String(item.annotationPageLabel || ""),
          sortIndex: String(item.annotationSortIndex || ""),
          dateAdded: now,
          dateModified: now,
          readOnly: false,
        });
        continue;
      }

      if (typeof item.isRegularItem === "function" ? item.isRegularItem() : !item.isAttachment?.()) {
        const title = safeGetField(item, "title") || "未命名文献";
        const creators: any[] = item.getCreators?.() || [];
        const authors = creators
          .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || String(c.name || ""))
          .filter(Boolean);
        const authorDisplay = authors.length <= 2 ? authors.join(", ") : `${authors[0]} 等`;
        const year = safeGetField(item, "year") || safeGetField(item, "date").slice(0, 4);
        const abstractNote = safeGetField(item, "abstractNote");
        const pubTitle = safeGetField(item, "publicationTitle");

        // Include item summary card
        const summaryLines = [
          [authorDisplay, year, pubTitle].filter(Boolean).join(" · "),
          abstractNote ? abstractNote.slice(0, 420) + (abstractNote.length > 420 ? "…" : "") : "",
        ].filter(Boolean);

        records.push({
          uid: `${item.libraryID || libID}:${item.key}`,
          itemID: Number(item.id),
          key: String(item.key),
          libraryID: Number(item.libraryID || libID),
          parentItemID: Number(item.id),
          parentTitle: title,
          authors,
          authorDisplay,
          year,
          collectionKeys: [],
          format: "NOTE",
          annotationType: "zotero-note",
          color: "#2ea8e5",
          text: title,
          comment: summaryLines.join("\n\n"),
          tags: (item.getTags?.() || []).map((t: any) => String(t?.tag || t || "")).filter(Boolean),
          pageLabel: "",
          sortIndex: "",
          dateAdded: now,
          dateModified: now,
          readOnly: false,
        });
      }
    }

    return records;
  }

  /**
   * Opens a clean target-canvas picker modal (works inside both Notes Summary tab and
   * Zotero main window) so users can append selected notes to an existing `.excalidraw.md`
   * in Obsidian `projects/Mindmaps` or create a brand new one.
   */
  async openTargetExcalidrawModal(
    doc: Document,
    mountParent: HTMLElement | null,
    targets: SummaryRecord[],
    options: {
      suggestedTitle?: string;
      onToast?: (msg: string) => void;
    } = {},
  ): Promise<void> {
    if (!targets.length) return;
    const host = mountParent || doc.documentElement;
    if (!host) return;

    const notify = (msg: string) => {
      if (options.onToast) options.onToast(msg);
      else showZoteroNotification("Notes-Plus Excalidraw", msg);
    };

    const [canvases, folderPath] = await Promise.all([
      this.store.listCanvases(),
      this.store.resolveExcalidrawFolder(),
    ]);
    const lastPath = String(getRawPref("excalidraw.lastFilePath", "") || "").trim();
    canvases.sort((a, b) => {
      if (a.filePath === lastPath) return -1;
      if (b.filePath === lastPath) return 1;
      return b.dateModified - a.dateModified;
    });

    const backdrop = htmlEl(doc, "div", "np-modal-backdrop");
    const card = htmlEl(doc, "div", "np-modal-card");

    const h3 = htmlEl(doc, "h3");
    h3.textContent =
      targets.length === 1
        ? "加入 Excalidraw 白板（Obsidian 互通）"
        : `将 ${targets.length} 条选中笔记加入 Excalidraw 白板`;

    const folderHint = htmlEl(doc, "p");
    folderHint.textContent = `存储位置：${folderPath || "Obsidian/projects/Mindmaps"}（.excalidraw.md）`;

    const searchInput = htmlEl(doc, "input");
    searchInput.type = "text";
    searchInput.placeholder = "搜索已有 Excalidraw 白板…";

    const optRow = htmlEl(doc, "div", "np-ex-modal-opts");
    const modeLabel = htmlEl(doc, "label", "np-ex-modal-check");
    const modeText = htmlEl(doc, "span");
    modeText.textContent = "便利贴内容：";
    const modeSelect = htmlEl(doc, "select");
    modeSelect.style.cssText =
      "height: 24px; padding: 0 6px; border: 1px solid #cbd5e1; border-radius: 5px; font-size: 12px; background: #fff; color: #0f172a;";
    const optExcerpt = htmlEl(doc, "option");
    optExcerpt.value = "excerpt";
    optExcerpt.textContent = "仅摘录";
    const optBoth = htmlEl(doc, "option");
    optBoth.value = "excerpt+comment";
    optBoth.textContent = "摘录 + 注释";
    modeSelect.append(optExcerpt, optBoth);
    modeSelect.value = this.store.getCardContentMode();
    modeSelect.addEventListener("change", () => {
      this.store.setCardContentMode(modeSelect.value);
    });
    modeLabel.append(modeText, modeSelect);

    const openAfterLabel = htmlEl(doc, "label", "np-ex-modal-check");
    const openAfterCheck = htmlEl(doc, "input");
    openAfterCheck.type = "checkbox";
    openAfterCheck.checked = true;
    const openAfterText = htmlEl(doc, "span");
    openAfterText.textContent = "加入后立即在 Zotero 中打开白板";
    openAfterLabel.append(openAfterCheck, openAfterText);

    const hasMatchedParent = targets.some((t) => Boolean(t.parentItemID));
    const linkItemLabel = htmlEl(doc, "label", "np-ex-modal-check");
    const linkItemCheck = htmlEl(doc, "input");
    linkItemCheck.type = "checkbox";
    linkItemCheck.checked = false;
    const linkItemText = htmlEl(doc, "span");
    linkItemText.textContent = "关联为 Zotero 文献附件";
    linkItemLabel.append(linkItemCheck, linkItemText);

    optRow.append(modeLabel, openAfterLabel);
    if (hasMatchedParent) optRow.append(linkItemLabel);

    const listBox = htmlEl(doc, "div", "np-target-note-list");

    const renderChoices = () => {
      const q = searchInput.value.trim().toLowerCase();
      const filtered: ExcalidrawCanvasInfo[] = q
        ? canvases.filter((c) => `${c.displayName} ${c.fileName}`.toLowerCase().includes(q))
        : canvases;
      listBox.replaceChildren();

      if (!filtered.length) {
        const empty = htmlEl(doc, "div", "np-notes-empty");
        empty.style.padding = "18px";
        empty.textContent = canvases.length
          ? "没有匹配的已有画布，可在下方直接新建"
          : "projects/Mindmaps 目录暂无画布，可在下方一键新建";
        listBox.appendChild(empty);
        return;
      }

      for (const canvas of filtered) {
        const rowBtn = htmlEl(doc, "div", "np-target-note-row");
        rowBtn.setAttribute("role", "button");
        rowBtn.tabIndex = 0;

        const titleEl = htmlEl(doc, "div", "np-target-note-title");
        titleEl.textContent = canvas.displayName;
        if (canvas.filePath === lastPath) {
          const badge = htmlEl(doc, "span", "np-target-note-recent");
          badge.textContent = "最近使用";
          titleEl.appendChild(badge);
        }
        rowBtn.appendChild(titleEl);

        const metaEl = htmlEl(doc, "div", "np-target-note-meta");
        const dateStr = formatRecordDate(canvas.dateModified);
        metaEl.textContent = [
          canvas.fileName,
          dateStr ? `更新于 ${dateStr}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        rowBtn.appendChild(metaEl);

        let busy = false;
        const pick = async () => {
          if (busy) return;
          busy = true;
          rowBtn.style.opacity = "0.55";
          try {
            const res = await this.addRecordsToCanvas(canvas.filePath, targets, {
              openTab: openAfterCheck.checked,
              linkToParentItems: linkItemCheck.checked,
              contentMode: normalizeExcalidrawCardContentMode(modeSelect.value),
            });
            backdrop.remove();
            notify(`已将 ${res.count} 条笔记加入「${canvas.displayName}」`);
          } catch (err) {
            busy = false;
            rowBtn.style.opacity = "";
            notify(`写入 Excalidraw 失败：${err instanceof Error ? err.message : String(err)}`);
          }
        };
        rowBtn.addEventListener("click", () => void pick());
        rowBtn.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void pick();
          }
        });
        listBox.appendChild(rowBtn);
      }
    };

    searchInput.addEventListener("input", renderChoices);
    renderChoices();

    // Create new canvas row
    const newRow = htmlEl(doc, "div", "np-target-note-create");
    const newTitleInput = htmlEl(doc, "input");
    newTitleInput.type = "text";
    const defaultTitle =
      options.suggestedTitle ||
      (targets.length === 1 && targets[0].parentTitle
        ? `${targets[0].parentTitle.slice(0, 42)}-导图`
        : `笔记白板-${new Date().toISOString().slice(0, 10)}`);
    newTitleInput.value = defaultTitle;
    newTitleInput.placeholder = "新建白板名称（自动保存为 .excalidraw.md）…";

    const createBtn = htmlEl(doc, "button", "np-btn-primary");
    createBtn.type = "button";
    createBtn.textContent = "新建并加入";
    const doCreate = async () => {
      createBtn.disabled = true;
      try {
        const res = await this.createCanvasWithRecords(newTitleInput.value, targets, {
          openTab: openAfterCheck.checked,
          linkToParentItems: linkItemCheck.checked,
          contentMode: normalizeExcalidrawCardContentMode(modeSelect.value),
        });
        backdrop.remove();
        notify(`已新建白板「${res.displayName}」并加入 ${res.count} 条笔记`);
      } catch (err) {
        createBtn.disabled = false;
        notify(`新建白板失败：${err instanceof Error ? err.message : String(err)}`);
      }
    };
    createBtn.addEventListener("click", () => void doCreate());
    newTitleInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void doCreate();
      }
    });
    newRow.append(newTitleInput, createBtn);

    const actions = htmlEl(doc, "div", "np-modal-actions");
    const cancel = htmlEl(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);

    card.append(h3, folderHint, optRow, searchInput, listBox, newRow, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    host.appendChild(backdrop as unknown as Node);
  }

  /**
   * Handles the Zotero Library right-click "打开 / 查看 Excalidraw" action:
   * - If an `.excalidraw` / `.excalidraw.md` attachment is selected, opens it immediately.
   * - If a regular item has a linked `.excalidraw(.md)` attachment, opens it immediately.
   * - Otherwise opens the Excalidraw board picker/creator for the selected items.
   */
  async openForSelectedLibraryItems(win?: Window): Promise<void> {
    try {
      const items = getSelectedZoteroItems(win);
      for (const item of items) {
        if (await this.openAttachmentIfExcalidraw(item)) return;
        if (typeof item?.getAttachments === "function") {
          const attIDs: number[] = item.getAttachments() || [];
          for (const id of attIDs) {
            const att = Zotero.Items.get(id);
            if (att && !att.deleted && (await this.openAttachmentIfExcalidraw(att))) {
              return;
            }
          }
        }
      }
      await this.openCanvas();
    } catch (err) {
      Zotero?.logError?.(err);
      showZoteroNotification(
        "Notes-Plus Excalidraw",
        `打开白板失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Handles the Zotero Library right-click "将选中条目/笔记加入 Excalidraw" action.
   */
  async sendSelectedLibraryItemsToExcalidraw(win?: Window): Promise<void> {
    try {
      const targetWin = win || Zotero.getMainWindow?.();
      const items = getSelectedZoteroItems(targetWin);
      if (!items.length) {
        showZoteroNotification("Notes-Plus Excalidraw", "请先选中至少一条文献条目或笔记");
        return;
      }
      const records = await this.buildRecordsFromLibraryItems(items);
      if (!records.length) {
        showZoteroNotification("Notes-Plus Excalidraw", "选中的条目没有可加入 Excalidraw 的内容");
        return;
      }
      const doc = targetWin?.document;
      if (!doc) return;
      await this.openTargetExcalidrawModal(doc, doc.documentElement, records);
    } catch (err) {
      Zotero?.logError?.(err);
      showZoteroNotification(
        "Notes-Plus Excalidraw",
        `加入 Excalidraw 失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  closeAll(): void {
    for (const session of Array.from(this.sessions.values())) {
      try {
        if (session.handlers?.saveBeforeClose) {
          void session.handlers.saveBeforeClose();
        }
        if (!session.win?.closed) {
          session.win?.Zotero_Tabs?.close?.(session.tabID);
        }
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
  }
}

export function insertExcalidrawToolbarButton(win: Window, onClick: () => void): void {
  const doc = win.document as Document & { createXULElement?: (tag: string) => any };
  doc.getElementById(EXCALIDRAW_TOOLBAR_BUTTON_ID)?.remove();

  const btn = doc.createXULElement
    ? doc.createXULElement("toolbarbutton")
    : doc.createElement("toolbarbutton");
  btn.id = EXCALIDRAW_TOOLBAR_BUTTON_ID;
  btn.className = "zotero-tb-button np-excalidraw-toolbar-button";
  btn.setAttribute("tabindex", "-1");
  btn.setAttribute("tooltiptext", "打开 Excalidraw 白板 (Shift+E · 与 Obsidian projects/Mindmaps 互通)");
  btn.setAttribute("aria-label", "打开 Excalidraw 白板 (Shift+E)");
  btn.setAttribute("image", `${rootURI}content/icons/notesplus-excalidraw.svg`);
  btn.addEventListener("dblclick", (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  btn.addEventListener("command", onClick);
  if (!doc.createXULElement) {
    btn.addEventListener("click", onClick);
  }

  placeNotesPlusToolbarButton(doc, btn);
}

export function removeExcalidrawToolbarButton(win: Window): void {
  win.document.getElementById(EXCALIDRAW_TOOLBAR_BUTTON_ID)?.remove();
}
