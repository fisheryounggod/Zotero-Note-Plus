/**
 * Lightweight, high-performance SideMark Markdown Pane & Zotero `.md` Tab Viewer/Editor.
 *
 * - Manual creation + Auto-link:
 *   - If a `.md` file already exists at the default template path (or is already linked),
 *     automatically links and displays it.
 *   - If no `.md` file exists yet, shows a lightweight empty state with explicit
 *     "新建笔记" button (zero template rendering lag while browsing).
 * - Separate Preview / Edit / Split buttons:
 *   - Single-pass Markdown rendering into one preview container (fast, no per-block DOMParser overhead).
 *   - Clean `<textarea>` editor with explicit Save button, Cmd/Ctrl+S, and auto-save on switch.
 * - Intercepts opening linked `.md` attachments inside Zotero (`Zotero.FileHandlers.open`)
 *   so clicking/opening them launches a native SideMark tab right inside Zotero.
 */

import { ADDON_CONFIG } from "../core/constants";
import { MdLivePreview } from "./md-live-preview";
import { renderMarkdownInto } from "../core/markdown";
import { toggleNthTaskCheckbox } from "../core/md-blocks";
import { normalizeFsPathForCompare } from "../core/md-template";
import { repairNotesPlusTabData } from "../core/zotero-tab-data";
import { getMdNotesPreferences, getRawPref, onPrefChange, setRawPref } from "../core/prefs";
import type { SummaryRecord } from "../core/summary-filter";
import { copyTextToClipboard } from "./annotation-store";
import { DefaultMdNoteTarget, MdNoteAttachment, MdNotesStore } from "./md-notes-store";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const ITEM_PANE_ID = `${ADDON_CONFIG.addonRef}-md-item-pane`;
const MD_TAB_TYPE = `${ADDON_CONFIG.addonRef}-md-tab`;
const READER_PANE_CLASS = "np-reader-md-pane";
const READER_RESIZER_CLASS = "np-reader-md-resizer";
const READER_OVERLAY_CLASS = "np-reader-md-drag-overlay";

type PaneViewMode = "preview" | "edit" | "split" | "live";

function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  return node;
}

function createObsidianIcon(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGElement;
  svg.setAttribute("class", "np-md-obsidian-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [
    "M12 2L4.5 7.5 7 19.5 12 22l5-2.5 2.5-12L12 2Z",
    "M12 2v20",
    "M4.5 7.5L12 12l7.5-4.5",
  ]) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function buildObsidianOpenUrl(filePath: string): string {
  return `obsidian://open?path=${encodeURIComponent(filePath)}`;
}

function isMarkdownAttachmentItem(item: any, resolvedPath?: string): boolean {
  if (!item?.isAttachment?.()) return false;
  const path = String(resolvedPath || "");
  const title = String(item.getField?.("title") || "");
  const mime = String(item.attachmentContentType || "").toLowerCase();
  return (
    /\.(?:md|markdown)$/i.test(path) ||
    /\.(?:md|markdown)$/i.test(title) ||
    mime === "text/markdown" ||
    mime === "text/x-markdown"
  );
}

interface PaneHostOptions {
  mode: "item-pane" | "reader-pane" | "standalone-tab" | "shared-dock";
  onClose?: () => void;
  openMarkdownTab?: (path: string, item: any | null) => Promise<boolean>;
  onAnyNoteSaved?: (mdPath: string, sourceView?: MdNotePaneView) => void;
}

/**
 * Fast, separate Edit / Preview / Split Markdown pane with manual create & auto-link.
 */
class MdNotePaneView {
  readonly root: HTMLElement;
  private readonly doc: Document;
  private readonly store: MdNotesStore;
  private readonly hostOptions: PaneHostOptions;

  private currentItem: any | null = null;
  private notes: MdNoteAttachment[] = [];
  private activeNote: MdNoteAttachment | null = null;
  private defaultTarget: DefaultMdNoteTarget | null = null;
  private standalonePath: string | null = null;
  private viewingExternalPath: string | null = null;

  private viewMode: PaneViewMode = "preview";
  private content = "";
  private loadedMtime = 0;
  private dirty = false;
  private saving = false;

  private loadToken = 0;
  private loadingItemId: number | null = null;
  private lastPreviewSignature = "";
  private mtimeChecking = false;
  private splitPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  private mtimeCheckTimer: ReturnType<typeof setInterval> | null = null;
  private statusClearTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  // DOM refs
  private filenameEl!: HTMLElement;
  private noteSelectEl!: HTMLSelectElement;
  private createBtn!: HTMLButtonElement;
  private openTabBtn!: HTMLButtonElement;
  private obsidianBtn!: HTMLButtonElement;
  private editBtn!: HTMLButtonElement;
  private previewBtn!: HTMLButtonElement;
  private splitBtn!: HTMLButtonElement;
  private liveBtn!: HTMLButtonElement;
  private modeSelect!: HTMLSelectElement;
  private livePreview!: MdLivePreview;
  private saveBtn!: HTMLButtonElement;
  private backBarEl!: HTMLElement;
  private statusBarEl!: HTMLElement;
  private statusTextEl!: HTMLElement;
  private conflictBarEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private editorEl!: HTMLTextAreaElement;
  private previewEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private emptyTitleEl!: HTMLElement;
  private emptyPathEl!: HTMLElement;
  private emptyCreateBtn!: HTMLButtonElement;

  constructor(doc: Document, store: MdNotesStore, options: PaneHostOptions) {
    this.doc = doc;
    this.store = store;
    this.hostOptions = options;
    const savedMode = String(getRawPref("md.viewMode", ""));
    this.viewMode = ["live", "preview", "edit", "split"].includes(savedMode) ? savedMode as PaneViewMode : getMdNotesPreferences().splitPreview ? "split" : "preview";
    this.root = h(doc, "div", `np-md-pane np-md-pane-${options.mode}`);
    this.buildDOM();
    this.applyFontSize();
    this.applyModeVisibility();
    this.startExternalMtimeWatch();
  }

  getActivePath(): string | null {
    return (
      this.viewingExternalPath ||
      this.standalonePath ||
      this.activeNote?.path ||
      null
    );
  }

  applyFontSize(): void {
    const prefs = getMdNotesPreferences();
    this.root.style.setProperty("--np-md-font-size", `${prefs.fontSize}px`);
  }

  dispose(): void {
    if (this.dirty) {
      void this.saveCurrent(true);
    }
    this.disposed = true;
    this.loadToken += 1;
    if (this.splitPreviewTimer) clearTimeout(this.splitPreviewTimer);
    if (this.mtimeCheckTimer) clearInterval(this.mtimeCheckTimer);
    if (this.statusClearTimer) clearTimeout(this.statusClearTimer);
    this.root.remove();
  }

  async refreshCurrentItem(): Promise<void> {
    if (this.disposed || this.dirty) return;
    if (this.standalonePath) {
      await this.openStandaloneFile(this.standalonePath, this.currentItem, { force: true });
      return;
    }
    if (!this.currentItem) return;
    await this.setItem(this.currentItem, { force: true });
  }

  /**
   * Loads a specific local `.md` file directly (used when opening a linked `.md`
   * attachment inside Zotero via SideMark tab or selecting a `.md` attachment).
   */
  async openStandaloneFile(
    filePath: string,
    itemOrId?: any | null,
    options: { force?: boolean } = {},
  ): Promise<void> {
    if (this.disposed) return;

    if (
      !options.force &&
      this.standalonePath &&
      normalizeFsPathForCompare(this.standalonePath) === normalizeFsPathForCompare(filePath) &&
      !this.viewingExternalPath
    ) {
      if (this.dirty) return;
      const diskMtime = await this.store.getFileMtime(filePath);
      if (diskMtime && this.loadedMtime && diskMtime === this.loadedMtime) {
        return;
      }
    }

    const token = ++this.loadToken;
    if (this.dirty && this.getActivePath() !== filePath) {
      await this.saveCurrent(true);
      if (token !== this.loadToken || this.disposed) return;
    }

    this.standalonePath = filePath;
    this.currentItem = itemOrId ? this.store.resolveRegularItem(itemOrId) : null;
    this.notes = [];
    this.activeNote = null;
    this.defaultTarget = null;
    this.viewingExternalPath = null;
    this.backBarEl.hidden = true;
    this.conflictBarEl.hidden = true;

    try {
      if (await this.store.fileExists(filePath)) {
        this.content = await this.store.readMarkdownFile(filePath);
        this.loadedMtime = await this.store.getFileMtime(filePath);
      } else {
        this.content = "";
        this.loadedMtime = 0;
      }
      if (token !== this.loadToken || this.disposed) return;
      this.dirty = false;
      this.editorEl.value = this.content;
      this.renderHeaderState();
      this.applyModeVisibility();
    } catch (error) {
      this.showTransientStatus(`读取文件失败：${String((error as Error)?.message || error)}`, true);
    }
  }

  async setItem(itemOrId: any | null, options: { force?: boolean } = {}): Promise<void> {
    if (this.disposed) return;
    const regular = itemOrId ? this.store.resolveRegularItem(itemOrId) : null;
    const prevId = this.currentItem?.id;
    const nextId = regular?.id;

    // Skip redundant Zotero `onRender` calls for the exact same item
    if (
      !options.force &&
      regular &&
      nextId !== undefined &&
      nextId === prevId &&
      !this.standalonePath &&
      !this.viewingExternalPath
    ) {
      if (this.loadingItemId === nextId) return;
      if (this.dirty || this.viewMode === "edit") return;
      if (this.activeNote) {
        const diskMtime = await this.store.getFileMtime(this.activeNote.path);
        if (diskMtime === this.loadedMtime) return;
      } else if (this.defaultTarget) {
        const nowExists = await this.store.fileExists(this.defaultTarget.path);
        if (!nowExists) return;
      }
    }

    const token = ++this.loadToken;
    this.loadingItemId = nextId ?? null;

    try {
      if (prevId !== nextId && this.dirty) {
        await this.saveCurrent(true);
        if (token !== this.loadToken || this.disposed) return;
      }

      this.standalonePath = null;
      this.currentItem = regular;
      this.viewingExternalPath = null;
      this.backBarEl.hidden = true;
      this.conflictBarEl.hidden = true;

      if (!regular) {
        this.notes = [];
        this.activeNote = null;
        this.defaultTarget = null;
        this.content = "";
        this.loadedMtime = 0;
        this.dirty = false;
        this.editorEl.value = "";
        this.lastPreviewSignature = "";
        this.renderHeaderState();
        this.applyModeVisibility();
        return;
      }

      const resolved = await this.store.resolveItemMarkdownNotes(regular);
      if (token !== this.loadToken || this.disposed) return;

      this.notes = resolved.notes;
      this.defaultTarget = resolved.defaultTarget;

      if (resolved.notes.length > 0) {
        const prevPathNorm = this.activeNote ? normalizeFsPathForCompare(this.activeNote.path) : "";
        const keepCurrent =
          prevId === nextId && prevPathNorm
            ? resolved.notes.find((n) => normalizeFsPathForCompare(n.path) === prevPathNorm)
            : null;
        const target = keepCurrent || resolved.notes[0];
        await this.loadDiskNote(target);
      } else {
        this.activeNote = null;
        this.content = "";
        this.loadedMtime = 0;
        this.dirty = false;
        this.editorEl.value = "";
        this.lastPreviewSignature = "";
        this.renderHeaderState();
        this.applyModeVisibility();
      }
    } finally {
      if (token === this.loadToken) {
        this.loadingItemId = null;
      }
    }
  }

  async reloadIfDisplayingPath(mdPath: string): Promise<void> {
    if (this.disposed) return;
    const activePath = this.getActivePath();
    if (!activePath || normalizeFsPathForCompare(activePath) !== normalizeFsPathForCompare(mdPath)) {
      if (
        !activePath &&
        this.defaultTarget &&
        this.currentItem &&
        normalizeFsPathForCompare(this.defaultTarget.path) === normalizeFsPathForCompare(mdPath)
      ) {
        await this.setItem(this.currentItem, { force: true });
      }
      return;
    }
    if (this.dirty) {
      const mtime = await this.store.getFileMtime(mdPath);
      if (mtime && this.loadedMtime && mtime > this.loadedMtime) {
        this.conflictBarEl.hidden = false;
      }
      return;
    }
    if (this.standalonePath && normalizeFsPathForCompare(this.standalonePath) === normalizeFsPathForCompare(mdPath)) {
      await this.openStandaloneFile(this.standalonePath, this.currentItem, { force: true });
    } else if (this.activeNote && normalizeFsPathForCompare(this.activeNote.path) === normalizeFsPathForCompare(mdPath)) {
      await this.loadDiskNote(this.activeNote);
    } else if (this.viewingExternalPath && normalizeFsPathForCompare(this.viewingExternalPath) === normalizeFsPathForCompare(mdPath)) {
      await this.openExternalFile(this.viewingExternalPath);
    }
  }

  async appendMarkdownToActiveOrCreate(markdown: string): Promise<void> {
    if (!this.currentItem && !this.standalonePath) return;
    if (this.dirty) {
      await this.saveCurrent(true);
    }

    let filePath = this.getActivePath() || "";
    if (!filePath && this.currentItem) {
      const created = await this.handleCreateNote(false);
      filePath = created?.path || "";
    }
    if (!filePath) return;

    const existing = (await this.store.fileExists(filePath))
      ? await this.store.readMarkdownFile(filePath)
      : this.content;
    const sep = existing.trim() ? "\n\n\n" : "";
    const next = `${existing.replace(/\s+$/, "")}${sep}${markdown.trim()}\n\n`;
    this.loadedMtime = await this.store.writeMarkdownFile(filePath, next);
    this.content = next;
    this.dirty = false;
    this.editorEl.value = next;
    this.renderHeaderState();
    this.applyModeVisibility();
    this.hostOptions.onAnyNoteSaved?.(filePath, this);
    this.showTransientStatus("已写入当前 Markdown 笔记");
  }

  async appendRecordsToActiveOrCreate(records: SummaryRecord[]): Promise<void> {
    if (!records.length || (!this.currentItem && !this.standalonePath)) return;
    if (this.dirty) {
      await this.saveCurrent(true);
    }

    let filePath = this.getActivePath() || "";
    if (!filePath && this.currentItem) {
      const created = await this.handleCreateNote(false);
      filePath = created?.path || "";
    }
    if (!filePath) return;

    const mdDir = PathUtils.parent(filePath) || (await this.store.getNotesRootDir({ create: true }));
    const formatted = await this.store.formatRecordsForSideMarkAppend(mdDir, records);
    if (!formatted.trim()) return;
    await this.appendMarkdownToActiveOrCreate(formatted);
  }

  private buildDOM(): void {
    const doc = this.doc;

    // 1. Header toolbar with separate Preview / Edit / Split / Save + Create / Obsidian buttons
    const header = h(doc, "div", "np-md-header");

    const titleWrap = h(doc, "div", "np-md-title-wrap");
    this.filenameEl = h(doc, "span", "np-md-filename");
    this.filenameEl.textContent = "（未选择文献）";

    this.noteSelectEl = h(doc, "select", "np-md-select");
    this.noteSelectEl.hidden = true;
    this.noteSelectEl.title = "切换已关联的 Markdown 笔记";
    this.noteSelectEl.addEventListener("change", () => {
      const selectedPath = this.noteSelectEl.value;
      const found = this.notes.find((n) => n.path === selectedPath);
      if (found) {
        void (async () => {
          if (this.dirty) await this.saveCurrent(true);
          await this.loadDiskNote(found);
        })();
      }
    });

    titleWrap.append(this.filenameEl, this.noteSelectEl);

    const actions = h(doc, "div", "np-md-toolbar-actions");

    this.createBtn = h(doc, "button", "np-md-btn");
    this.createBtn.type = "button";
    this.createBtn.textContent = "+";
    this.createBtn.title = "按模板新建 Markdown 笔记并自动关联";
    this.createBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.handleCreateNote(true);
    });

    this.obsidianBtn = h(doc, "button", "np-md-btn np-md-obsidian-btn");
    this.obsidianBtn.type = "button";
    this.obsidianBtn.title = "在 Obsidian 中打开";
    this.obsidianBtn.appendChild(createObsidianIcon(doc));
    this.obsidianBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.handleOpenInObsidian();
    });

    this.openTabBtn = h(doc, "button", "np-md-btn");
    this.openTabBtn.type = "button";
    this.openTabBtn.textContent = "在标签页中打开";
    this.openTabBtn.title = "在 Zotero 独立标签页中编辑当前 Markdown 笔记";
    this.openTabBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.handleOpenInTab();
    });

    this.previewBtn = h(doc, "button", "np-md-btn");
    this.previewBtn.type = "button";
    this.previewBtn.textContent = "预览";
    this.previewBtn.title = "切换到渲染预览模式";
    this.previewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.setViewMode("preview");
    });

    this.editBtn = h(doc, "button", "np-md-btn");
    this.editBtn.type = "button";
    this.editBtn.textContent = "编辑";
    this.editBtn.title = "切换到 Markdown 源码编辑模式";
    this.editBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.setViewMode("edit");
    });

    this.splitBtn = h(doc, "button", "np-md-btn");
    this.splitBtn.type = "button";
    this.splitBtn.textContent = "分屏";
    this.splitBtn.title = "左右分屏（左侧编辑 + 右侧预览）";
    this.splitBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.setViewMode(this.viewMode === "split" ? "preview" : "split");
    });

    this.liveBtn = h(doc, "button", "np-md-btn");
    this.liveBtn.type = "button";
    this.liveBtn.textContent = "实时预览";
    this.liveBtn.title = "点击段落编辑源码，Escape 恢复渲染（Cmd/Ctrl+S 保存）";
    this.liveBtn.addEventListener("click", () => void this.setViewMode("live"));

    this.saveBtn = h(doc, "button", "np-md-btn np-md-save-btn");
    this.saveBtn.type = "button";
    this.saveBtn.textContent = "保存";
    this.saveBtn.title = "保存修改 (Cmd/Ctrl+S)";
    this.saveBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void this.saveCurrent(false);
    });

    this.modeSelect = h(doc, "select", "np-md-mode-select");
    this.modeSelect.title = "Markdown 显示模式";
    this.modeSelect.setAttribute("aria-label", "Markdown 显示模式");
    for (const [value, label] of [["live", "实时预览"], ["edit", "源码编辑"], ["preview", "阅读预览"], ["split", "左右分屏"]]) {
      const option = h(doc, "option"); option.value = value; option.textContent = label; this.modeSelect.append(option);
    }
    this.modeSelect.value = this.viewMode;
    this.modeSelect.onchange = () => void this.setViewMode(this.modeSelect.value as PaneViewMode);
    actions.append(
      this.createBtn,
      this.openTabBtn,
      this.obsidianBtn,
      this.modeSelect,
      this.saveBtn,
    );

    if (this.hostOptions.mode === "reader-pane" && this.hostOptions.onClose) {
      const closeBtn = h(doc, "button", "np-md-btn np-md-close-btn");
      closeBtn.type = "button";
      closeBtn.textContent = "✕";
      closeBtn.title = "收起右侧 Markdown 面板";
      closeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.hostOptions.onClose?.();
      });
      actions.appendChild(closeBtn);
    }

    header.append(titleWrap, actions);

    // 2. Wikilink back banner
    this.backBarEl = h(doc, "div", "np-md-back-bar");
    this.backBarEl.hidden = true;

    // 3. Transient status banner
    this.statusBarEl = h(doc, "div", "np-md-status-bar");
    this.statusBarEl.hidden = true;
    this.statusTextEl = h(doc, "span", "np-md-status-text");
    this.statusBarEl.appendChild(this.statusTextEl);

    // 4. External modification banner
    this.conflictBarEl = h(doc, "div", "np-md-conflict-bar");
    this.conflictBarEl.hidden = true;
    const conflictText = h(doc, "span");
    conflictText.textContent = "文件已在外部修改（如 Obsidian），是否重新加载？";
    const reloadBtn = h(doc, "button", "np-md-btn");
    reloadBtn.type = "button";
    reloadBtn.textContent = "重新加载";
    reloadBtn.addEventListener("click", () => {
      this.conflictBarEl.hidden = true;
      this.dirty = false;
      if (this.standalonePath) {
        void this.openStandaloneFile(this.standalonePath, this.currentItem, { force: true });
      } else if (this.activeNote) {
        void this.loadDiskNote(this.activeNote);
      } else if (this.viewingExternalPath) {
        void this.openExternalFile(this.viewingExternalPath);
      }
    });
    const keepBtn = h(doc, "button", "np-md-btn");
    keepBtn.type = "button";
    keepBtn.textContent = "保留当前";
    keepBtn.addEventListener("click", () => {
      this.conflictBarEl.hidden = true;
    });
    this.conflictBarEl.append(conflictText, reloadBtn, keepBtn);

    // 5. Main body: Empty state + Editor textarea + Single-pass Preview container
    this.bodyEl = h(doc, "div", "np-md-body");

    this.emptyEl = h(doc, "div", "np-md-empty");
    this.emptyTitleEl = h(doc, "div", "np-md-empty-title");
    this.emptyTitleEl.textContent = "当前文献暂无关联的 Markdown 笔记";
    this.emptyPathEl = h(doc, "div", "np-md-empty-path");
    const emptyActions = h(doc, "div", "np-md-empty-actions");

    this.emptyCreateBtn = h(doc, "button", "np-md-btn np-md-btn-primary");
    this.emptyCreateBtn.type = "button";
    this.emptyCreateBtn.textContent = "+ 新建 Markdown 笔记";
    this.emptyCreateBtn.addEventListener("click", () => {
      void this.handleCreateNote(true);
    });

    emptyActions.append(this.emptyCreateBtn);
    this.emptyEl.append(this.emptyTitleEl, this.emptyPathEl, emptyActions);

    this.editorEl = h(doc, "textarea", "np-md-editor");
    this.editorEl.spellcheck = false;
    this.editorEl.placeholder = "在此编写 Markdown 笔记（支持公式、表格、Callout、#标签、[[双链]]，Cmd/Ctrl+S 保存）…";
    this.editorEl.addEventListener("input", () => {
      this.content = this.editorEl.value;
      if (!this.dirty) {
        this.dirty = true;
        this.renderHeaderState();
      }
      if (this.viewMode === "split") {
        if (this.splitPreviewTimer) clearTimeout(this.splitPreviewTimer);
        this.splitPreviewTimer = setTimeout(() => {
          this.splitPreviewTimer = null;
          this.renderPreviewIfNeeded();
        }, 250);
      }
    });
    this.editorEl.addEventListener("keydown", (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        ev.stopPropagation();
        void this.saveCurrent(false);
        return;
      }
      if (ev.key === "Tab") {
        ev.preventDefault();
        const start = this.editorEl.selectionStart ?? 0;
        const end = this.editorEl.selectionEnd ?? start;
        this.editorEl.value = `${this.editorEl.value.slice(0, start)}  ${this.editorEl.value.slice(end)}`;
        this.editorEl.setSelectionRange(start + 2, start + 2);
        this.editorEl.dispatchEvent(new Event("input"));
      }
    });
    this.editorEl.addEventListener("blur", () => {
      if (this.dirty) {
        void this.saveCurrent(true);
      }
    });

    this.previewEl = h(doc, "div", "np-md-preview np-md");

    this.livePreview = new MdLivePreview(doc, (target, raw) => {
      const path = this.getActivePath();
      renderMarkdownInto(target, raw, true, {
        baseDir: path ? PathUtils.parent(path) : undefined,
        onCopyCode: copyTextToClipboard,
        onImageClick: (src, alt) => this.openLightbox(src, alt),
        onWikilinkClick: (target) => void this.handleWikilinkClick(target),
      });
    }, (source) => {
      this.content = source;
      this.editorEl.value = source;
      this.dirty = true;
      this.renderHeaderState();
    }, () => void this.saveCurrent(false));
    this.bodyEl.append(this.emptyEl, this.editorEl, this.previewEl, this.livePreview.root);
    this.root.append(header, this.backBarEl, this.statusBarEl, this.conflictBarEl, this.bodyEl);
  }

  private async setViewMode(mode: PaneViewMode): Promise<void> {
    if (this.viewMode === mode) return;
    if (this.viewMode !== "preview" && mode === "preview" && this.dirty) {
      await this.saveCurrent(true);
    }
    this.viewMode = mode;
    this.modeSelect.value = mode;
    setRawPref("md.viewMode", mode);
    if (mode === "split") {
      setRawPref("md.splitPreview", true);
    } else if (getMdNotesPreferences().splitPreview) {
      setRawPref("md.splitPreview", false);
    }
    this.applyModeVisibility();
    if (mode === "edit" && this.hasLoadedFile()) {
      this.editorEl.focus();
    }
  }

  private hasLoadedFile(): boolean {
    return Boolean(this.activeNote || this.standalonePath || this.viewingExternalPath);
  }

  private renderHeaderState(): void {
    const activePath = this.getActivePath();
    const hasFile = Boolean(activePath);
    const hasItem = Boolean(this.currentItem);

    this.createBtn.disabled = !hasItem;
    this.openTabBtn.hidden = this.hostOptions.mode === "standalone-tab";
    this.openTabBtn.disabled = !hasFile || !this.hostOptions.openMarkdownTab;
    this.obsidianBtn.disabled = !hasFile;
    this.previewBtn.disabled = !hasFile;
    this.editBtn.disabled = !hasFile;
    this.splitBtn.disabled = !hasFile;
    this.liveBtn.disabled = !hasFile;
    this.modeSelect.disabled = !hasFile;
    this.modeSelect.value = this.viewMode;
    this.saveBtn.disabled = !hasFile || this.saving;
    this.saveBtn.classList.toggle("is-dirty", this.dirty);
    this.saveBtn.textContent = this.saving ? "保存中" : this.dirty ? "保存*" : "保存";

    // Multi-note selector vs single filename label
    const showSelect =
      !this.standalonePath && !this.viewingExternalPath && this.notes.length > 1;
    this.noteSelectEl.hidden = !showSelect;
    this.filenameEl.hidden = showSelect;

    if (showSelect) {
      this.noteSelectEl.replaceChildren();
      for (const n of this.notes) {
        const opt = h(this.doc, "option");
        opt.value = n.path;
        opt.textContent = n.filename;
        if (this.activeNote && normalizeFsPathForCompare(this.activeNote.path) === normalizeFsPathForCompare(n.path)) {
          opt.selected = true;
        }
        this.noteSelectEl.appendChild(opt);
      }
    } else if (activePath) {
      const displayName = PathUtils.filename(activePath) || activePath;
      this.filenameEl.textContent = displayName;
      this.filenameEl.title = activePath;
    } else if (hasItem) {
      this.filenameEl.textContent = this.defaultTarget?.filename || "Markdown 笔记";
      this.filenameEl.title = this.defaultTarget?.path || "";
    } else {
      this.filenameEl.textContent = "（未选择文献）";
      this.filenameEl.title = "";
    }

    if (!hasFile) {
      this.emptyTitleEl.textContent = hasItem
        ? "当前文献暂无关联的 Markdown 笔记"
        : "请选择一篇文献";
      this.emptyPathEl.textContent =
        hasItem && this.defaultTarget
          ? `默认路径：${this.defaultTarget.relativePath}`
          : "";
      this.emptyCreateBtn.hidden = !hasItem;
    }
  }

  private applyModeVisibility(): void {
    const hasFile = this.hasLoadedFile();

    this.previewBtn.classList.toggle("is-active", hasFile && this.viewMode === "preview");
    this.editBtn.classList.toggle("is-active", hasFile && this.viewMode === "edit");
    this.splitBtn.classList.toggle("is-active", hasFile && this.viewMode === "split");

    this.liveBtn.classList.toggle("is-active", hasFile && this.viewMode === "live");
    this.liveBtn.setAttribute("aria-pressed", String(hasFile && this.viewMode === "live"));
    this.livePreview.root.hidden = !hasFile || this.viewMode !== "live";
    if (hasFile && this.viewMode === "live") this.livePreview.setSource(this.content, this.getActivePath() || "");
    this.emptyEl.hidden = hasFile;
    this.bodyEl.classList.toggle("is-split", hasFile && this.viewMode === "split");

    if (!hasFile) {
      this.editorEl.hidden = true;
      this.previewEl.hidden = true;
      return;
    }

    const showEditor = this.viewMode === "edit" || this.viewMode === "split";
    const showPreview = this.viewMode === "preview" || this.viewMode === "split";

    this.editorEl.hidden = !showEditor;
    this.previewEl.hidden = !showPreview;

    if (showPreview) {
      this.renderPreviewIfNeeded();
    }
  }

  private renderPreviewIfNeeded(): void {
    const activePath = this.getActivePath() || "";
    const signature = `${activePath}|${this.content}`;
    if (signature === this.lastPreviewSignature && this.previewEl.childNodes.length > 0) {
      return;
    }
    this.lastPreviewSignature = signature;

    const scrollTop = this.previewEl.scrollTop;
    const baseDir = activePath ? PathUtils.parent(activePath) : undefined;

    renderMarkdownInto(this.previewEl, this.content, true, {
      baseDir,
      interactiveTasks: true,
      onCopyCode: (code) => {
        copyTextToClipboard(code);
        this.showTransientStatus("代码已复制");
      },
      onImageClick: (src, alt) => this.openLightbox(src, alt),
      onWikilinkClick: (target) => void this.handleWikilinkClick(target),
      onTaskToggle: (taskIdx) => {
        const toggled = toggleNthTaskCheckbox(this.content, taskIdx);
        if (toggled !== this.content) {
          this.content = toggled;
          this.editorEl.value = toggled;
          this.dirty = true;
          this.renderHeaderState();
          this.renderPreviewIfNeeded();
          void this.saveCurrent(true);
        }
      },
    });

    this.previewEl.scrollTop = scrollTop;
  }

  private async loadDiskNote(note: MdNoteAttachment): Promise<void> {
    this.activeNote = note;
    this.viewingExternalPath = null;
    this.backBarEl.hidden = true;
    this.conflictBarEl.hidden = true;

    if (!(await this.store.fileExists(note.path))) {
      this.content = "";
      this.loadedMtime = 0;
      this.dirty = false;
      this.editorEl.value = "";
      this.lastPreviewSignature = "";
      this.renderHeaderState();
      this.applyModeVisibility();
      return;
    }

    try {
      const nextContent = await this.store.readMarkdownFile(note.path);
      const nextMtime = await this.store.getFileMtime(note.path);
      this.loadedMtime = nextMtime;
      if (nextContent !== this.content) {
        this.content = nextContent;
        this.editorEl.value = nextContent;
      }
      this.dirty = false;
      this.renderHeaderState();
      this.applyModeVisibility();
    } catch (error) {
      this.showTransientStatus(`读取文件失败：${String((error as Error)?.message || error)}`, true);
    }
  }

  private async openExternalFile(filePath: string): Promise<void> {
    if (this.dirty) {
      await this.saveCurrent(true);
    }
    if (this.dirty) { this.showTransientStatus("当前笔记未能保存，请先处理后再切换", true); return; }
    try {
      const text = await this.store.readMarkdownFile(filePath);
      this.viewingExternalPath = filePath;
      this.content = text;
      this.loadedMtime = await this.store.getFileMtime(filePath);
      this.dirty = false;
      this.editorEl.value = text;

      this.backBarEl.replaceChildren();
      const backBtn = h(this.doc, "button", "np-md-btn");
      backBtn.type = "button";
      backBtn.textContent = "← 返回原笔记";
      backBtn.addEventListener("click", () => {
        this.viewingExternalPath = null;
        this.backBarEl.hidden = true;
        if (this.standalonePath) {
          void this.openStandaloneFile(this.standalonePath, this.currentItem, { force: true });
        } else if (this.activeNote) {
          void this.loadDiskNote(this.activeNote);
        } else if (this.currentItem) {
          void this.setItem(this.currentItem, { force: true });
        }
      });
      const nameSpan = h(this.doc, "span");
      nameSpan.textContent = `当前笔记：${PathUtils.filename(filePath)}`;
      this.backBarEl.append(backBtn, nameSpan);
      this.backBarEl.hidden = false;

      this.renderHeaderState();
      this.applyModeVisibility();
    } catch (error) {
      this.showTransientStatus(`打开双链失败：${String((error as Error)?.message || error)}`, true);
    }
  }

  private async handleCreateNote(switchToEdit: boolean): Promise<MdNoteAttachment | null> {
    if (!this.currentItem) return null;
    if (this.dirty) {
      await this.saveCurrent(true);
    }
    try {
      const created = await this.store.createMarkdownNoteForItem(this.currentItem);
      this.notes = await this.store.listItemMarkdownNotes(this.currentItem);
      this.activeNote = created;
      await this.loadDiskNote(created);
      this.hostOptions.onAnyNoteSaved?.(created.path, this);
      this.showTransientStatus(`已新建并关联 ${created.filename}`);
      if (switchToEdit && this.viewMode === "preview") {
        await this.setViewMode("edit");
      }
      return created;
    } catch (error) {
      this.showTransientStatus(`新建失败：${String((error as Error)?.message || error)}`, true);
      return null;
    }
  }

  private async handleOpenInTab(): Promise<void> {
    if (this.dirty) await this.saveCurrent(true);
    if (this.dirty) {
      this.showTransientStatus("当前笔记未保存，请先处理保存冲突", true);
      return;
    }
    const path = this.getActivePath();
    if (!path || !this.hostOptions.openMarkdownTab) return;
    try {
      if (!(await this.store.fileExists(path))) {
        this.showTransientStatus("笔记文件已移动或删除，请刷新后再打开", true);
        return;
      }
      if (!(await this.hostOptions.openMarkdownTab(path, this.currentItem))) {
        this.showTransientStatus("无法打开 Markdown 标签页", true);
      }
    } catch (error) {
      this.showTransientStatus(`打开标签页失败：${String((error as Error)?.message || error)}`, true);
    }
  }

  private async saveCurrent(silent: boolean): Promise<void> {
    if (!this.dirty || this.saving) return;
    const targetPath = this.getActivePath();
    if (!targetPath) return;

    this.saving = true;
    this.renderHeaderState();

    try {
      this.content = this.editorEl.value;
      this.loadedMtime = await this.store.writeMarkdownFile(targetPath, this.content);
      this.dirty = false;
      this.conflictBarEl.hidden = true;
      if (this.viewMode === "preview" || this.viewMode === "split") {
        this.renderPreviewIfNeeded();
      }
      this.hostOptions.onAnyNoteSaved?.(targetPath, this);
      if (!silent) this.showTransientStatus("已保存");
    } catch (error) {
      this.showTransientStatus(`保存失败：${String((error as Error)?.message || error)}`, true);
    } finally {
      this.saving = false;
      this.renderHeaderState();
    }
  }

  private async handleOpenInObsidian(): Promise<void> {
    if (this.dirty) {
      await this.saveCurrent(true);
    }
    const filePath = this.getActivePath();
    if (!filePath) {
      this.showTransientStatus("请先新建或关联一个 Markdown 笔记", true);
      return;
    }
    try {
      Zotero.launchURL?.(buildObsidianOpenUrl(filePath));
    } catch (error) {
      this.showTransientStatus(`打开 Obsidian 失败：${String((error as Error)?.message || error)}`, true);
    }
  }

  private async handleWikilinkClick(target: string): Promise<void> {
    const cleanTarget = target.split("#")[0].trim();
    if (!cleanTarget) return;
    const activePath = this.getActivePath() || undefined;
    const resolved = await this.store.resolveWikilinkPath(cleanTarget, activePath);
    if (resolved) {
      if (
        this.activeNote &&
        normalizeFsPathForCompare(resolved) === normalizeFsPathForCompare(this.activeNote.path)
      ) {
        this.viewingExternalPath = null;
        this.backBarEl.hidden = true;
        await this.loadDiskNote(this.activeNote);
      } else {
        await this.openExternalFile(resolved);
      }
      return;
    }
    const obsidianUrl = `obsidian://open?file=${encodeURIComponent(cleanTarget.replace(/\.md$/i, ""))}`;
    Zotero.launchURL?.(obsidianUrl);
  }

  private showTransientStatus(message: string, isError = false): void {
    this.statusBarEl.hidden = false;
    this.statusBarEl.classList.toggle("is-error", isError);
    this.statusTextEl.textContent = message;
    if (this.statusClearTimer) clearTimeout(this.statusClearTimer);
    this.statusClearTimer = setTimeout(() => {
      if (!this.disposed && this.statusTextEl.textContent === message) {
        this.statusBarEl.hidden = true;
      }
    }, isError ? 4800 : 2400);
  }

  private openLightbox(src: string, alt: string): void {
    const doc = this.doc;
    const backdrop = h(doc, "div", "np-modal-backdrop");
    const card = h(doc, "div", "np-modal-card np-lightbox-card");
    const stage = h(doc, "div", "np-lightbox-stage");
    const img = h(doc, "img", "np-lightbox-img");
    img.src = src;
    img.alt = alt;
    stage.appendChild(img);

    const closeModal = () => {
      doc.removeEventListener("keydown", onKeyDown, true);
      backdrop.remove();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeModal();
      }
    };

    const actions = h(doc, "div", "np-modal-actions np-lightbox-toolbar");
    const closeBtn = h(doc, "button", "np-md-btn");
    closeBtn.type = "button";
    closeBtn.textContent = "关闭";
    closeBtn.addEventListener("click", closeModal);
    actions.appendChild(closeBtn);
    card.append(stage, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closeModal();
    });
    doc.addEventListener("keydown", onKeyDown, true);
    doc.documentElement?.appendChild(backdrop);
  }

  private startExternalMtimeWatch(): void {
    this.mtimeCheckTimer = setInterval(() => {
      if (
        this.disposed ||
        this.viewingExternalPath ||
        this.mtimeChecking ||
        !this.root.isConnected ||
        this.root.offsetParent === null
      ) {
        return;
      }
      const diskPath = this.standalonePath || this.activeNote?.path || "";
      if (diskPath) {
        this.mtimeChecking = true;
        void (async () => {
          try {
            const mtime = await this.store.getFileMtime(diskPath);
            if (!mtime || !this.loadedMtime || mtime <= this.loadedMtime) return;
            if (!this.dirty && this.viewMode !== "edit") {
              const diskContent = await this.store.readMarkdownFile(diskPath);
              this.loadedMtime = mtime;
              if (diskContent === this.content) return;
              this.content = diskContent;
              this.editorEl.value = diskContent;
              this.renderHeaderState();
              this.applyModeVisibility();
            } else {
              this.conflictBarEl.hidden = false;
            }
          } catch {
            // ignore transient filesystem errors
          } finally {
            this.mtimeChecking = false;
          }
        })();
        return;
      }

      // Auto-link & load if default-location `.md` file appears externally (e.g. created in Obsidian)
      if (this.defaultTarget && this.currentItem && this.loadingItemId === null) {
        const pendingPath = this.defaultTarget.path;
        const item = this.currentItem;
        this.mtimeChecking = true;
        void (async () => {
          try {
            if (await this.store.fileExists(pendingPath)) {
              await this.setItem(item, { force: true });
            }
          } finally {
            this.mtimeChecking = false;
          }
        })();
      }
    }, 5000);
  }
}

interface ReaderPaneEntry {
  tabID: string;
  container: HTMLElement;
  browser: HTMLElement;
  resizer: HTMLElement;
  paneWrap: HTMLElement;
  dragOverlay: HTMLElement;
  view: MdNotePaneView;
  origContainerStyle: { display: string; flexDirection: string };
  origBrowserFlex: string;
  cleanupDrag: () => void;
}

interface StandaloneMdTabEntry {
  tabID: string;
  path: string;
  window: Window;
  view: MdNotePaneView;
}

export interface MdSharedDockView {
  readonly root: HTMLElement;
  setItem(itemOrId: any | null): Promise<void>;
  openStandaloneFile(filePath: string, itemOrId?: any | null): Promise<void>;
  appendMarkdownToActiveOrCreate(markdown: string): Promise<void>;
  appendRecordsToActiveOrCreate(records: SummaryRecord[]): Promise<void>;
  dispose(): void;
}

export class MdSidebarController {
  readonly store: MdNotesStore;
  private started = false;
  /** Per-ItemPane `body` views so Main Library pane and Reader tab panes never fight or dispose each other */
  private itemPaneViews = new Map<HTMLElement, MdNotePaneView>();
  private itemPaneSectionRegistered = false;
  private readerPanes = new Map<string, ReaderPaneEntry>();
  private standaloneTabs = new Map<string, StandaloneMdTabEntry>();
  private sharedDockViews = new Map<Window, MdNotePaneView>();
  private closedReaderTabs = new Set<string>();
  private prefUnsub: (() => void) | undefined;
  private tabPollTimer: ReturnType<typeof setInterval> | null = null;
  private origFileHandlersOpen: ((item: any, params?: any) => Promise<any>) | null = null;

  constructor(store?: MdNotesStore) {
    this.store = store || new MdNotesStore();
  }

  private pruneDetachedItemPaneViews(): void {
    for (const [body, view] of [...this.itemPaneViews.entries()]) {
      if (!body.isConnected) {
        view.dispose();
        this.itemPaneViews.delete(body);
      }
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.repairMissingTabData();

    this.registerItemPaneSection();
    this.patchMarkdownAttachmentOpen();

    this.prefUnsub = onPrefChange((key) => {
      if (key === "md.fontSize") {
        this.pruneDetachedItemPaneViews();
        for (const view of this.itemPaneViews.values()) {
          view.applyFontSize();
        }
        for (const entry of this.readerPanes.values()) {
          entry.view.applyFontSize();
        }
        for (const tab of this.standaloneTabs.values()) {
          tab.view.applyFontSize();
        }
        for (const view of this.sharedDockViews.values()) view.applyFontSize();
      }
      if (key === "md.readerPane") {
        this.syncOpenReaders();
      }
      if (
        key === "md.folder" ||
        key === "md.filenameTemplate" ||
        key === "md.noteTemplate"
      ) {
        this.pruneDetachedItemPaneViews();
        for (const view of this.itemPaneViews.values()) {
          void view.refreshCurrentItem();
        }
        for (const entry of this.readerPanes.values()) {
          void entry.view.refreshCurrentItem();
        }
        for (const view of this.sharedDockViews.values()) void view.refreshCurrentItem();
      }
    });

    this.tabPollTimer = setInterval(() => {
      if (this.started) this.syncOpenReaders();
    }, 1500);
    this.syncOpenReaders();
  }

  private repairMissingTabData(): void {
    for (const win of Zotero.getMainWindows?.() ?? []) {
      const tabs = (win as any).Zotero_Tabs;
      if (repairNotesPlusTabData(tabs?._tabs ?? [], ADDON_CONFIG.addonRef)) {
        try {
          tabs._update?.();
        } catch (error) {
          Zotero.logError?.(error);
        }
      }
    }
  }

  stop(): void {
    this.started = false;
    this.unpatchMarkdownAttachmentOpen();

    this.prefUnsub?.();
    this.prefUnsub = undefined;
    if (this.tabPollTimer) {
      clearInterval(this.tabPollTimer);
      this.tabPollTimer = null;
    }

    for (const tabID of [...this.readerPanes.keys()]) {
      this.unmountReaderPane(tabID);
    }
    this.closedReaderTabs.clear();

    for (const entry of [...this.standaloneTabs.values()]) {
      entry.view.dispose();
      try {
        (entry.window as any)?.Zotero_Tabs?.close?.(entry.tabID);
      } catch {
        // ignore
      }
    }
    this.standaloneTabs.clear();
    for (const win of [...this.sharedDockViews.keys()]) this.disposeSharedDockView(win);

    for (const view of this.itemPaneViews.values()) {
      view.dispose();
    }
    this.itemPaneViews.clear();
    if (this.itemPaneSectionRegistered) {
      try {
        Zotero.ItemPaneManager?.unregisterSection?.(ITEM_PANE_ID);
      } catch {
        // ignore
      }
      this.itemPaneSectionRegistered = false;
    }
  }

  isReaderPaneOpen(tabID: string): boolean {
    return this.readerPanes.has(tabID);
  }

  createSharedDockView(win: Window): MdSharedDockView {
    const existing = this.sharedDockViews.get(win);
    if (existing) return existing;
    const doc = win.document;
    const view = new MdNotePaneView(doc, this.store, {
      mode: "shared-dock",
      onAnyNoteSaved: (path, source) => this.refreshForPath(path, source),
      openMarkdownTab: (path, item) => this.openMarkdownFileInTab(path, item, win),
    });
    this.sharedDockViews.set(win, view);
    return view;
  }

  disposeSharedDockView(win: Window): void {
    const view = this.sharedDockViews.get(win);
    if (!view) return;
    this.sharedDockViews.delete(win);
    view.dispose();
  }

  toggleReaderPane(reader: any): boolean {
    const tabID = String(reader?.tabID || "");
    if (!tabID) return false;

    if (this.readerPanes.has(tabID)) {
      this.closedReaderTabs.add(tabID);
      this.unmountReaderPane(tabID);
      return false;
    }
    this.closedReaderTabs.delete(tabID);
    return this.mountReaderPane(reader);
  }

  async insertMarkdownIntoReaderNote(reader: any, markdown: string): Promise<void> {
    const tabID = String(reader?.tabID || "");
    if (!tabID) return;
    this.closedReaderTabs.delete(tabID);
    if (!this.readerPanes.has(tabID)) {
      this.mountReaderPane(reader);
    }
    const entry = this.readerPanes.get(tabID);
    if (!entry) return;
    await entry.view.appendMarkdownToActiveOrCreate(markdown);
  }

  async insertRecordsIntoReaderNote(reader: any, records: SummaryRecord[]): Promise<void> {
    const tabID = String(reader?.tabID || "");
    if (!tabID || !records.length) return;
    this.closedReaderTabs.delete(tabID);
    if (!this.readerPanes.has(tabID)) {
      this.mountReaderPane(reader);
    }
    const entry = this.readerPanes.get(tabID);
    if (!entry) return;
    await entry.view.appendRecordsToActiveOrCreate(records);
  }

  refreshForPath(mdPath: string, sourceView?: MdNotePaneView): void {
    this.pruneDetachedItemPaneViews();
    for (const view of this.itemPaneViews.values()) {
      if (view !== sourceView) {
        void view.reloadIfDisplayingPath(mdPath);
      }
    }
    for (const entry of this.readerPanes.values()) {
      if (entry.view !== sourceView) {
        void entry.view.reloadIfDisplayingPath(mdPath);
      }
    }
    for (const tab of this.standaloneTabs.values()) {
      if (tab.view !== sourceView) {
        void tab.view.reloadIfDisplayingPath(mdPath);
      }
    }
    for (const view of this.sharedDockViews.values()) {
      if (view !== sourceView) void view.reloadIfDisplayingPath(mdPath);
    }
  }

  /**
   * Opens a linked `.md` file inside a dedicated native Zotero tab using SideMark
   * (reusing an existing tab if that path is already open).
   */
  async openMarkdownFileInTab(filePath: string, item?: any | null, window?: Window): Promise<boolean> {
    const win = (window || Zotero.getMainWindow?.()) as any;
    const ZoteroTabs = win?.Zotero_Tabs;
    const doc: Document | undefined = win?.document;
    if (!ZoteroTabs || !doc) return false;

    for (const existing of this.standaloneTabs.values()) {
      if (existing.window === win && normalizeFsPathForCompare(existing.path) === normalizeFsPathForCompare(filePath)) {
        try {
          ZoteroTabs.select(existing.tabID);
          await existing.view.openStandaloneFile(filePath, item);
          return true;
        } catch {
          existing.view.dispose();
          this.standaloneTabs.delete(existing.tabID);
        }
      }
    }

    const title = PathUtils.filename(filePath) || "Markdown 笔记";
    let createdTabID = "";
    const added = ZoteroTabs.add({
      type: MD_TAB_TYPE,
      title,
      data: { path: filePath },
      select: true,
      onClose: () => {
        const entry = this.standaloneTabs.get(createdTabID);
        if (entry) {
          entry.view.dispose();
          this.standaloneTabs.delete(createdTabID);
        }
      },
    });
    createdTabID = String(added?.id || "");
    const container: HTMLElement | null = added?.container || null;
    if (!createdTabID || !container) return false;

    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.height = "100%";

    const view = new MdNotePaneView(doc, this.store, {
      mode: "standalone-tab",
      onAnyNoteSaved: (p, src) => this.refreshForPath(p, src),
    });
    container.replaceChildren(view.root);

    this.standaloneTabs.set(createdTabID, { tabID: createdTabID, path: filePath, window: win, view });
    await view.openStandaloneFile(filePath, item);
    return true;
  }

  /**
   * Intercepts `Zotero.FileHandlers.open` so double-clicking or opening any linked `.md`
   * attachment in Zotero launches our integrated SideMark tab instead of an external editor.
   */
  private patchMarkdownAttachmentOpen(): void {
    const fh = (Zotero as any).FileHandlers;
    if (!fh || typeof fh.open !== "function" || this.origFileHandlersOpen) return;

    const originalOpen = fh.open.bind(fh);
    this.origFileHandlersOpen = fh.open;
    const controller = this;

    fh.open = async function (item: any, params?: any) {
      if (controller.started && item?.isAttachment?.()) {
        try {
          const path = String((await item.getFilePathAsync?.()) || item.getFilePath?.() || "");
          if (path && isMarkdownAttachmentItem(item, path)) {
            const opened = await controller.openMarkdownFileInTab(path, item);
            if (opened) return true;
          }
        } catch (error) {
          Zotero?.logError?.(error);
        }
      }
      return originalOpen(item, params);
    };
  }

  private unpatchMarkdownAttachmentOpen(): void {
    const fh = (Zotero as any).FileHandlers;
    if (fh && this.origFileHandlersOpen) {
      fh.open = this.origFileHandlersOpen;
    }
    this.origFileHandlersOpen = null;
  }

  private registerItemPaneSection(): void {
    if (!Zotero.ItemPaneManager?.registerSection) return;
    try {
      Zotero.ItemPaneManager.registerSection({
        paneID: ITEM_PANE_ID,
        pluginID: ADDON_CONFIG.addonID,
        header: {
          l10nID: "notesplus-md-pane-header",
          icon: `${rootURI}content/icons/notesplus-toolbar.svg`,
          darkIcon: `${rootURI}content/icons/notesplus-toolbar.svg`,
        },
        sidenav: {
          l10nID: "notesplus-md-pane-sidenav",
          icon: `${rootURI}content/icons/notesplus-toolbar.svg`,
          darkIcon: `${rootURI}content/icons/notesplus-toolbar.svg`,
        },
        bodyXHTML: '<html:div class="np-md-itempane-host"></html:div>',
        onInit: ({ body }: { body: HTMLElement }) => {
          this.pruneDetachedItemPaneViews();
          const existing = this.itemPaneViews.get(body);
          if (existing && body.contains(existing.root)) return;
          existing?.dispose();
          const doc = body.ownerDocument;
          const view = new MdNotePaneView(doc, this.store, {
            mode: "item-pane",
            onAnyNoteSaved: (p, src) => this.refreshForPath(p, src),
            openMarkdownTab: (path, item) => this.openMarkdownFileInTab(path, item, doc.defaultView || undefined),
          });
          this.itemPaneViews.set(body, view);
          body.replaceChildren(view.root);
        },
        onDestroy: ({ body }: { body?: HTMLElement } = {}) => {
          if (body) {
            const view = this.itemPaneViews.get(body);
            view?.dispose();
            this.itemPaneViews.delete(body);
          } else {
            this.pruneDetachedItemPaneViews();
          }
        },
        onItemChange: ({ item, setEnabled }: { item: any; setEnabled?: (v: boolean) => void }) => {
          const regular = item ? this.store.resolveRegularItem(item) : null;
          setEnabled?.(Boolean(regular && !regular.isNote?.()));
          return true;
        },
        onRender: ({ body, item }: { body: HTMLElement; item: any }) => {
          let view = this.itemPaneViews.get(body);
          if (!view || !body.contains(view.root)) {
            view?.dispose();
            const doc = body.ownerDocument;
            view = new MdNotePaneView(doc, this.store, {
              mode: "item-pane",
              onAnyNoteSaved: (p, src) => this.refreshForPath(p, src),
              openMarkdownTab: (path, item) => this.openMarkdownFileInTab(path, item, doc.defaultView || undefined),
            });
            this.itemPaneViews.set(body, view);
            body.replaceChildren(view.root);
          }
          const targetView = view;
          if (item?.isAttachment?.()) {
            void (async () => {
              try {
                const path = String((await item.getFilePathAsync?.()) || item.getFilePath?.() || "");
                if (path && isMarkdownAttachmentItem(item, path)) {
                  await targetView.openStandaloneFile(path, item);
                  return;
                }
              } catch {
                // fallback to parent item note
              }
              await targetView.setItem(item);
            })();
            return;
          }
          void targetView.setItem(item);
        },
      });
      this.itemPaneSectionRegistered = true;
    } catch (error) {
      Zotero?.logError?.(error);
    }
  }

  private syncReaderToolbarMdButton(tabID: string, active: boolean): void {
    try {
      const reader = Zotero.Reader?.getByTabID?.(tabID);
      const doc: Document | undefined = reader?._iframeWindow?.document;
      doc?.querySelectorAll<HTMLButtonElement>('[data-np-role="md-pane"]').forEach((btn) => {
        btn.classList.toggle("active", active);
      });
    } catch {
      // ignore
    }
  }

  private syncOpenReaders(): void {
    const readers: any[] = Zotero.Reader?._readers ?? [];
    const activeTabIDs = new Set<string>(readers.map((r) => String(r?.tabID || "")).filter(Boolean));

    for (const tabID of [...this.readerPanes.keys()]) {
      if (!activeTabIDs.has(tabID)) {
        this.unmountReaderPane(tabID);
        this.closedReaderTabs.delete(tabID);
      }
    }

    // Reader Markdown now shares the global Notes-Plus dock with AI.
  }

  private mountReaderPane(reader: any): boolean {
    const tabID = String(reader?.tabID || "");
    if (!tabID) return false;
    if (this.readerPanes.has(tabID)) return true;

    const win = Zotero.getMainWindow?.();
    const doc: Document | undefined = win?.document;
    if (!doc) return false;

    const container = doc.getElementById(tabID) as HTMLElement | null;
    if (!container) return false;
    const browser = container.querySelector<HTMLElement>("browser.reader, browser");
    if (!browser) return false;

    const origContainerStyle = {
      display: container.style.display,
      flexDirection: container.style.flexDirection,
    };
    const origBrowserFlex = browser.style.flex;

    container.style.display = "flex";
    container.style.flexDirection = "row";
    container.style.position = container.style.position || "relative";
    browser.style.flex = "1 1 auto";
    browser.style.minWidth = "260px";

    const widthPercent = getMdNotesPreferences().readerPaneWidth;

    const resizer = h(doc, "div", READER_RESIZER_CLASS);
    resizer.title = "拖动调整 Markdown 笔记宽度";

    const paneWrap = h(doc, "div", READER_PANE_CLASS);
    paneWrap.style.width = `${widthPercent}%`;
    paneWrap.style.flex = `0 0 ${widthPercent}%`;

    const dragOverlay = h(doc, "div", READER_OVERLAY_CLASS);
    dragOverlay.hidden = true;

    const view = new MdNotePaneView(doc, this.store, {
      mode: "reader-pane",
      onClose: () => {
        this.closedReaderTabs.add(tabID);
        this.unmountReaderPane(tabID);
      },
      onAnyNoteSaved: (p, src) => this.refreshForPath(p, src),
      openMarkdownTab: (path, item) => this.openMarkdownFileInTab(path, item, doc.defaultView || undefined),
    });
    paneWrap.appendChild(view.root);

    let dragging = false;
    const onMouseMove = (ev: MouseEvent) => {
      if (!dragging) return;
      ev.preventDefault();
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rightPx = rect.right - ev.clientX;
      const pct = Math.max(20, Math.min(70, Math.round((rightPx / rect.width) * 100)));
      paneWrap.style.width = `${pct}%`;
      paneWrap.style.flex = `0 0 ${pct}%`;
    };
    const onMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      dragOverlay.hidden = true;
      resizer.classList.remove("is-dragging");
      win.removeEventListener("mousemove", onMouseMove, true);
      win.removeEventListener("mouseup", onMouseUp, true);
      const rect = container.getBoundingClientRect();
      const paneRect = paneWrap.getBoundingClientRect();
      if (rect.width > 0) {
        const pct = Math.max(20, Math.min(70, Math.round((paneRect.width / rect.width) * 100)));
        setRawPref("md.readerPaneWidth", pct);
      }
      try {
        Zotero.Reader?.getByTabID?.(tabID)?._updateLayout?.();
      } catch {
        // ignore
      }
    };
    const onMouseDown = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      dragging = true;
      dragOverlay.hidden = false;
      resizer.classList.add("is-dragging");
      win.addEventListener("mousemove", onMouseMove, true);
      win.addEventListener("mouseup", onMouseUp, true);
    };
    resizer.addEventListener("mousedown", onMouseDown, true);

    container.append(resizer, paneWrap, dragOverlay);

    const entry: ReaderPaneEntry = {
      tabID,
      container,
      browser,
      resizer,
      paneWrap,
      dragOverlay,
      view,
      origContainerStyle,
      origBrowserFlex,
      cleanupDrag: () => {
        resizer.removeEventListener("mousedown", onMouseDown, true);
        win.removeEventListener("mousemove", onMouseMove, true);
        win.removeEventListener("mouseup", onMouseUp, true);
      },
    };
    this.readerPanes.set(tabID, entry);

    if (reader?.itemID) {
      void view.setItem(Number(reader.itemID));
    }

    try {
      Zotero.Reader?.getByTabID?.(tabID)?._updateLayout?.();
    } catch {
      // ignore
    }
    this.syncReaderToolbarMdButton(tabID, true);
    return true;
  }

  private unmountReaderPane(tabID: string): void {
    const entry = this.readerPanes.get(tabID);
    if (!entry) return;
    this.readerPanes.delete(tabID);

    entry.cleanupDrag();
    entry.view.dispose();
    entry.resizer.remove();
    entry.paneWrap.remove();
    entry.dragOverlay.remove();

    entry.container.style.display = entry.origContainerStyle.display;
    entry.container.style.flexDirection = entry.origContainerStyle.flexDirection;
    entry.browser.style.flex = entry.origBrowserFlex;

    try {
      Zotero.Reader?.getByTabID?.(tabID)?._updateLayout?.();
    } catch {
      // ignore
    }
    this.syncReaderToolbarMdButton(tabID, false);
  }
}
