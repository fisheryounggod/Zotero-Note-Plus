/**
 * Pillar 3: 笔记汇总显示与筛选功能 (Notes Summary Dashboard)
 * Migrated from My-reader's `CrossNotesView` (`_buildLibraryHighlightSummary`),
 * adapted natively into a Zotero full-page tab with rich filtering, inline editing,
 * Shift range multi-select, batch tags/color/merge/export, and one-click PDF jump.
 */

import { renderInkPathsToSvg } from "../core/annotation-merge";
import {
  ADDON_CONFIG,
  ALL_ANNOTATION_TYPES,
  ANNOTATION_TYPE_LABELS,
  getColorLabel,
  normalizeHexColor,
  resolveFontStack,
  SUMMARY_FONTS,
  ZOTERO_COLORS,
} from "../core/constants";
import {
  exportRecordsToHtml,
  exportRecordsToMarkdown,
  formatRecordDate,
  formatSingleRecordMarkdown,
} from "../core/export";
import { hasMarkdownSyntax, renderMarkdownInto } from "../core/markdown";
import {
  getPinnedKeys,
  getRawPref,
  parseTagList,
  savePinnedKeys,
  setRawPref,
} from "../core/prefs";
import {
  computeFacets,
  createDefaultFilterState,
  DateFilterMode,
  filterAndSortRecords,
  formatTimeHHmm,
  getRecordDisplayTimestamp,
  groupRecordsByDate,
  paginate,
  recordBookKey,
  SortMode,
  SourceFormat,
  SummaryFilterState,
  SummaryRecord,
} from "../core/summary-filter";
import { removeExtraSpaces } from "../core/text-clean";
import {
  applyRegexReplacement,
  TRANSLATION_MARKER_PATTERN,
} from "../core/text-regex";
import {
  LOG_DEFAULT_COLOR,
  logEntryToSummaryRecord,
  resolveObsidianLogPath,
} from "../core/summary-logs";
import {
  AnnotationStore,
  CollectionOption,
  copyTextToClipboard,
} from "./annotation-store";
import { EasyReadStore } from "./easyread-store";
import { ExcalidrawTabController } from "./excalidraw-tab";
import { MdNotesStore } from "./md-notes-store";
import type { PaperMemoryStore } from "./paper-memory-store";
import { SummaryAiDrawer } from "./summary-ai-drawer";
import { SummaryLogStore } from "./summary-log-store";
import {
  placeNotesPlusToolbarButton,
  SUMMARY_TOOLBAR_BUTTON_ID as TOOLBAR_BUTTON_ID,
} from "./tabs-toolbar";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";

type CardActionIcon =
  | "tag"
  | "despace"
  | "merge"
  | "note"
  | "md"
  | "excalidraw"
  | "translate"
  | "ai"
  | "memory"
  | "copy"
  | "pin"
  | "trash";

const CARD_ACTION_ICON_PATHS: Record<CardActionIcon, string[]> = {
  tag: [
    "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z",
    "M7 7h.01",
  ],
  despace: [
    "M4 7V5h16v2",
    "M9 20h6",
    "M12 5v15",
    "M5 14l2.5 2.5L5 19",
    "M19 14l-2.5 2.5L19 19",
  ],
  merge: [
    "M7 4v16",
    "M4 7l3-3 3 3",
    "M17 20V4",
    "M14 17l3 3 3-3",
  ],
  note: [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
    "M12 18v-6",
    "M9 15h6",
  ],
  md: [
    "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    "M6 15V9l3 3 3-3v6",
    "M17 9v6",
    "M15 13l2 2 2-2",
  ],
  excalidraw: [
    "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5z",
    "M8 15l3.5-6.5L15 15",
    "M9.3 12.6h4.4",
    "M16.5 8h.01",
  ],
  translate: [
    "M4 5h9",
    "M8.5 3v2",
    "M5 5c0 4.5 2.5 7.5 6.5 9",
    "M11 5c-.7 3.8-2.8 6.8-6.5 9",
    "M14 20l3.5-9 3.5 9",
    "M15.2 17h4.6",
  ],
  memory: [
    "m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z",
    "m2 12 8.58 3.91a2 2 0 0 0 1.66 0L22 12",
    "m2 17 8.58 3.91a2 2 0 0 0 1.66 0L22 17",
  ],
  ai: [
    "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
    "M9 9h6",
    "M9 13h4",
  ],
  copy: [
    "M9 9h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z",
    "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  ],
  pin: [
    "M12 17v5",
    "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h.5a1 1 0 0 0 0-2h-9a1 1 0 0 0 0 2H8a1 1 0 0 1 1 1z",
  ],
  trash: [
    "M3 6h18",
    "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
    "M10 11v6",
    "M14 11v6",
  ],
};

function createActionSvg(doc: Document, icon: CardActionIcon): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGElement;
  svg.setAttribute("class", "np-item-action-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.85");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of CARD_ACTION_ICON_PATHS[icon]) {
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  return node;
}

export class SummaryTabController {
  private readonly store: AnnotationStore;
  private readonly mdStore: MdNotesStore;
  private readonly logStore: SummaryLogStore;
  private readonly easyReadStore: EasyReadStore;
  private readonly excalidrawTab?: ExcalidrawTabController;
  private readonly paperMemory?: PaperMemoryStore;
  private readonly onOpenMemoryForRecord?: (record: SummaryRecord) => void;
  private readonly onMdFileUpdated?: (mdPath: string) => void;
  private container: HTMLElement | null = null;
  private notifierID: string | undefined;

  private records: SummaryRecord[] = [];
  private collections: CollectionOption[] = [];
  private filter: SummaryFilterState = createDefaultFilterState();
  private pinnedKeys: Set<string> = new Set();
  private selectedUids = new Set<string>();
  private lastSelectedUid = "";
  private currentMatches: SummaryRecord[] = [];
  private page = 1;
  private pageSize = 50;
  private columns = 1;
  private cardHeight = 320;
  private filtersCollapsed = false;
  private iconFiltersHidden = false;
  private loading = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  // Key DOM refs
  private rootEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private scopeBadgeEl: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private columnsSelect: HTMLSelectElement | null = null;
  private exportFilteredBtn: HTMLButtonElement | null = null;
  private logToggleBtn: HTMLButtonElement | null = null;
  private aiToggleBtn: HTMLButtonElement | null = null;
  private aiDrawer: SummaryAiDrawer | null = null;
  private logComposerEl: HTMLElement | null = null;
  private logTargetHintEl: HTMLElement | null = null;
  private logComposerOpen = false;
  private logDraftColor = LOG_DEFAULT_COLOR;
  private foldBtn: HTMLButtonElement | null = null;
  private refreshBtn: HTMLButtonElement | null = null;
  private iconFiltersEl: HTMLElement | null = null;
  private collapsibleEl: HTMLElement | null = null;
  private chipsRowEl: HTMLElement | null = null;
  private selectionBarEl: HTMLElement | null = null;
  private repairBannerEl: HTMLElement | null = null;
  private repairBannerTextEl: HTMLElement | null = null;
  private repairBannerBtn: HTMLButtonElement | null = null;
  private repairingComments = false;
  private activeLibraryID = 1;
  private listEl: HTMLElement | null = null;
  private paginationEl: HTMLElement | null = null;

  constructor(
    store: AnnotationStore,
    mdStore?: MdNotesStore,
    onMdFileUpdated?: (mdPath: string) => void,
    excalidrawTab?: ExcalidrawTabController,
    paperMemory?: PaperMemoryStore,
    onOpenMemoryForRecord?: (record: SummaryRecord) => void,
  ) {
    this.store = store;
    this.mdStore = mdStore || new MdNotesStore();
    this.onMdFileUpdated = onMdFileUpdated;
    this.logStore = new SummaryLogStore(this.mdStore, onMdFileUpdated);
    this.easyReadStore = new EasyReadStore();
    this.excalidrawTab = excalidrawTab;
    this.paperMemory = paperMemory;
    this.onOpenMemoryForRecord = onOpenMemoryForRecord;
  }

  /**
   * Mounts the dashboard into the given container (the shared Notes-Plus dock).
   * The dashboard keeps a single set of DOM references, so mounting again into
   * another container moves the existing UI instead of building a second copy.
   */
  async mountInto(
    container: HTMLElement,
    options: { parentItemKey?: string; attachmentID?: number } = {},
  ): Promise<void> {
    // Resolve parent item key when opened from a specific PDF/EPUB attachment
    let targetBookKey = options.parentItemKey || "";
    if (!targetBookKey && options.attachmentID) {
      const att = Zotero.Items.get(options.attachmentID);
      targetBookKey = String(att?.parentID || options.attachmentID);
    }

    if (this.rootEl) {
      if (this.container !== container) {
        container.textContent = "";
        container.appendChild(this.rootEl as unknown as Node);
        this.container = container;
      }
    } else {
      this.container = container;
      this.pinnedKeys = getPinnedKeys();
      this.pageSize = Number(getRawPref("summary.pageSize", 50)) || 50;
      const savedCols = Number(getRawPref("summary.columns", 1));
      this.columns = [1, 2, 3, 4].includes(savedCols) ? savedCols : 1;
      const savedHeight = Number(getRawPref("summary.cardHeight", 320));
      this.cardHeight = Number.isFinite(savedHeight)
        ? Math.max(180, Math.min(720, savedHeight))
        : 320;
      this.filtersCollapsed = Boolean(getRawPref("summary.filtersCollapsed", false));
      this.iconFiltersHidden = Boolean(getRawPref("summary.iconFiltersHidden", false));
      this.filter = createDefaultFilterState();
      this.mountUI();
      this.registerLiveObserver();
    }

    if (targetBookKey) {
      this.filter.parentItemKey = targetBookKey;
      this.page = 1;
      this.renderFilters();
    }
    await this.loadRecords();
  }

  /** Reloads the records shown by an already mounted dashboard. */
  async refresh(): Promise<void> {
    if (!this.rootEl) return;
    await this.loadRecords();
  }

  /** Detaches the dashboard from its host and releases the live observer. */
  unmount(): void {
    this.teardown();
  }

  private teardown(): void {
    this.aiDrawer?.dispose();
    this.aiDrawer = null;
    this.aiToggleBtn = null;
    this.container = null;
    this.rootEl = null;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.notifierID) {
      Zotero.Notifier.unregisterObserver(this.notifierID);
      this.notifierID = undefined;
    }
  }

  private registerLiveObserver(): void {
    if (this.notifierID) return;
    this.notifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event: string, type: string) => {
          if (type !== "item" || !["add", "modify", "delete", "trash"].includes(event)) return;
          if (!this.rootEl) return;
          if (this.refreshTimer) clearTimeout(this.refreshTimer);
          this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            void this.loadRecords();
          }, 500);
        },
      },
      ["item"],
      `${ADDON_CONFIG.addonID}-summary-tab`,
    );
  }

  private mountUI(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument!;
    this.container.textContent = "";

    const root = el(doc, "div", "np-summary-root");
    this.rootEl = root;
    this.applyTypographyVars();

    const mainCol = el(doc, "div", "np-summary-main");

    // 1. Heading (title/count on the left, compact icon actions on the right)
    const heading = el(doc, "div", "np-summary-heading");
    const headingTitle = el(doc, "div", "np-summary-heading-title");
    const headingActions = el(doc, "div", "np-summary-heading-actions");
    const countSpan = el(doc, "span", "np-summary-count");
    const scopeBadge = el(doc, "span", "np-summary-scope-badge");
    scopeBadge.hidden = true;
    headingTitle.append(countSpan, scopeBadge);
    heading.append(headingTitle, headingActions);
    this.countEl = countSpan;
    this.scopeBadgeEl = scopeBadge;

    const makeHeadingAction = (tip: string, glyph: string): HTMLButtonElement => {
      const btn = el(doc, "button", "np-heading-action np-has-tip");
      btn.type = "button";
      btn.textContent = glyph;
      btn.setAttribute("data-tip", tip);
      btn.setAttribute("aria-label", tip);
      return btn;
    };

    // 2. Search row (search input + settings only)
    const searchRow = el(doc, "div", "np-search-row");
    const searchInput = el(doc, "input", "np-search-input");
    searchInput.type = "search";
    searchInput.placeholder = "搜索摘录、批注、文献标题、作者或标签…";
    searchInput.addEventListener("input", () => {
      this.filter.query = searchInput.value;
      this.page = 1;
      this.renderList();
    });
    this.searchInput = searchInput;

    const clearBtn = makeHeadingAction("清除所有筛选", "✕");
    clearBtn.addEventListener("click", () => {
      this.filter = createDefaultFilterState();
      if (this.searchInput) this.searchInput.value = "";
      this.page = 1;
      this.renderFilters();
      this.renderList();
    });

    // Multi-column layout switcher (1 / 2 / 3 / 4 columns) — icon-only, native select on top
    const COLUMN_LABELS = ["单栏", "双栏", "三栏", "四栏"];
    const columnsControl = el(doc, "div", "np-columns-control np-has-tip");
    columnsControl.setAttribute("data-tip", `分栏布局：${COLUMN_LABELS[this.columns - 1]}`);
    const columnsGlyph = el(doc, "span", "np-columns-glyph");
    columnsGlyph.textContent = "▦";
    const columnsSelect = el(doc, "select", "np-columns-select");
    columnsSelect.setAttribute("aria-label", "切换笔记汇总分栏布局");
    for (const [val, label] of [
      ["1", "单栏"],
      ["2", "双栏"],
      ["3", "三栏"],
      ["4", "四栏"],
    ]) {
      const opt = el(doc, "option");
      opt.value = val;
      opt.textContent = label;
      if (Number(val) === this.columns) opt.selected = true;
      columnsSelect.appendChild(opt);
    }
    columnsSelect.addEventListener("change", () => {
      this.columns = Math.max(1, Math.min(4, Number(columnsSelect.value) || 1));
      setRawPref("summary.columns", this.columns);
      columnsControl.setAttribute(
        "data-tip",
        `分栏布局：${COLUMN_LABELS[this.columns - 1]}`,
      );
      this.renderList();
    });
    columnsControl.append(columnsGlyph, columnsSelect);
    this.columnsSelect = columnsSelect;

    // Quick Add Log button
    const logToggleBtn = makeHeadingAction("添加日志", "＋");
    logToggleBtn.addEventListener("click", () => {
      this.logComposerOpen = !this.logComposerOpen;
      if (this.logComposerEl) {
        this.logComposerEl.hidden = !this.logComposerOpen;
        logToggleBtn.classList.toggle("is-active", this.logComposerOpen);
        if (this.logComposerOpen) {
          void this.refreshLogTargetHint();
          const ta = this.logComposerEl.querySelector<HTMLTextAreaElement>("textarea");
          ta?.focus();
        }
      }
    });
    this.logToggleBtn = logToggleBtn;

    // Standalone Notes Summary AI Side Popup toggle button
    const aiToggleBtn = makeHeadingAction("AI 助手", "✦");
    aiToggleBtn.addEventListener("click", () => {
      this.aiDrawer?.toggle();
    });
    this.aiToggleBtn = aiToggleBtn;

    // Export all current filtered results
    const exportFilteredBtn = makeHeadingAction("导出筛选", "⇩");
    exportFilteredBtn.addEventListener("click", () => {
      if (!this.currentMatches.length) {
        this.toast("当前没有可导出的筛选结果");
        return;
      }
      this.openExportModal(doc, this.currentMatches, "筛选结果汇总");
    });
    this.exportFilteredBtn = exportFilteredBtn;

    const refreshBtn = makeHeadingAction("刷新笔记库", "↻");
    refreshBtn.addEventListener("click", () => void this.loadRecords());
    this.refreshBtn = refreshBtn;

    const foldBtn = el(doc, "button", "np-icon-btn np-has-tip");
    foldBtn.type = "button";
    foldBtn.setAttribute("data-tip", "格式与排版设置");
    foldBtn.setAttribute("aria-label", "格式与排版设置");
    foldBtn.textContent = "⚙";
    foldBtn.classList.toggle("is-active", !this.filtersCollapsed);
    foldBtn.addEventListener("click", () => {
      this.filtersCollapsed = !this.filtersCollapsed;
      setRawPref("summary.filtersCollapsed", this.filtersCollapsed);
      if (this.collapsibleEl) this.collapsibleEl.hidden = this.filtersCollapsed;
      foldBtn.classList.toggle("is-active", !this.filtersCollapsed);
    });
    this.foldBtn = foldBtn;

    headingActions.append(
      clearBtn,
      columnsControl,
      logToggleBtn,
      aiToggleBtn,
      exportFilteredBtn,
      refreshBtn,
    );
    searchRow.append(searchInput, foldBtn);

    // 2b. Inline Log Composer (collapsible)
    const logComposer = this.buildLogComposer(doc);
    logComposer.hidden = !this.logComposerOpen;
    this.logComposerEl = logComposer;

    // 2c. Garbled annotation comment repair banner (shown only when needed)
    const repairBanner = el(doc, "div", "np-repair-banner");
    repairBanner.hidden = true;
    const repairBannerText = el(doc, "span", "np-repair-banner-text");
    const repairBannerBtn = el(doc, "button", "np-repair-banner-btn");
    repairBannerBtn.type = "button";
    repairBannerBtn.textContent = "一键写回修复";
    repairBannerBtn.title =
      "将自动解码后的批注写回 Zotero 数据库，并去除【译】标记（不修改 PDF 文件）";
    repairBannerBtn.addEventListener("click", () => void this.repairGarbledComments());
    repairBanner.append(repairBannerText, repairBannerBtn);
    this.repairBannerEl = repairBanner;
    this.repairBannerTextEl = repairBannerText;
    this.repairBannerBtn = repairBannerBtn;

    // 3. Icon quick-filter bar (Tag / Book / Collection / Author / Date / Sort)
    const iconFilters = el(doc, "div", "np-icon-filters");
    iconFilters.hidden = this.iconFiltersHidden;
    this.iconFiltersEl = iconFilters;

    // 4. Collapsible Format + Annotation Type + Color + Typography bar
    const collapsible = el(doc, "div", "np-filters-collapsible");
    collapsible.hidden = this.filtersCollapsed;
    this.collapsibleEl = collapsible;

    const chipsRow = el(doc, "div", "np-chips-row");
    this.chipsRowEl = chipsRow;

    const typographyRow = this.buildTypographyRow(doc);
    collapsible.append(chipsRow, typographyRow);

    // 5. Batch Selection Action Bar
    const selectionBar = el(doc, "div", "np-selection-bar");
    selectionBar.hidden = true;
    this.selectionBarEl = selectionBar;

    // 6. Notes List
    const list = el(doc, "div", "np-notes-list");
    this.listEl = list;
    this.applyColumnsClass();

    // 7. Pagination Footer
    const pagination = el(doc, "div", "np-pagination");
    this.paginationEl = pagination;

    // 8. Standalone right-side AI Drawer / Popup
    this.aiDrawer?.dispose();
    this.aiDrawer = new SummaryAiDrawer(doc, {
      memoryStore: this.paperMemory,
      onApplyToComment: (record, text) => this.applyAiTextToRecordComment(record, text),
      onToast: (message) => this.toast(message),
      onVisibilityChange: (open) => {
        this.aiToggleBtn?.classList.toggle("is-active", open);
      },
    });

    mainCol.append(
      heading,
      searchRow,
      logComposer,
      repairBanner,
      iconFilters,
      collapsible,
      selectionBar,
      list,
      pagination,
    );
    root.append(mainCol, this.aiDrawer.root);
    this.container.appendChild(root as unknown as Node);
  }

  async appendLogEntry(input: {
    text: string;
    comment?: string;
    extraTags?: string | string[];
    color?: string;
    libraryID?: number;
  }) {
    const libID = Number(input.libraryID || Zotero.Libraries?.userLibraryID || 1);
    const res = await this.logStore.addLog({
      text: input.text,
      comment: input.comment,
      extraTags: input.extraTags,
      color: input.color,
      libraryID: libID,
    });
    if (this.rootEl) {
      const newRecord = logEntryToSummaryRecord(res.entry, libID);
      this.records = [newRecord, ...this.records];
      this.page = 1;
      this.renderFilters();
      this.renderList();
    }
    return res;
  }

  private buildLogComposer(doc: Document): HTMLElement {
    const card = el(doc, "div", "np-log-composer");

    const textarea = el(doc, "textarea", "np-log-composer-input");
    textarea.rows = 3;
    textarea.placeholder =
      "写一条日志或灵感（支持 Markdown / 公式，Cmd/Ctrl+Enter 快速加入当下时间线，自动附加 #Log 并同步至 Zotero 与 Obsidian）…";

    const footer = el(doc, "div", "np-log-composer-footer");

    const tagsInput = el(doc, "input", "np-log-tags-input");
    tagsInput.type = "text";
    tagsInput.placeholder = "附加标签（逗号分隔，自动含 #Log）";

    const colorWrap = el(doc, "div", "np-log-colors");
    const colorBtns: HTMLButtonElement[] = [];
    for (const c of ZOTERO_COLORS.slice(0, 6)) {
      const btn = el(
        doc,
        "button",
        `np-color-dot-btn${this.logDraftColor === c.hex ? " is-active" : ""}`,
      );
      btn.type = "button";
      btn.title = `日志颜色：${c.label}`;
      btn.style.setProperty("--np-swatch-color", c.hex);
      btn.addEventListener("click", () => {
        this.logDraftColor = c.hex;
        for (const b of colorBtns) b.classList.remove("is-active");
        btn.classList.add("is-active");
      });
      colorBtns.push(btn);
      colorWrap.appendChild(btn);
    }

    const targetHint = el(doc, "span", "np-log-target-hint");
    targetHint.textContent = "目标：默认日志笔记";
    this.logTargetHintEl = targetHint;

    const configTargetBtn = el(doc, "button", "np-log-target-btn");
    configTargetBtn.type = "button";
    configTargetBtn.textContent = "日志目标…";
    configTargetBtn.title = "指定同步写入的本地 Zotero 日志笔记与 Obsidian 日志文件";
    configTargetBtn.addEventListener("click", () => {
      void this.openLogTargetsModal(doc);
    });

    const spacer = el(doc, "span", "np-log-spacer");

    const cancelBtn = el(doc, "button", "np-log-cancel-btn");
    cancelBtn.type = "button";
    cancelBtn.textContent = "收起";
    cancelBtn.addEventListener("click", () => {
      this.logComposerOpen = false;
      card.hidden = true;
      this.logToggleBtn?.classList.remove("is-active");
    });

    const submitBtn = el(doc, "button", "np-log-submit-btn");
    submitBtn.type = "button";
    submitBtn.textContent = "添加到时间线";

    const submit = async () => {
      const text = textarea.value.trim();
      if (!text) {
        this.toast("请先输入日志内容");
        textarea.focus();
        return;
      }
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      try {
        const userLibID = Number(Zotero.Libraries?.userLibraryID ?? 1);
        const res = await this.logStore.addLog({
          text,
          extraTags: tagsInput.value,
          color: this.logDraftColor,
          libraryID: userLibID,
        });
        const newRecord = logEntryToSummaryRecord(res.entry, userLibID);
        this.records = [newRecord, ...this.records];
        this.page = 1;
        textarea.value = "";
        tagsInput.value = "";
        this.renderFilters();
        this.renderList();
        void this.refreshLogTargetHint();

        const syncedTargets: string[] = [];
        if (res.zoteroSynced) syncedTargets.push(`Zotero「${res.zoteroNoteTitle || "日志"}」`);
        if (res.obsidianSynced && res.obsidianPath) {
          syncedTargets.push(`Obsidian「${PathUtils.filename(res.obsidianPath)}」`);
        }
        if (res.warnings.length && !syncedTargets.length) {
          this.toast(`已加入时间线（${res.warnings.join("；")}）`);
        } else if (res.warnings.length) {
          this.toast(`已加入时间线并同步至 ${syncedTargets.join("、")}（部分异常：${res.warnings.join("；")}）`);
        } else {
          this.toast(`已加入时间线并同步至 ${syncedTargets.join(" 与 ")}`);
        }
      } catch (error) {
        Zotero?.logError?.(error);
        this.toast(`添加日志失败：${String((error as Error)?.message || error)}`);
      } finally {
        submitBtn.disabled = false;
      }
    };

    submitBtn.addEventListener("click", () => void submit());
    textarea.addEventListener("keydown", (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        void submit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.logComposerOpen = false;
        card.hidden = true;
        this.logToggleBtn?.classList.remove("is-active");
      }
    });

    footer.append(tagsInput, colorWrap, targetHint, configTargetBtn, spacer, cancelBtn, submitBtn);
    card.append(textarea, footer);
    return card;
  }

  private async refreshLogTargetHint(): Promise<void> {
    if (!this.logTargetHintEl) return;
    const zNote = this.logStore.getConfiguredZoteroLogNote();
    const obPath = await this.logStore.getResolvedObsidianLogPath();
    const zLabel = zNote ? zNote.title : "Notes-Plus 日志（自动创建）";
    const obLabel = obPath ? PathUtils.filename(obPath) || obPath : "Log.md";
    this.logTargetHintEl.textContent = `Zotero: ${zLabel} · Obsidian: ${obLabel}`;
    this.logTargetHintEl.title = `Zotero 日志笔记：${zLabel}\nObsidian 日志路径：${obPath}`;
  }

  private async openLogTargetsModal(doc: Document): Promise<void> {
    const libraryID = Number(Zotero.Libraries?.userLibraryID ?? 1);
    const notes = await this.store.listStandaloneZoteroNotes(libraryID);
    const currentNoteID = Number(getRawPref("summary.logZoteroNoteID", 0)) || 0;
    const currentObsidianPath = String(getRawPref("summary.logObsidianPath", "") || "");

    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card np-log-target-modal");
    const h3 = el(doc, "h3");
    h3.textContent = "配置日志同步目标";

    const zLabel = el(doc, "div", "np-target-note-section-label");
    zLabel.textContent = "1. 本地 Zotero 独立日志笔记：";

    const zSelect = el(doc, "select");
    const autoOpt = el(doc, "option");
    autoOpt.value = "0";
    autoOpt.textContent = "自动使用 / 创建「Notes-Plus 日志」";
    zSelect.appendChild(autoOpt);
    for (const n of notes) {
      const opt = el(doc, "option");
      opt.value = String(n.itemID);
      opt.textContent = n.collections.length ? `${n.title}（${n.collections.join(" / ")}）` : n.title;
      if (n.itemID === currentNoteID) opt.selected = true;
      zSelect.appendChild(opt);
    }

    const createZWrap = el(doc, "div", "np-target-note-create");
    const newZTitle = el(doc, "input");
    newZTitle.type = "text";
    newZTitle.placeholder = "或输入新 Zotero 日志笔记标题…";
    const createZBtn = el(doc, "button");
    createZBtn.type = "button";
    createZBtn.textContent = "+ 新建笔记";
    createZBtn.addEventListener("click", async () => {
      const title = newZTitle.value.trim() || "Notes-Plus 日志";
      createZBtn.disabled = true;
      try {
        const note = new Zotero.Item("note");
        note.libraryID = libraryID;
        note.setNote(`<div data-schema-version="9"><h1>${title.replace(/</g, "&lt;")}</h1></div>`);
        note.setTags([{ tag: "Log" }]);
        await note.saveTx();
        const opt = el(doc, "option");
        opt.value = String(note.id);
        opt.textContent = title;
        opt.selected = true;
        zSelect.appendChild(opt);
        zSelect.value = String(note.id);
        newZTitle.value = "";
        this.toast(`已新建 Zotero 日志笔记「${title}」`);
      } catch (err) {
        Zotero?.logError?.(err);
        this.toast("新建日志笔记失败");
      } finally {
        createZBtn.disabled = false;
      }
    });
    createZWrap.append(newZTitle, createZBtn);

    const obLabel = el(doc, "div", "np-target-note-section-label");
    obLabel.textContent =
      "2. 本地 Obsidian 日志文件路径（支持 {{YYYYMMDD}} 如 20261127、{{date}} 如 2026-11-27、{{year}}/{{month}}）：";

    const obWrap = el(doc, "div", "np-target-note-create");
    const obInput = el(doc, "input");
    obInput.type = "text";
    obInput.value = currentObsidianPath;
    obInput.placeholder = "留空默认 <笔记根目录>/Log.md，或填如 logs/{{YYYYMMDD}}.md";

    const obPreview = el(doc, "div", "np-target-note-meta");
    obPreview.style.marginTop = "4px";
    obPreview.style.wordBreak = "break-all";
    let fallbackRoot = "";
    try {
      fallbackRoot = await this.mdStore.getNotesRootDir({ create: false });
    } catch {
      fallbackRoot = "";
    }
    const updateObPreview = () => {
      const resolved = resolveObsidianLogPath(obInput.value, fallbackRoot);
      obPreview.textContent = `今日实际写入路径：${resolved}`;
    };
    updateObPreview();
    obInput.addEventListener("input", updateObPreview);

    const obPickBtn = el(doc, "button");
    obPickBtn.type = "button";
    obPickBtn.textContent = "浏览…";
    obPickBtn.addEventListener("click", async () => {
      const picked = await this.logStore.pickObsidianLogFile(doc.defaultView);
      if (picked) {
        obInput.value = picked;
        updateObPreview();
      }
    });
    obWrap.append(obInput, obPickBtn);

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());

    const save = el(doc, "button", "np-btn-primary");
    save.type = "button";
    save.textContent = "保存目标";
    save.addEventListener("click", () => {
      setRawPref("summary.logZoteroNoteID", Number(zSelect.value) || 0);
      setRawPref("summary.logObsidianPath", obInput.value.trim());
      backdrop.remove();
      void this.refreshLogTargetHint();
      this.toast("日志同步目标已保存");
    });

    actions.append(cancel, save);
    card.append(h3, zLabel, zSelect, createZWrap, obLabel, obWrap, obPreview, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
  }

  private buildTypographyRow(doc: Document): HTMLElement {
    const row = el(doc, "div", "np-typography-row");

    const fontLabel = el(doc, "label");
    fontLabel.textContent = "注释字体";
    const fontSelect = el(doc, "select");
    const savedFont = String(getRawPref("summary.fontFamily", "system"));
    for (const f of SUMMARY_FONTS) {
      const opt = el(doc, "option");
      opt.value = f.id;
      opt.textContent = f.label;
      if (f.id === savedFont) opt.selected = true;
      fontSelect.appendChild(opt);
    }
    fontSelect.addEventListener("change", () => {
      setRawPref("summary.fontFamily", fontSelect.value);
      this.applyTypographyVars();
    });
    fontLabel.appendChild(fontSelect);

    const sizeLabel = el(doc, "label");
    sizeLabel.textContent = "字号";
    const sizeSelect = el(doc, "select");
    const savedSize = Number(getRawPref("summary.fontSize", 14)) || 14;
    for (let s = 9; s <= 26; s += 1) {
      const opt = el(doc, "option");
      opt.value = String(s);
      opt.textContent = `${s}px`;
      if (s === savedSize) opt.selected = true;
      sizeSelect.appendChild(opt);
    }
    sizeSelect.addEventListener("change", () => {
      setRawPref("summary.fontSize", Number(sizeSelect.value));
      this.applyTypographyVars();
    });
    sizeLabel.appendChild(sizeSelect);

    const pageSizeLabel = el(doc, "label");
    pageSizeLabel.textContent = "每页";
    const pageSizeSelect = el(doc, "select");
    for (const n of [20, 50, 100]) {
      const opt = el(doc, "option");
      opt.value = String(n);
      opt.textContent = `${n} 条`;
      if (n === this.pageSize) opt.selected = true;
      pageSizeSelect.appendChild(opt);
    }
    pageSizeSelect.addEventListener("change", () => {
      this.pageSize = Number(pageSizeSelect.value);
      setRawPref("summary.pageSize", this.pageSize);
      this.page = 1;
      this.renderList();
    });
    pageSizeLabel.appendChild(pageSizeSelect);

    const cardHeightLabel = el(doc, "label");
    cardHeightLabel.textContent = "多栏卡片高度";
    const cardHeightSelect = el(doc, "select");
    for (const h of [240, 320, 400, 480]) {
      const opt = el(doc, "option");
      opt.value = String(h);
      opt.textContent = `${h}px`;
      if (h === this.cardHeight) opt.selected = true;
      cardHeightSelect.appendChild(opt);
    }
    cardHeightSelect.addEventListener("change", () => {
      this.cardHeight = Number(cardHeightSelect.value) || 320;
      setRawPref("summary.cardHeight", this.cardHeight);
      this.applyTypographyVars();
      if (this.columns > 1) this.renderList();
    });
    cardHeightLabel.appendChild(cardHeightSelect);

    const hideFiltersLabel = el(doc, "label", "np-toggle-option");
    hideFiltersLabel.title = "隐藏搜索栏下方的快捷筛选/排序行（标签、文献、合集、作者、日期、排序、日期分组）";
    const hideFiltersCheckbox = el(doc, "input");
    hideFiltersCheckbox.type = "checkbox";
    hideFiltersCheckbox.checked = this.iconFiltersHidden;
    hideFiltersCheckbox.addEventListener("change", () => {
      this.iconFiltersHidden = hideFiltersCheckbox.checked;
      setRawPref("summary.iconFiltersHidden", this.iconFiltersHidden);
      if (this.iconFiltersEl) this.iconFiltersEl.hidden = this.iconFiltersHidden;
    });
    hideFiltersLabel.append(hideFiltersCheckbox, doc.createTextNode("隐藏快捷筛选行"));

    row.append(fontLabel, sizeLabel, pageSizeLabel, cardHeightLabel, hideFiltersLabel);
    return row;
  }

  private applyColumnsClass(): void {
    if (!this.listEl) return;
    this.listEl.classList.remove("np-cols-1", "np-cols-2", "np-cols-3", "np-cols-4");
    this.listEl.classList.add(`np-cols-${this.columns}`);
    this.listEl.style.width = "100%";
    this.listEl.style.boxSizing = "border-box";
    if (this.columns <= 1) {
      this.listEl.style.display = "block";
      this.listEl.style.gridTemplateColumns = "";
      this.listEl.style.gap = "";
      this.listEl.style.alignItems = "";
      this.listEl.style.alignContent = "";
    } else {
      this.listEl.style.display = "grid";
      this.listEl.style.gridTemplateColumns = `repeat(${this.columns}, minmax(0, 1fr))`;
      this.listEl.style.gap = "12px";
      this.listEl.style.alignItems = "start";
      this.listEl.style.alignContent = "start";
    }
    if (this.columnsSelect && Number(this.columnsSelect.value) !== this.columns) {
      this.columnsSelect.value = String(this.columns);
    }
  }

  private applyTypographyVars(): void {
    if (!this.rootEl) return;
    const fontId = String(getRawPref("summary.fontFamily", "system"));
    const fontSize = Math.max(9, Math.min(26, Number(getRawPref("summary.fontSize", 14)) || 14));
    const stack = resolveFontStack(fontId);
    this.rootEl.style.setProperty("--np-font", stack);
    this.rootEl.style.setProperty("--np-body-font", stack);
    this.rootEl.style.setProperty("--np-size", `${fontSize}px`);
    this.rootEl.style.setProperty("--np-card-height", `${this.cardHeight}px`);
  }

  private async loadRecords(): Promise<void> {
    if (this.loading || !this.rootEl) return;
    this.loading = true;
    if (this.refreshBtn) this.refreshBtn.disabled = true;
    if (this.listEl && !this.records.length) {
      const doc = this.rootEl.ownerDocument!;
      this.listEl.replaceChildren();
      const loadingEl = el(doc, "div", "np-notes-empty");
      loadingEl.textContent = "正在加载文献库笔记与批注…";
      this.listEl.appendChild(loadingEl);
    }
    try {
      const userLibID = Number(Zotero.Libraries?.userLibraryID ?? 1);
      let libraryID = userLibID;
      try {
        const selectedLibID = Zotero.getActiveZoteroPane?.()?.getSelectedLibraryID?.();
        const lib = selectedLibID ? Zotero.Libraries?.get?.(selectedLibID) : null;
        if (lib && lib.libraryType !== "feed") {
          libraryID = Number(selectedLibID);
        }
      } catch {
        libraryID = userLibID;
      }

      this.collections = this.store.listLibraryCollections(libraryID);
      let loaded = await this.store.listAllSummaryRecords({ libraryID });
      if (!loaded.length && libraryID !== userLibID) {
        libraryID = userLibID;
        this.collections = this.store.listLibraryCollections(libraryID);
        loaded = await this.store.listAllSummaryRecords({ libraryID });
      }
      const logEntries = await this.logStore.listLogs();
      const logRecords = logEntries.map((entry) => logEntryToSummaryRecord(entry, libraryID));

      let easyReadRecords: SummaryRecord[] = [];
      if (Boolean(getRawPref("summary.includeEasyRead", true))) {
        try {
          easyReadRecords = await this.easyReadStore.listSummaryRecords({
            libraryID,
            includeDiscussions: Boolean(getRawPref("summary.easyReadIncludeDiscussions", true)),
          });
        } catch (erErr) {
          Zotero?.logError?.(erErr);
        }
      }

      this.records = [...logRecords, ...loaded, ...easyReadRecords];
      this.activeLibraryID = libraryID;
      this.updateRepairBanner();
      this.renderFilters();
      this.renderList();
    } catch (error) {
      Zotero?.logError?.(error);
      const msg = error instanceof Error ? error.message : String(error);
      if (this.listEl && this.rootEl) {
        const doc = this.rootEl.ownerDocument!;
        this.listEl.replaceChildren();
        const errEl = el(doc, "div", "np-notes-empty");
        errEl.textContent = `加载笔记失败：${msg}`;
        this.listEl.appendChild(errEl);
      }
      this.toast(`刷新笔记汇总失败：${msg}`);
    } finally {
      this.loading = false;
      if (this.refreshBtn) this.refreshBtn.disabled = false;
    }
  }

  private updateRepairBanner(): void {
    if (!this.repairBannerEl || !this.repairBannerTextEl) return;
    const count = this.records.filter((r) => r.commentGarbled).length;
    this.repairBannerEl.hidden = count <= 0;
    if (count > 0) {
      this.repairBannerTextEl.textContent = `检测到 ${count} 条 PDF 批注因编码异常显示为乱码，已在 Notes-Plus 中自动解码；写回时会同时去除【译】标记。`;
    }
  }

  private async repairGarbledComments(): Promise<void> {
    if (this.repairingComments) return;
    if (!this.records.some((r) => r.commentGarbled)) return;
    const btn = this.repairBannerBtn;
    this.repairingComments = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "修复中…";
    }
    try {
      const res = await this.store.repairGarbledAnnotationComments({
        libraryID: this.activeLibraryID,
      });
      if (res.fixed || res.failed) {
        const parts = [`已修复并写回 ${res.fixed} 条批注`];
        if (res.failed) parts.push(`${res.failed} 条修复失败`);
        this.toast(parts.join("，"));
      } else {
        this.toast("没有需要写回修复的批注");
      }
      await this.loadRecords();
    } catch (error) {
      Zotero?.logError?.(error);
      this.toast(`写回修复失败：${String((error as Error)?.message || error)}`);
    } finally {
      this.repairingComments = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "一键写回修复";
      }
    }
  }

  private renderFilters(): void {
    if (!this.rootEl || !this.iconFiltersEl || !this.chipsRowEl) return;
    const doc = this.rootEl.ownerDocument!;
    const facets = computeFacets(this.records);

    // Scope badge when filtered to a single book
    if (this.scopeBadgeEl) {
      if (this.filter.parentItemKey) {
        const book = facets.books.find((b) => b.key === this.filter.parentItemKey);
        this.scopeBadgeEl.hidden = false;
        this.scopeBadgeEl.textContent = "";
        const span = el(doc, "span");
        span.textContent = `当前文献：${book?.title || "指定文献"}`;
        const clear = el(doc, "button");
        clear.type = "button";
        clear.textContent = "×";
        clear.title = "返回全库视图";
        clear.addEventListener("click", () => {
          this.filter.parentItemKey = "";
          this.page = 1;
          this.renderFilters();
          this.renderList();
        });
        this.scopeBadgeEl.append(span, clear);
      } else {
        this.scopeBadgeEl.hidden = true;
      }
    }

    // Icon Quick Filters Row
    this.iconFiltersEl.replaceChildren();

    const makeSelectGroup = (
      iconText: string,
      options: Array<{ value: string; label: string }>,
      currentValue: string,
      onChange: (value: string) => void,
    ) => {
      const wrap = el(
        doc,
        "div",
        `np-filter-select-wrap${currentValue ? " is-active" : ""}`,
      );
      const ic = el(doc, "span");
      ic.textContent = iconText;
      const select = el(doc, "select");
      for (const opt of options) {
        const o = el(doc, "option");
        o.value = opt.value;
        o.textContent = opt.label;
        if (opt.value === currentValue) o.selected = true;
        select.appendChild(o);
      }
      select.addEventListener("change", () => {
        onChange(select.value);
        this.page = 1;
        this.renderFilters();
        this.renderList();
      });
      wrap.append(ic, select);
      return wrap;
    };

    // Tag filter
    this.iconFiltersEl.appendChild(
      makeSelectGroup(
        "🏷",
        [
          { value: "", label: "全部标签" },
          ...facets.tags.map((t) => ({ value: t, label: `#${t}` })),
        ],
        this.filter.tag,
        (v) => {
          this.filter.tag = v;
        },
      ),
    );

    // Book / Document filter
    this.iconFiltersEl.appendChild(
      makeSelectGroup(
        "📖",
        [
          { value: "", label: `全部文献 (${facets.books.length})` },
          ...facets.books.map((b) => ({ value: b.key, label: `${b.title} (${b.count})` })),
        ],
        this.filter.parentItemKey,
        (v) => {
          this.filter.parentItemKey = v;
        },
      ),
    );

    // Collection filter (Zotero-native!)
    if (this.collections.length) {
      this.iconFiltersEl.appendChild(
        makeSelectGroup(
          "📁",
          [
            { value: "", label: "全部合集" },
            ...this.collections.map((c) => ({
              value: c.key,
              label: `${"　".repeat(c.depth)}${c.name}`,
            })),
          ],
          this.filter.collectionKey,
          (v) => {
            this.filter.collectionKey = v;
          },
        ),
      );
    }

    // Author filter
    this.iconFiltersEl.appendChild(
      makeSelectGroup(
        "👤",
        [
          { value: "", label: "全部作者" },
          ...facets.authors.map((a) => ({ value: a, label: a })),
          ...(facets.hasUnknownAuthor ? [{ value: "__unknown__", label: "未知作者" }] : []),
        ],
        this.filter.author,
        (v) => {
          this.filter.author = v;
        },
      ),
    );

    // Date filter
    this.iconFiltersEl.appendChild(
      makeSelectGroup(
        "📅",
        [
          { value: "", label: "全部日期" },
          { value: "today", label: "今天" },
          { value: "week", label: "近 7 天" },
          { value: "month", label: "近 30 天" },
          { value: "custom", label: "自定义日期" },
        ],
        this.filter.dateMode,
        (v) => {
          this.filter.dateMode = v as DateFilterMode;
          if (v !== "custom") {
            this.filter.dateFrom = "";
            this.filter.dateTo = "";
          }
        },
      ),
    );

    if (this.filter.dateMode === "custom") {
      const rangeBox = el(doc, "div", "np-date-range");
      const fromInput = el(doc, "input");
      fromInput.type = "date";
      fromInput.value = this.filter.dateFrom;
      fromInput.addEventListener("change", () => {
        this.filter.dateFrom = fromInput.value;
        this.page = 1;
        this.renderList();
      });
      const sep = el(doc, "span");
      sep.textContent = "~";
      const toInput = el(doc, "input");
      toInput.type = "date";
      toInput.value = this.filter.dateTo;
      toInput.addEventListener("change", () => {
        this.filter.dateTo = toInput.value;
        this.page = 1;
        this.renderList();
      });
      rangeBox.append(fromInput, sep, toInput);
      this.iconFiltersEl.appendChild(rangeBox);
    }

    // Sort selector
    this.iconFiltersEl.appendChild(
      makeSelectGroup(
        "⇅",
        [
          { value: "modified-desc", label: "按最近修改" },
          { value: "added-desc", label: "按创建时间" },
          { value: "book-page-asc", label: "按文献与页码" },
        ],
        this.filter.sortMode,
        (v) => {
          this.filter.sortMode = v as SortMode;
          this.filter.groupByDate = v !== "book-page-asc";
        },
      ),
    );

    // Date-grouping toggle chip (default ON; automatically restored on "清除所有筛选")
    const groupBtn = el(
      doc,
      "button",
      `np-chip${this.filter.groupByDate && this.filter.sortMode !== "book-page-asc" ? " is-active" : ""}`,
    );
    groupBtn.type = "button";
    groupBtn.title = "按日期分组倒序显示（清除筛选后自动恢复默认）";
    groupBtn.textContent = "按日期分组";
    groupBtn.addEventListener("click", () => {
      if (this.filter.sortMode === "book-page-asc") {
        this.filter.sortMode = "modified-desc";
        this.filter.groupByDate = true;
      } else {
        this.filter.groupByDate = !this.filter.groupByDate;
      }
      this.page = 1;
      this.renderFilters();
      this.renderList();
    });
    this.iconFiltersEl.appendChild(groupBtn);

    // Collapsible Format Chips + Annotation Types + Colors
    this.chipsRowEl.replaceChildren();
    const addChip = (
      label: string,
      count: number | null,
      active: boolean,
      onClick: () => void,
    ) => {
      const btn = el(doc, "button", `np-chip${active ? " is-active" : ""}`);
      btn.type = "button";
      const lbl = el(doc, "span");
      lbl.textContent = label;
      btn.appendChild(lbl);
      if (count !== null) {
        const cnt = el(doc, "span", "np-chip-count");
        cnt.textContent = String(count);
        btn.appendChild(cnt);
      }
      btn.addEventListener("click", () => {
        onClick();
        this.page = 1;
        this.renderFilters();
        this.renderList();
      });
      this.chipsRowEl!.appendChild(btn);
    };

    const isAllQuick =
      !this.filter.format &&
      !this.filter.annotationType &&
      !this.filter.onlyWithComment &&
      this.filter.color === "all";

    addChip("全部", this.records.length, isAllQuick, () => {
      this.filter.format = "";
      this.filter.annotationType = "";
      this.filter.onlyWithComment = false;
      this.filter.color = "all";
    });

    for (const fmt of ["PDF", "EPUB", "SNAPSHOT", "EASYREAD"] as SourceFormat[]) {
      const count = facets.formatCounts.get(fmt) || 0;
      if (!count) continue;
      const label = fmt === "EASYREAD" ? "EasyRead" : fmt;
      addChip(label, count, this.filter.format === fmt, () => {
        this.filter.format = this.filter.format === fmt ? "" : fmt;
      });
    }

    // Annotation type chips (including EasyRead whole-paper notes & timeline Log entries)
    for (const kind of [...ALL_ANNOTATION_TYPES, "zotero-note" as const, "log" as const]) {
      const cnt = this.records.filter((r) => r.annotationType === kind).length;
      if (!cnt) continue;
      addChip(ANNOTATION_TYPE_LABELS[kind], cnt, this.filter.annotationType === kind, () => {
        this.filter.annotationType = this.filter.annotationType === kind ? "" : kind;
      });
    }

    // Only with comment toggle chip
    const withCommentCount = this.records.filter((r) => r.comment.trim().length > 0).length;
    addChip("仅含批注", withCommentCount, this.filter.onlyWithComment, () => {
      this.filter.onlyWithComment = !this.filter.onlyWithComment;
    });

    // Color Swatches
    const colorWrap = el(doc, "div", "np-color-filters");
    for (const hex of facets.colors) {
      const btn = el(
        doc,
        "button",
        `np-color-dot-btn${this.filter.color === hex ? " is-active" : ""}`,
      );
      btn.type = "button";
      btn.title = getColorLabel(hex);
      btn.style.setProperty("--np-swatch-color", hex);
      btn.addEventListener("click", () => {
        this.filter.color = this.filter.color === hex ? "all" : hex;
        this.page = 1;
        this.renderFilters();
        this.renderList();
      });
      colorWrap.appendChild(btn);
    }
    this.chipsRowEl.appendChild(colorWrap);
  }

  private renderList(): void {
    if (!this.rootEl || !this.listEl || !this.paginationEl) return;
    const doc = this.rootEl.ownerDocument!;

    const matches = filterAndSortRecords(this.records, this.filter, this.pinnedKeys);
    this.currentMatches = matches;

    if (this.countEl) {
      this.countEl.textContent = `共 ${matches.length} 条${matches.length !== this.records.length ? `（总计 ${this.records.length} 条）` : ""}`;
    }
    if (this.exportFilteredBtn) {
      this.exportFilteredBtn.disabled = matches.length === 0;
      const exportTip = matches.length ? `导出筛选（${matches.length} 条）` : "导出筛选";
      this.exportFilteredBtn.textContent = "⇩";
      this.exportFilteredBtn.setAttribute("data-tip", exportTip);
      this.exportFilteredBtn.setAttribute("aria-label", exportTip);
    }

    const { slice, page, totalPages } = paginate(matches, this.page, this.pageSize);
    this.page = page;

    this.applyColumnsClass();
    this.listEl.replaceChildren();
    if (!slice.length) {
      const empty = el(doc, "div", "np-notes-empty");
      empty.textContent = this.records.length
        ? "没有符合当前筛选条件的注释卡片"
        : "当前文献库暂无 PDF/EPUB 注释卡片";
      this.listEl.appendChild(empty);
    } else if (this.filter.groupByDate && this.filter.sortMode !== "book-page-asc") {
      const groups = groupRecordsByDate(slice, this.pinnedKeys, this.filter.sortMode);
      for (const group of groups) {
        const header = el(doc, "div", "np-date-group-header");
        if (this.columns > 1) {
          header.style.gridColumn = "1 / -1";
        }
        const titleSpan = el(doc, "span", "np-date-group-title");
        titleSpan.textContent = group.label;
        const countSpan = el(doc, "span", "np-date-group-count");
        countSpan.textContent = `${group.records.length} 条`;
        header.append(titleSpan, countSpan);
        this.listEl.appendChild(header);

        for (const record of group.records) {
          this.listEl.appendChild(this.renderRow(doc, record));
        }
      }
    } else {
      for (const record of slice) {
        this.listEl.appendChild(this.renderRow(doc, record));
      }
    }

    this.renderSelectionBar();
    this.renderPagination(doc, page, totalPages);
  }

  private renderRow(doc: Document, record: SummaryRecord): HTMLElement {
    const isPinned = this.pinnedKeys.has(record.uid);
    const row = el(doc, "div", `np-note-item${isPinned ? " is-pinned" : ""}`);
    if (/^#[0-9a-f]{6}$/i.test(record.color)) {
      row.style.setProperty(
        "--np-excerpt-color",
        `color-mix(in srgb, ${record.color} 58%, var(--np-text) 42%)`,
      );
    }

    // Checkbox (supports Shift range selection!)
    const check = el(doc, "input", "np-note-checkbox");
    check.type = "checkbox";
    check.checked = this.selectedUids.has(record.uid);
    check.addEventListener("click", (ev: MouseEvent) => {
      const idx = this.currentMatches.findIndex((r) => r.uid === record.uid);
      const anchor = this.currentMatches.findIndex((r) => r.uid === this.lastSelectedUid);
      const range =
        ev.shiftKey && anchor >= 0 && idx >= 0
          ? this.currentMatches.slice(Math.min(anchor, idx), Math.max(anchor, idx) + 1)
          : [record];
      for (const item of range) {
        if (check.checked) this.selectedUids.add(item.uid);
        else this.selectedUids.delete(item.uid);
      }
      this.lastSelectedUid = record.uid;
      this.renderSelectionBar();
      if (range.length > 1) this.renderList();
    });

    const body = el(doc, "div", "np-note-body");
    const content = el(doc, "div", "np-note-content");

    // Leading HH:mm timestamp in front of each note
    const displayTs = getRecordDisplayTimestamp(record, this.filter.sortMode);
    const timeBadge = el(doc, "span", "np-note-time");
    timeBadge.textContent = formatTimeHHmm(displayTs);
    if (displayTs) {
      try {
        timeBadge.title = new Date(displayTs).toLocaleString("zh-CN", { hour12: false });
      } catch {
        // ignore
      }
    }

    // In multi-column mode, enforce uniform card height with scrollable inner body
    if (this.columns > 1) {
      row.style.height = `${this.cardHeight}px`;
      row.style.overflow = "hidden";
      row.style.alignItems = "stretch";
      body.style.display = "flex";
      body.style.flexDirection = "column";
      body.style.height = "100%";
      body.style.minHeight = "0";
      body.style.overflow = "hidden";
      content.style.flex = "1 1 auto";
      content.style.minHeight = "0";
      content.style.overflowY = "auto";
      content.style.paddingRight = "4px";
    }

    const mdOptions = {
      onCopyCode: (code: string) => {
        const ok = copyTextToClipboard(code);
        this.toast(ok ? "代码已复制" : "复制失败");
        return ok;
      },
      onImageClick: (src: string, alt: string) => this.openImageLightbox(doc, src, alt),
    };

    // Cached screenshot thumbnail preview (supports BOTH area screenshots & ink/line annotations!)
    let hasVisualPreview = false;
    const appendInkSvgFallback = () => {
      if (record.annotationType !== "ink" || !record.inkPaths?.length) return false;
      const svgMarkup = renderInkPathsToSvg(record.inkPaths, record.color);
      if (!svgMarkup) return false;
      const svgWrap = el(doc, "div", "np-ink-fallback-wrap");
      const win = doc.defaultView as unknown as { DOMParser?: typeof DOMParser } | null;
      if (win?.DOMParser) {
        const parsed = new win.DOMParser().parseFromString(svgMarkup, "image/svg+xml");
        const svgNode = parsed.documentElement;
        if (svgNode && svgNode.tagName.toLowerCase() === "svg") {
          svgWrap.appendChild(doc.importNode(svgNode, true));
          content.appendChild(svgWrap);
          return true;
        }
      }
      return false;
    };

    if (record.imagePath) {
      const imgWrap = el(doc, "div", "np-note-image");
      const img = el(doc, "img");
      const imgSrc = record.imagePath.startsWith("file://")
        ? record.imagePath
        : `file://${record.imagePath}`;
      const altText = record.annotationType === "ink" ? "墨迹/直线标注预览" : "区域截图";
      img.src = imgSrc;
      img.alt = altText;
      img.style.cursor = "zoom-in";
      img.addEventListener("click", () => this.openImageLightbox(doc, imgSrc, altText));
      img.addEventListener("error", () => {
        imgWrap.remove();
        appendInkSvgFallback();
      });
      imgWrap.appendChild(img);
      content.appendChild(imgWrap);
      hasVisualPreview = true;
    } else if (appendInkSvgFallback()) {
      hasVisualPreview = true;
    }

    // Excerpt text (supports Markdown & safe HTML rendering; cleanly handles empty-text annotations)
    const hasExcerptText = record.text.trim().length > 0;
    const isCommentPrimary =
      (record.annotationType === "note" ||
        record.annotationType === "text" ||
        record.annotationType === "zotero-note") &&
      !hasExcerptText &&
      record.comment.trim().length > 0;

    // In single-column mode, place [HH:mm] + excerpt side-by-side on the top header row
    // so the comment block's left vertical guide aligns directly with the timestamp (Obsidian style).
    const headerRow = this.columns === 1 ? el(doc, "div", "np-note-header") : null;
    if (headerRow) {
      headerRow.appendChild(timeBadge);
    }

    if (!isCommentPrimary) {
      const excerptEl = el(
        doc,
        "div",
        `np-note-excerpt np-md${hasExcerptText ? "" : " is-placeholder"}`,
      );
      excerptEl.tabIndex = 0;
      excerptEl.title = record.readOnly ? "只读" : "双击或按 Enter 编辑摘录";
      const enableMd = Boolean(getRawPref("annotation.markdownPreview", true));
      if (hasExcerptText && enableMd && hasMarkdownSyntax(record.text)) {
        renderMarkdownInto(excerptEl, record.text, true, mdOptions);
      } else if (hasExcerptText) {
        excerptEl.textContent = record.text;
      } else if (hasVisualPreview) {
        excerptEl.textContent = record.readOnly ? "" : "双击补充摘录文字…";
      } else {
        const typeLabel =
          ANNOTATION_TYPE_LABELS[record.annotationType] || record.annotationType;
        excerptEl.textContent = record.readOnly
          ? `[${typeLabel} · 无摘录文字]`
          : `[${typeLabel} · 无摘录文字，双击补充…]`;
      }
      if (!record.readOnly && record.annotationType !== "zotero-note") {
        const openTextEditor = () => this.openInlineEditor(doc, excerptEl, record, "text");
        excerptEl.addEventListener("dblclick", openTextEditor);
        excerptEl.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") {
            e.preventDefault();
            openTextEditor();
          }
        });
      }
      if (headerRow) {
        if (excerptEl.textContent || excerptEl.childNodes.length) {
          headerRow.appendChild(excerptEl);
        }
        content.prepend(headerRow);
      } else if (excerptEl.textContent || excerptEl.childNodes.length) {
        content.appendChild(excerptEl);
      }
    } else if (headerRow) {
      const titleFallback = el(doc, "div", "np-note-excerpt is-note-heading");
      titleFallback.textContent =
        record.format === "EASYREAD" && record.annotationType === "zotero-note"
          ? "整篇笔记"
          : ANNOTATION_TYPE_LABELS[record.annotationType] || record.annotationType;
      headerRow.appendChild(titleFallback);
      content.prepend(headerRow);
    }

    // Comment block (full Markdown + safe HTML rendered with Obsidian-style left vertical guide)
    const enableMdForComment = Boolean(getRawPref("annotation.markdownPreview", true));
    const hasCommentText = record.comment.trim().length > 0;
    if (hasCommentText || !record.readOnly) {
      const commentEl = el(
        doc,
        "div",
        `np-note-comment np-md${hasCommentText ? "" : " is-empty"}`,
      );
      commentEl.tabIndex = 0;
      commentEl.title = record.readOnly ? "只读" : "双击或按 Enter 编辑批注";
      if (hasCommentText) {
        renderMarkdownInto(commentEl, record.comment, enableMdForComment, mdOptions);
      } else {
        commentEl.textContent = "双击添加批注…";
      }
      if (!record.readOnly) {
        const openCommentEditor = () => this.openInlineEditor(doc, commentEl, record, "comment");
        commentEl.addEventListener("dblclick", openCommentEditor);
        commentEl.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") {
            e.preventDefault();
            openCommentEditor();
          }
        });
      }
      content.appendChild(commentEl);
    }

    // Footer: subtle tags on left + right-aligned color dot, source link, and crisp icon actions
    const footer = el(doc, "div", "np-note-footer");

    if (record.tags.length) {
      const tagRow = el(doc, "div", "np-note-tags");
      for (const tag of record.tags) {
        const chip = el(doc, "span", "np-note-tag");
        chip.textContent = `#${tag}`;
        chip.style.cursor = "pointer";
        chip.title = `按标签 #${tag} 筛选`;
        chip.addEventListener("click", () => {
          this.filter.tag = this.filter.tag === tag ? "" : tag;
          this.page = 1;
          this.renderFilters();
          this.renderList();
        });
        tagRow.appendChild(chip);
      }
      footer.appendChild(tagRow);
    }

    const footerRight = el(doc, "div", "np-note-footer-right");

    const colorDot = el(doc, "button", "np-item-color-dot");
    colorDot.type = "button";
    colorDot.style.background = normalizeHexColor(record.color);
    colorDot.title =
      !record.readOnly && record.annotationType !== "zotero-note"
        ? `颜色：${getColorLabel(record.color)}（点击更换）`
        : `颜色：${getColorLabel(record.color)}`;
    if (!record.readOnly && record.annotationType !== "zotero-note") {
      colorDot.addEventListener("click", () => this.openColorModal(doc, [record]));
    }

    const isEasyRead = record.format === "EASYREAD";
    const showTypeBadge = isEasyRead || record.annotationType !== "highlight";
    const typeBadge = showTypeBadge
      ? el(doc, "span", `np-item-type-badge${isEasyRead ? " is-easyread" : ""}`)
      : null;
    if (typeBadge) {
      const baseTypeLabel = ANNOTATION_TYPE_LABELS[record.annotationType] || record.annotationType;
      typeBadge.textContent = isEasyRead ? `EasyRead` : baseTypeLabel;
      if (isEasyRead) {
        typeBadge.title = `EasyRead · ${baseTypeLabel}`;
      }
    }

    const fullMetaTip = [
      record.parentTitle + (record.pageLabel ? ` · p.${record.pageLabel}` : ""),
      record.authorDisplay,
      formatRecordDate(record.dateModified || record.dateAdded),
    ]
      .filter(Boolean)
      .join(" · ");

    const sourceLink = el(doc, "a", "np-item-source-link");
    sourceLink.href = "#";
    sourceLink.textContent = `${record.parentTitle}${record.pageLabel ? ` · p.${record.pageLabel}` : ""}`;
    sourceLink.title = isEasyRead
      ? `在 EasyRead 中跳转到：${fullMetaTip}`
      : `跳转到：${fullMetaTip}`;
    sourceLink.addEventListener("click", (e: MouseEvent) => {
      e.preventDefault();
      if (isEasyRead) {
        void this.easyReadStore.openRecord(record);
      } else {
        void this.store.openRecord(record);
      }
    });

    const actions = el(doc, "div", "np-item-actions");
    const addAction = (
      icon: CardActionIcon,
      label: string,
      title: string,
      onClick: () => void,
      options: { danger?: boolean; active?: boolean } = {},
    ) => {
      const cls = [
        "np-item-action-btn",
        options.danger ? "is-danger" : "",
        options.active ? "is-active" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const btn = el(doc, "button", cls);
      btn.type = "button";
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.appendChild(createActionSvg(doc, icon));
      const textSpan = el(doc, "span", "np-item-action-label");
      textSpan.textContent = label;
      btn.appendChild(textSpan);
      btn.addEventListener("click", onClick);
      actions.appendChild(btn);
    };

    if (!record.readOnly) {
      addAction("tag", "标签", "编辑标签", () => this.openTagsModal(doc, [record]));
      if (record.text.trim()) {
        addAction("despace", "去空格", "去除摘录中的多余空格与软换行", () => {
          void this.removeSpacesForRecords([record]);
        });
      }
      const neighbors = this.findAdjacentSameDocRecords(record);
      if (neighbors.prev || neighbors.next) {
        addAction("merge", "合并", "上下条合并（与同文献上一条或下一条标注合并）", () => {
          this.openAdjacentMergeModal(doc, record, neighbors.prev, neighbors.next);
        });
      }
    }
    addAction("note", "笔记", "汇总导出到指定独立笔记", () => {
      void this.openTargetNoteModal(doc, [record]);
    });
    addAction("md", "MD", "追加到本地 .md 笔记", () => {
      void this.openTargetMdModal(doc, [record]);
    });
    if (this.excalidrawTab) {
      addAction("excalidraw", "白板", "加入 Excalidraw 白板（Obsidian projects/Mindmaps）", () => {
        void this.excalidrawTab?.openTargetExcalidrawModal(doc, this.rootEl, [record], {
          onToast: (msg) => this.toast(msg),
        });
      });
    }
    if (record.text.trim() || record.comment.trim() || record.imagePath) {
      addAction("translate", "AI翻译", "使用侧边 AI 弹窗学术翻译该条笔记（含截图识别）", () => {
        void this.translateRecordsInDrawer([record]);
      });
    }
    addAction("ai", "AI", "加入笔记汇总侧边 AI 弹窗对话", () => {
      this.openRecordsInAiDrawer([record]);
    });
    if (this.onOpenMemoryForRecord) {
      addAction("memory", "记忆", "打开研究记忆卡片并引用该条笔记迭代认知", () => {
        this.onOpenMemoryForRecord?.(record);
      });
    }
    addAction("copy", "复制", "复制完整 Markdown", () => {
      const ok = copyTextToClipboard(formatSingleRecordMarkdown(record));
      this.toast(ok ? "已复制 Markdown 摘录与批注" : "复制失败");
    });
    addAction(
      "pin",
      isPinned ? "已置顶" : "置顶",
      isPinned ? "取消置顶" : "置顶该摘录",
      () => {
        if (this.pinnedKeys.has(record.uid)) this.pinnedKeys.delete(record.uid);
        else this.pinnedKeys.add(record.uid);
        savePinnedKeys(this.pinnedKeys);
        this.renderList();
      },
      { active: isPinned },
    );
    if (!record.readOnly) {
      addAction(
        "trash",
        "删除",
        "移入回收站",
        () => {
          const win = doc.defaultView || Zotero.getMainWindow?.();
          const confirmed = win?.confirm?.(
            `确定要删除这条${ANNOTATION_TYPE_LABELS[record.annotationType]}吗？\n\n${record.text.slice(0, 120)}`,
          );
          if (!confirmed) return;
          void (async () => {
            const ok =
              record.annotationType === "log"
                ? await this.logStore.deleteLog(record.key)
                : await this.store.trashItem(record.itemID);
            if (!ok) {
              this.toast("删除失败");
              return;
            }
            this.records = this.records.filter((r) => r.uid !== record.uid);
            this.selectedUids.delete(record.uid);
            this.pinnedKeys.delete(record.uid);
            savePinnedKeys(this.pinnedKeys);
            this.renderFilters();
            this.renderList();
            this.toast(record.annotationType === "log" ? "已从时间线删除日志" : "已移入回收站");
          })();
        },
        { danger: true },
      );
    }

    footerRight.append(colorDot);
    if (typeBadge) footerRight.append(typeBadge);
    footerRight.append(sourceLink, actions);
    footer.append(footerRight);
    body.append(content, footer);
    if (this.columns > 1) {
      const cardTop = el(doc, "div", "np-note-card-top");
      cardTop.append(check, timeBadge);
      body.prepend(cardTop);
      row.append(body);
    } else {
      row.append(check, body);
    }
    return row;
  }

  private openInlineEditor(
    doc: Document,
    target: HTMLElement,
    record: SummaryRecord,
    field: "text" | "comment",
  ): void {
    if (target.querySelector(".np-note-inline-editor")) return;
    const box = el(doc, "div", "np-note-inline-editor");
    const textarea = el(doc, "textarea");
    textarea.value = record[field];
    textarea.placeholder = field === "text" ? "编辑摘录…" : "编辑批注（支持 Markdown）…";

    const btnRow = el(doc, "div", "np-note-inline-editor-actions");
    const saveBtn = el(doc, "button", "np-btn-primary");
    saveBtn.type = "button";
    saveBtn.textContent = "保存";
    const cancelBtn = el(doc, "button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";

    cancelBtn.addEventListener("click", () => box.remove());
    const submit = async () => {
      saveBtn.disabled = true;
      const val = textarea.value;
      const ok =
        record.annotationType === "log"
          ? field === "text"
            ? await this.logStore.updateLogText(record.key, val)
            : await this.logStore.updateLogComment(record.key, val)
          : field === "text"
            ? await this.store.saveText(record.itemID, val)
            : await this.store.saveComment(record.itemID, val);
      if (ok) {
        record[field] = val;
        if (field === "comment" && record.commentGarbled) {
          record.commentGarbled = false;
          this.updateRepairBanner();
        }
        record.dateModified = Date.now();
        this.renderList();
        this.toast("已保存");
      } else {
        saveBtn.disabled = false;
        this.toast("保存失败");
      }
    };
    saveBtn.addEventListener("click", () => void submit());
    textarea.addEventListener("keydown", (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void submit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        box.remove();
      }
    });

    btnRow.append(saveBtn, cancelBtn);
    box.append(textarea, btnRow);
    target.appendChild(box);
    textarea.focus();
  }

  private openRecordsInAiDrawer(targets: SummaryRecord[]): void {
    if (!targets.length) return;
    if (!this.aiDrawer) {
      this.toast("侧边 AI 弹窗尚未初始化");
      return;
    }
    this.aiDrawer.openWithRecords(targets);
  }

  private async translateRecordsInDrawer(targets: SummaryRecord[]): Promise<void> {
    const translatable = targets.filter(
      (r) => r.text.trim() || r.comment.trim() || Boolean(r.imagePath),
    );
    if (!translatable.length) {
      this.toast("所选笔记没有可翻译的文字或截图内容");
      return;
    }
    if (!this.aiDrawer) {
      this.toast("侧边 AI 弹窗尚未初始化");
      return;
    }
    await this.aiDrawer.translateRecords(translatable);
  }

  private async applyAiTextToRecordComment(
    record: SummaryRecord,
    aiText: string,
  ): Promise<boolean> {
    const clean = aiText.trim();
    if (!clean || record.readOnly) return false;
    const nextComment = record.comment.trim()
      ? `${record.comment.trim()}\n\n${clean}`
      : clean;
    const ok =
      record.annotationType === "log"
        ? await this.logStore.updateLogComment(record.key, nextComment)
        : await this.store.saveComment(record.itemID, nextComment);
    if (ok) {
      record.comment = nextComment;
      if (record.commentGarbled) {
        record.commentGarbled = false;
        this.updateRepairBanner();
      }
      record.dateModified = Date.now();
      this.renderList();
      this.toast("已将 AI 内容写入批注");
    } else {
      this.toast("写入批注失败");
    }
    return ok;
  }

  private async removeSpacesForRecords(targets: SummaryRecord[]): Promise<void> {
    const editable = targets.filter((r) => !r.readOnly && r.text.trim().length > 0);
    if (!editable.length) {
      this.toast("没有可清理空格的摘录文本");
      return;
    }

    let updated = 0;
    let failed = 0;
    for (const rec of editable) {
      const cleaned = removeExtraSpaces(rec.text);
      if (cleaned === rec.text) continue;
      const ok =
        rec.annotationType === "log"
          ? await this.logStore.updateLogText(rec.key, cleaned)
          : await this.store.saveText(rec.itemID, cleaned);
      if (ok) {
        rec.text = cleaned;
        rec.dateModified = Date.now();
        updated += 1;
      } else {
        failed += 1;
      }
    }

    if (updated > 0) {
      this.renderList();
      this.toast(
        failed > 0
          ? `已清理 ${updated} 条多余空格（${failed} 条保存失败）`
          : editable.length === 1
            ? "已去除摘录中的多余空格"
            : `已为 ${updated} 条摘录去除多余空格`,
      );
    } else if (failed > 0) {
      this.toast("去空格保存失败");
    } else {
      this.toast("摘录中无需清理多余空格");
    }
  }

  private selectedRecords(): SummaryRecord[] {
    return this.records.filter((r) => this.selectedUids.has(r.uid));
  }

  private renderSelectionBar(): void {
    if (!this.selectionBarEl || !this.rootEl) return;
    const doc = this.rootEl.ownerDocument!;
    const picked = this.selectedRecords();
    const count = picked.length;
    this.selectionBarEl.hidden = count === 0;
    if (count === 0) return;

    this.selectionBarEl.replaceChildren();

    const addBtn = (text: string, onClick: () => void) => {
      const btn = el(doc, "button");
      btn.type = "button";
      btn.textContent = text;
      btn.addEventListener("click", onClick);
      this.selectionBarEl!.appendChild(btn);
    };

    const allShownSelected =
      this.currentMatches.length > 0 &&
      this.currentMatches.every((r) => this.selectedUids.has(r.uid));

    addBtn(allShownSelected ? "取消全选" : `全选筛选结果 (${this.currentMatches.length})`, () => {
      if (allShownSelected) {
        this.selectedUids.clear();
        this.lastSelectedUid = "";
      } else {
        for (const r of this.currentMatches) this.selectedUids.add(r.uid);
      }
      this.renderList();
    });

    addBtn(`编辑标签 (${count})`, () => this.openTagsModal(doc, picked));
    addBtn(`更改颜色 (${count})`, () => this.openColorModal(doc, picked));
    const editableTextTargets = picked.filter((r) => !r.readOnly && r.text.trim().length > 0);
    if (editableTextTargets.length > 0) {
      addBtn(`去空格 (${editableTextTargets.length})`, () => {
        void this.removeSpacesForRecords(editableTextTargets);
      });
    }
    const editableContentTargets = picked.filter(
      (r) => !r.readOnly && (r.text.trim().length > 0 || r.comment.trim().length > 0),
    );
    if (editableContentTargets.length > 0) {
      addBtn(`正则替换 (${editableContentTargets.length})`, () => {
        this.openRegexReplaceModal(doc, editableContentTargets);
      });
    }
    const sameAttachmentEditable =
      picked.length >= 2 &&
      picked.every((r) => !r.readOnly && r.attachmentID !== undefined) &&
      new Set(picked.map((r) => r.attachmentID)).size === 1;
    if (sameAttachmentEditable) {
      addBtn(`合并选中标注 (${count})`, () => {
        void this.executeAnnotationMerge(picked);
      });
    }
    addBtn(`汇总导出到指定独立笔记 (${count})`, () => {
      void this.openTargetNoteModal(doc, picked);
    });
    addBtn(`追加到本地 .md (${count})`, () => {
      void this.openTargetMdModal(doc, picked);
    });
    if (this.excalidrawTab) {
      addBtn(`加入 Excalidraw (${count})`, () => {
        void this.excalidrawTab?.openTargetExcalidrawModal(doc, this.rootEl, picked, {
          onToast: (msg) => this.toast(msg),
        });
      });
    }
    addBtn(`AI 翻译 (${count})`, () => {
      void this.translateRecordsInDrawer(picked);
    });
    addBtn(`AI 对话 (${count})`, () => {
      this.openRecordsInAiDrawer(picked);
    });
    addBtn(`新建为独立笔记 (${count})`, () => {
      void this.openTargetNoteModal(doc, picked, { focusNewTitle: true });
    });
    addBtn(`导出选中 (${count})`, () => this.openExportModal(doc, picked, `选中笔记汇总 (${count} 条)`));
    addBtn(`复制 Markdown (${count})`, () => {
      const md = exportRecordsToMarkdown(picked, `选中笔记汇总 (${picked.length} 条)`);
      this.toast(copyTextToClipboard(md) ? `已复制 ${picked.length} 条 Markdown` : "复制失败");
    });
    addBtn("清空勾选", () => {
      this.selectedUids.clear();
      this.lastSelectedUid = "";
      this.renderList();
    });
  }

  private renderPagination(doc: Document, page: number, totalPages: number): void {
    if (!this.paginationEl) return;
    this.paginationEl.replaceChildren();

    const prev = el(doc, "button");
    prev.type = "button";
    prev.textContent = "上一页";
    prev.disabled = page <= 1;
    prev.addEventListener("click", () => {
      if (this.page > 1) {
        this.page -= 1;
        if (this.listEl) this.listEl.scrollTop = 0;
        this.renderList();
      }
    });

    const status = el(doc, "span");
    status.textContent = `第 ${page} / ${totalPages} 页`;

    const next = el(doc, "button");
    next.type = "button";
    next.textContent = "下一页";
    next.disabled = page >= totalPages;
    next.addEventListener("click", () => {
      if (this.page < totalPages) {
        this.page += 1;
        if (this.listEl) this.listEl.scrollTop = 0;
        this.renderList();
      }
    });

    this.paginationEl.append(prev, status, next);
  }

  private findAdjacentSameDocRecords(record: SummaryRecord): {
    prev: SummaryRecord | null;
    next: SummaryRecord | null;
  } {
    if (!record.attachmentID) return { prev: null, next: null };
    const sameDoc = this.currentMatches.filter(
      (r) => !r.readOnly && r.attachmentID === record.attachmentID,
    );
    const idx = sameDoc.findIndex((r) => r.uid === record.uid);
    if (idx < 0) return { prev: null, next: null };
    return {
      prev: idx > 0 ? sameDoc[idx - 1] : null,
      next: idx + 1 < sameDoc.length ? sameDoc[idx + 1] : null,
    };
  }

  private async executeAnnotationMerge(targets: SummaryRecord[]): Promise<void> {
    if (targets.length < 2) return;
    try {
      const merged = await this.store.mergeAnnotations(targets.map((t) => t.itemID));
      if (!merged) {
        this.toast("合并标注失败");
        return;
      }
      this.selectedUids.clear();
      this.lastSelectedUid = "";
      await this.loadRecords();
      this.toast(`已成功合并 ${targets.length} 条标注`);
    } catch (error) {
      Zotero?.logError?.(error);
      this.toast(`合并失败：${String((error as Error)?.message || error)}`);
    }
  }

  private openAdjacentMergeModal(
    doc: Document,
    current: SummaryRecord,
    prev: SummaryRecord | null,
    next: SummaryRecord | null,
  ): void {
    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent = "上下条合并标注";

    const desc = el(doc, "p");
    desc.style.cssText = "margin:0 0 10px;font-size:12.5px;color:var(--np-muted);";
    desc.textContent =
      "将当前标注与同文献相邻的上一条或下一条标注合并（合并原文、批注、标签及跨页/直线位置，并移入回收站多余条目）：";

    const listBox = el(doc, "div", "np-target-note-list");
    const snippet = (r: SummaryRecord) => {
      const main =
        r.text.trim() ||
        r.comment.trim() ||
        `[${ANNOTATION_TYPE_LABELS[r.annotationType] || r.annotationType}]`;
      return main.replace(/\s+/g, " ").slice(0, 96);
    };

    const addOption = (directionLabel: string, neighbor: SummaryRecord, order: [SummaryRecord, SummaryRecord]) => {
      const row = el(doc, "div", "np-target-note-row");
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      const titleEl = el(doc, "div", "np-target-note-title");
      titleEl.textContent = `${directionLabel}${neighbor.pageLabel ? ` · p.${neighbor.pageLabel}` : ""}`;
      const previewEl = el(doc, "div", "np-target-note-preview");
      previewEl.textContent = snippet(neighbor);
      row.append(titleEl, previewEl);

      const trigger = async () => {
        backdrop.remove();
        await this.executeAnnotationMerge(order);
      };
      row.addEventListener("click", () => void trigger());
      row.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          void trigger();
        }
      });
      listBox.appendChild(row);
    };

    if (prev) addOption("⬆ 与上一条合并", prev, [prev, current]);
    if (next) addOption("⬇ 与下一条合并", next, [current, next]);

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);

    card.append(h3, desc, listBox, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
  }

  private openRegexReplaceModal(doc: Document, targets: SummaryRecord[]): void {
    const editable = targets.filter((r) => !r.readOnly);
    if (!editable.length) {
      this.toast("没有可编辑的选中笔记");
      return;
    }

    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent = `批量正则替换（${editable.length} 条选中笔记）`;
    card.appendChild(h3);

    const desc = el(doc, "p", "np-regex-desc");
    desc.textContent =
      "使用 JavaScript 正则全局替换；替换为留空表示删除匹配文本。作用范围可同时包含批注与摘录。";
    card.appendChild(desc);

    const patternLabel = el(doc, "label", "np-regex-field-label");
    patternLabel.textContent = "查找（正则）";
    const patternInput = el(doc, "input", "np-regex-input");
    patternInput.type = "text";
    patternInput.placeholder = "例如：【\\s*译\\s*】";
    patternInput.spellcheck = false;
    card.append(patternLabel, patternInput);

    const replacementLabel = el(doc, "label", "np-regex-field-label");
    replacementLabel.textContent = "替换为";
    const replacementInput = el(doc, "input", "np-regex-input");
    replacementInput.type = "text";
    replacementInput.placeholder = "留空表示删除匹配内容";
    replacementInput.spellcheck = false;
    card.append(replacementLabel, replacementInput);

    const presetBtn = el(doc, "button", "np-regex-preset");
    presetBtn.type = "button";
    presetBtn.textContent = "示例：去除【译】";
    presetBtn.title = "填入匹配【译】和【 译】的正则表达式，并删除匹配文本";
    card.appendChild(presetBtn);

    const scopeRow = el(doc, "div", "np-regex-scope");
    const scopeTitle = el(doc, "span", "np-regex-scope-title");
    scopeTitle.textContent = "作用范围：";
    const commentCheck = el(doc, "input");
    commentCheck.type = "checkbox";
    commentCheck.checked = true;
    const commentLabel = el(doc, "label");
    commentLabel.append(commentCheck, doc.createTextNode("批注"));
    const textCheck = el(doc, "input");
    textCheck.type = "checkbox";
    textCheck.checked = true;
    const textLabel = el(doc, "label");
    textLabel.append(textCheck, doc.createTextNode("摘录"));
    scopeRow.append(scopeTitle, commentLabel, textLabel);
    card.appendChild(scopeRow);

    const preview = el(doc, "div", "np-regex-preview");
    card.appendChild(preview);

    const actions = el(doc, "div", "np-modal-actions");
    const cancelBtn = el(doc, "button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";
    const saveBtn = el(doc, "button", "np-btn-primary");
    saveBtn.type = "button";
    saveBtn.textContent = "执行替换";
    actions.append(cancelBtn, saveBtn);
    card.appendChild(actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);

    const updatePreview = (): boolean => {
      const pattern = patternInput.value;
      const replacement = replacementInput.value;
      if (!pattern) {
        preview.textContent = "输入查找正则后预览匹配数量";
        preview.classList.remove("is-error");
        saveBtn.disabled = true;
        return false;
      }
      if (!commentCheck.checked && !textCheck.checked) {
        preview.textContent = "请至少勾选一个作用范围";
        preview.classList.add("is-error");
        saveBtn.disabled = true;
        return false;
      }
      let records = 0;
      let fields = 0;
      for (const rec of editable) {
        let recordChanged = false;
        if (commentCheck.checked && rec.comment) {
          const res = applyRegexReplacement(rec.comment, pattern, replacement);
          if (!res.ok) {
            preview.textContent = `正则无效：${res.error}`;
            preview.classList.add("is-error");
            saveBtn.disabled = true;
            return false;
          }
          if (res.changed) {
            fields += 1;
            recordChanged = true;
          }
        }
        if (textCheck.checked && rec.text) {
          const res = applyRegexReplacement(rec.text, pattern, replacement);
          if (!res.ok) {
            preview.textContent = `正则无效：${res.error}`;
            preview.classList.add("is-error");
            saveBtn.disabled = true;
            return false;
          }
          if (res.changed) {
            fields += 1;
            recordChanged = true;
          }
        }
        if (recordChanged) records += 1;
      }
      preview.classList.remove("is-error");
      preview.textContent =
        fields > 0
          ? `将修改 ${records} 条笔记，共 ${fields} 处文字`
          : "没有匹配到可替换的文字";
      saveBtn.disabled = fields === 0;
      return fields > 0;
    };

    const submit = async () => {
      if (!updatePreview()) return;
      const pattern = patternInput.value;
      const replacement = replacementInput.value;
      const replaceComments = commentCheck.checked;
      const replaceText = textCheck.checked;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      let updatedFields = 0;
      let failedFields = 0;
      let anyCommentUpdated = false;
      let firstError = "";

      for (const rec of editable) {
        if (replaceComments && rec.comment) {
          const res = applyRegexReplacement(rec.comment, pattern, replacement);
          if (res.ok && res.changed) {
            let ok = false;
            try {
              ok =
                rec.annotationType === "log"
                  ? await this.logStore.updateLogComment(rec.key, res.text)
                  : await this.store.saveComment(rec.itemID, res.text);
            } catch (error) {
              firstError = firstError || String((error as Error)?.message || error);
            }
            if (ok) {
              rec.comment = res.text;
              if (rec.commentGarbled) rec.commentGarbled = false;
              rec.dateModified = Date.now();
              updatedFields += 1;
              anyCommentUpdated = true;
            } else {
              failedFields += 1;
            }
          }
        }
        if (replaceText && rec.text) {
          const res = applyRegexReplacement(rec.text, pattern, replacement);
          if (res.ok && res.changed) {
            let ok = false;
            try {
              ok =
                rec.annotationType === "log"
                  ? await this.logStore.updateLogText(rec.key, res.text)
                  : await this.store.saveText(rec.itemID, res.text);
            } catch (error) {
              firstError = firstError || String((error as Error)?.message || error);
            }
            if (ok) {
              rec.text = res.text;
              rec.dateModified = Date.now();
              updatedFields += 1;
            } else {
              failedFields += 1;
            }
          }
        }
      }

      backdrop.remove();
      if (anyCommentUpdated) this.updateRepairBanner();
      this.renderList();
      if (updatedFields > 0) {
        this.toast(
          failedFields > 0
            ? `已替换 ${updatedFields} 处文字（${failedFields} 处保存失败）`
            : `已替换 ${updatedFields} 处文字`,
        );
      } else if (failedFields > 0) {
        if (firstError) Zotero?.logError?.(new Error(firstError));
        this.toast(`正则替换保存失败${firstError ? `：${firstError}` : ""}`);
      } else {
        this.toast("没有匹配到可替换的文字");
      }
    };

    cancelBtn.addEventListener("click", () => backdrop.remove());
    saveBtn.addEventListener("click", () => void submit());
    presetBtn.addEventListener("click", () => {
      patternInput.value = TRANSLATION_MARKER_PATTERN;
      replacementInput.value = "";
      commentCheck.checked = true;
      textCheck.checked = true;
      updatePreview();
      patternInput.focus();
    });
    patternInput.addEventListener("input", updatePreview);
    replacementInput.addEventListener("input", updatePreview);
    commentCheck.addEventListener("change", updatePreview);
    textCheck.addEventListener("change", updatePreview);
    const submitOnEnter = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    };
    patternInput.addEventListener("keydown", submitOnEnter);
    replacementInput.addEventListener("keydown", submitOnEnter);
    updatePreview();
    patternInput.focus();
  }

  private openTagsModal(doc: Document, targets: SummaryRecord[]): void {
    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const isBatch = targets.length > 1;

    const h3 = el(doc, "h3");
    h3.textContent = isBatch ? `批量编辑 ${targets.length} 条笔记标签` : "编辑摘录标签";
    card.appendChild(h3);

    const modeSelect = el(doc, "select");
    if (isBatch) {
      for (const [val, lbl] of [
        ["add", "添加标签（保留原有标签）"],
        ["remove", "移除指定标签"],
        ["replace", "替换全部标签"],
        ["clear", "清空全部标签"],
      ]) {
        const opt = el(doc, "option");
        opt.value = val;
        opt.textContent = lbl;
        modeSelect.appendChild(opt);
      }
      card.appendChild(modeSelect);
    }

    const input = el(doc, "input");
    input.type = "text";
    input.placeholder = "输入标签，以逗号分隔（支持中英文逗号）";
    input.value = isBatch ? "" : targets[0].tags.join(", ");

    const listId = `np-tag-datalist-${Date.now()}`;
    const datalist = el(doc, "datalist");
    datalist.id = listId;
    for (const tag of computeFacets(this.records).tags) {
      const opt = el(doc, "option");
      opt.value = tag;
      datalist.appendChild(opt);
    }
    input.setAttribute("list", listId);
    if (isBatch) {
      modeSelect.addEventListener("change", () => {
        input.hidden = modeSelect.value === "clear";
      });
    }
    card.append(input, datalist);

    const actions = el(doc, "div", "np-modal-actions");
    const cancelBtn = el(doc, "button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", () => backdrop.remove());

    const saveBtn = el(doc, "button", "np-btn-primary");
    saveBtn.type = "button";
    saveBtn.textContent = "保存";
    const submit = async () => {
      saveBtn.disabled = true;
      const tags = parseTagList(input.value);
      const mode = isBatch ? (modeSelect.value as "add" | "remove" | "replace" | "clear") : "replace";
      const zoteroTargets = targets.filter((t) => t.annotationType !== "log");
      const logTargets = targets.filter((t) => t.annotationType === "log");

      let updatedCount = 0;
      if (zoteroTargets.length) {
        const result = await this.store.batchUpdateTags(
          zoteroTargets.map((t) => t.itemID),
          mode,
          tags,
        );
        updatedCount += result.updated;
      }

      for (const r of targets) {
        const nextTags =
          mode === "clear"
            ? []
            : mode === "replace"
              ? tags
              : mode === "remove"
                ? r.tags.filter((t) => !tags.includes(t))
                : [...new Set([...r.tags, ...tags])];
        r.tags = nextTags;
        if (r.annotationType === "log") {
          const ok = await this.logStore.updateLogTags(r.key, nextTags);
          if (ok) updatedCount += 1;
        }
      }
      backdrop.remove();
      this.renderFilters();
      this.renderList();
      this.toast(`标签已更新 ${updatedCount} 条`);
    };
    saveBtn.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    });

    actions.append(cancelBtn, saveBtn);
    card.appendChild(actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
    input.focus();
  }

  private openColorModal(doc: Document, targets: SummaryRecord[]): void {
    const editable = targets.filter((t) => !t.readOnly && t.annotationType !== "zotero-note");
    if (!editable.length) {
      this.toast("所选条目不支持修改标注颜色");
      return;
    }
    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent = `选择标注颜色（${editable.length} 条）`;
    card.appendChild(h3);

    const grid = el(doc, "div", "np-chips-row");
    for (const c of ZOTERO_COLORS) {
      const btn = el(doc, "button", "np-chip");
      btn.type = "button";
      const dot = el(doc, "span");
      dot.style.cssText = `width:12px;height:12px;border-radius:50%;background:${c.hex};display:inline-block;`;
      const lbl = el(doc, "span");
      lbl.textContent = c.label;
      btn.append(dot, lbl);
      btn.addEventListener("click", async () => {
        const zoteroEditable = editable.filter((r) => r.annotationType !== "log");
        const logEditable = editable.filter((r) => r.annotationType === "log");
        if (zoteroEditable.length) {
          await this.store.batchUpdateColor(
            zoteroEditable.map((r) => r.itemID),
            c.hex,
          );
        }
        for (const r of logEditable) {
          await this.logStore.updateLogColor(r.key, c.hex);
        }
        for (const r of editable) r.color = c.hex;
        backdrop.remove();
        this.renderFilters();
        this.renderList();
        this.toast(`已更新 ${editable.length} 条标注颜色`);
      });
      grid.appendChild(btn);
    }
    card.appendChild(grid);

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "关闭";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);
    card.appendChild(actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
  }

  private openExportModal(
    doc: Document,
    targets: SummaryRecord[],
    exportTitle = "Notes-Plus 笔记汇总",
  ): void {
    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent = `${exportTitle}（共 ${targets.length} 条）`;
    const desc = el(doc, "p");
    desc.textContent =
      "选择汇总导出方式：保存为本地文件、复制到剪贴板，或直接写入/追加到 Zotero 笔记。";

    const row = el(doc, "div", "np-chips-row");
    const fontStack = resolveFontStack(String(getRawPref("summary.fontFamily", "system")));
    const fontSize = Number(getRawPref("summary.fontSize", 14)) || 14;

    const exportFile = async (ext: "md" | "html") => {
      const content =
        ext === "md"
          ? exportRecordsToMarkdown(targets, exportTitle)
          : exportRecordsToHtml(targets, { title: exportTitle, fontStack, fontSize });
      const saved = await this.saveFileWithPicker(
        doc,
        `notes-plus-export-${new Date().toISOString().slice(0, 10)}.${ext}`,
        ext === "md" ? "Markdown (*.md)" : "HTML (*.html)",
        `*.${ext}`,
        content,
      );
      backdrop.remove();
      if (saved) this.toast(`已导出 ${targets.length} 条为 ${ext.toUpperCase()}`);
    };

    const addOption = (label: string, onClick: () => void) => {
      const btn = el(doc, "button", "np-chip");
      btn.type = "button";
      btn.textContent = label;
      btn.addEventListener("click", onClick);
      row.appendChild(btn);
    };

    addOption("导出 Markdown (.md)", () => void exportFile("md"));
    addOption("导出 HTML (.html)", () => void exportFile("html"));
    addOption("打印 / 另存为 PDF", () => {
      const html = exportRecordsToHtml(targets, {
        title: exportTitle,
        fontStack,
        fontSize,
      });
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      Zotero.launchURL?.(url);
      backdrop.remove();
      this.toast("已在浏览器打开打印预览");
    });
    addOption("复制全部 Markdown", () => {
      const md = exportRecordsToMarkdown(targets, exportTitle);
      backdrop.remove();
      this.toast(copyTextToClipboard(md) ? `已复制 ${targets.length} 条 Markdown` : "复制失败");
    });
    addOption("新建为独立笔记…", () => {
      backdrop.remove();
      void this.openTargetNoteModal(doc, targets, { focusNewTitle: true, suggestedTitle: exportTitle });
    });
    addOption("汇总导出到指定独立笔记…", () => {
      backdrop.remove();
      void this.openTargetNoteModal(doc, targets);
    });
    addOption("追加到指定本地 .md 笔记…", () => {
      backdrop.remove();
      void this.openTargetMdModal(doc, targets, { suggestedTitle: exportTitle });
    });
    if (this.excalidrawTab) {
      addOption("加入 Excalidraw 白板（Obsidian projects/Mindmaps）…", () => {
        backdrop.remove();
        void this.excalidrawTab?.openTargetExcalidrawModal(doc, this.rootEl, targets, {
          suggestedTitle: exportTitle,
          onToast: (msg) => this.toast(msg),
        });
      });
    }
    const matchedTargets = targets.filter((r) => Boolean(r.parentItemID));
    if (matchedTargets.length) {
      addOption(`归档至对应文献子笔记（${matchedTargets.length} 条）`, () => {
        backdrop.remove();
        void (async () => {
          try {
            const res = await this.store.syncRecordsToParentChildNotes(targets);
            const parts: string[] = [];
            if (res.created) parts.push(`新建 ${res.created} 篇`);
            if (res.updated) parts.push(`更新 ${res.updated} 篇`);
            if (res.skippedRecords) parts.push(`${res.skippedRecords} 条未匹配到 Zotero 文献已跳过`);
            this.toast(
              parts.length
                ? `已归档至对应文献子笔记：${parts.join("，")}`
                : "未找到可写入的匹配文献",
            );
          } catch (err) {
            Zotero?.logError?.(err);
            this.toast(`归档失败：${err instanceof Error ? err.message : String(err)}`);
          }
        })();
      });
    }

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);

    card.append(h3, desc, row, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
  }

  private async openTargetNoteModal(
    doc: Document,
    targets: SummaryRecord[],
    options: { focusNewTitle?: boolean; suggestedTitle?: string } = {},
  ): Promise<void> {
    if (!targets.length) return;
    const libraryID = targets[0].libraryID || Number(Zotero.Libraries?.userLibraryID ?? 1);
    const notes = await this.store.listStandaloneZoteroNotes(libraryID);
    const lastUsedID = Number(getRawPref("summary.lastTargetNoteID", 0)) || 0;

    // Sort recently used standalone note to the very top
    notes.sort((a, b) => {
      if (a.itemID === lastUsedID) return -1;
      if (b.itemID === lastUsedID) return 1;
      return b.dateModified - a.dateModified;
    });

    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent =
      targets.length === 1
        ? "汇总导出到指定独立笔记"
        : `汇总导出 ${targets.length} 条到指定独立笔记`;

    const searchInput = el(doc, "input");
    searchInput.type = "text";
    searchInput.placeholder = "搜索已有独立笔记（按标题或内容）…";

    const listBox = el(doc, "div", "np-target-note-list");

    const renderNoteChoices = () => {
      const q = searchInput.value.trim().toLocaleLowerCase();
      const filtered = notes.filter((n) => {
        if (!q) return true;
        return `${n.title} ${n.preview} ${n.collections.join(" ")}`.toLocaleLowerCase().includes(q);
      });
      listBox.replaceChildren();
      if (!filtered.length) {
        const empty = el(doc, "div", "np-notes-empty");
        empty.style.padding = "20px";
        empty.textContent = notes.length
          ? "没有匹配的独立笔记，可在下方直接新建"
          : "当前文库暂无独立笔记，可在下方直接新建";
        listBox.appendChild(empty);
        return;
      }
      for (const note of filtered) {
        const rowBtn = el(doc, "div", "np-target-note-row");
        rowBtn.setAttribute("role", "button");
        rowBtn.tabIndex = 0;
        const titleEl = el(doc, "div", "np-target-note-title");
        titleEl.textContent = note.title;
        if (note.itemID === lastUsedID) {
          const badge = el(doc, "span", "np-target-note-recent");
          badge.textContent = "最近使用";
          titleEl.appendChild(badge);
        }
        rowBtn.appendChild(titleEl);

        if (note.preview) {
          const previewEl = el(doc, "div", "np-target-note-preview");
          previewEl.textContent = note.preview;
          rowBtn.appendChild(previewEl);
        }

        const metaEl = el(doc, "div", "np-target-note-meta");
        const dateStr = formatRecordDate(note.dateModified);
        const colPart = note.collections.length ? `📁 ${note.collections.join(" / ")}` : "独立笔记";
        metaEl.textContent = dateStr ? `${colPart} · 更新于 ${dateStr}` : colPart;
        rowBtn.appendChild(metaEl);

        let busy = false;
        const chooseNote = async () => {
          if (busy) return;
          busy = true;
          rowBtn.setAttribute("aria-disabled", "true");
          rowBtn.style.opacity = "0.55";
          try {
            const ok = await this.store.appendRecordsToZoteroNote(note.itemID, targets);
            if (!ok) {
              this.toast("写入目标独立笔记失败");
              busy = false;
              rowBtn.removeAttribute("aria-disabled");
              rowBtn.style.opacity = "";
              return;
            }
            setRawPref("summary.lastTargetNoteID", note.itemID);
            backdrop.remove();
            this.toast(`已汇总导出 ${targets.length} 条到独立笔记「${note.title}」`);
          } catch (error) {
            Zotero?.logError?.(error);
            this.toast("写入目标独立笔记失败");
            busy = false;
            rowBtn.removeAttribute("aria-disabled");
            rowBtn.style.opacity = "";
          }
        };
        rowBtn.addEventListener("click", () => void chooseNote());
        rowBtn.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            void chooseNote();
          }
        });
        listBox.appendChild(rowBtn);
      }
    };

    searchInput.addEventListener("input", renderNoteChoices);
    renderNoteChoices();

    // Create new standalone note with explicit custom title
    const createLabel = el(doc, "div", "np-target-note-section-label");
    createLabel.textContent = "或新建独立笔记并写入：";
    const createWrap = el(doc, "div", "np-target-note-create");
    const newTitleInput = el(doc, "input");
    newTitleInput.type = "text";
    newTitleInput.placeholder = "输入新独立笔记标题…";
    if (options.suggestedTitle) {
      newTitleInput.value = options.suggestedTitle;
    }
    const createBtn = el(doc, "button");
    createBtn.type = "button";
    createBtn.textContent = "+ 新建独立笔记";

    const submitCreate = async () => {
      if (createBtn.disabled) return;
      createBtn.disabled = true;
      try {
        // Respect typed title from either the dedicated title input OR the search box
        const enteredTitle = newTitleInput.value.trim() || searchInput.value.trim();
        const title =
          enteredTitle ||
          (targets.length === 1
            ? `${targets[0].parentTitle} — 摘录汇总`
            : `笔记汇总 (${targets.length} 条)`);
        const created = await this.store.createMergedZoteroNote(targets, title);
        if (created?.id) setRawPref("summary.lastTargetNoteID", Number(created.id));
        backdrop.remove();
        this.toast(`已新建独立笔记「${title}」`);
      } catch (error) {
        Zotero?.logError?.(error);
        this.toast("创建独立笔记失败");
        createBtn.disabled = false;
      }
    };

    createBtn.addEventListener("click", () => void submitCreate());
    newTitleInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submitCreate();
      }
    });
    createWrap.append(newTitleInput, createBtn);

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);

    card.append(h3, searchInput, listBox, createLabel, createWrap, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
    if (options.focusNewTitle) {
      newTitleInput.focus();
      newTitleInput.select();
    } else {
      searchInput.focus();
    }
  }

  private async openTargetMdModal(
    doc: Document,
    targets: SummaryRecord[],
    options: { suggestedTitle?: string } = {},
  ): Promise<void> {
    if (!targets.length) return;
    const libraryID = targets[0].libraryID || Number(Zotero.Libraries?.userLibraryID ?? 1);
    const mdFiles = await this.mdStore.listAllKnownMarkdownNotes(libraryID);
    const lastUsedPath = String(getRawPref("summary.lastTargetMdPath", "") || "");

    mdFiles.sort((a, b) => {
      if (a.path === lastUsedPath) return -1;
      if (b.path === lastUsedPath) return 1;
      return b.mtime - a.mtime;
    });

    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card");
    const h3 = el(doc, "h3");
    h3.textContent =
      targets.length === 1
        ? "追加到指定本地 .md 笔记"
        : `追加 ${targets.length} 条到指定本地 .md 笔记`;

    const searchInput = el(doc, "input");
    searchInput.type = "text";
    searchInput.placeholder = "搜索已有本地 .md 文件（文件名或关联文献）…";

    const listBox = el(doc, "div", "np-target-note-list");

    const renderChoices = () => {
      const q = searchInput.value.trim().toLocaleLowerCase();
      const filtered = mdFiles.filter((f) => {
        if (!q) return true;
        return `${f.filename} ${f.parentTitle || ""} ${f.path}`.toLocaleLowerCase().includes(q);
      });
      listBox.replaceChildren();
      if (!filtered.length) {
        const empty = el(doc, "div", "np-notes-empty");
        empty.style.padding = "20px";
        empty.textContent = mdFiles.length
          ? "没有匹配的 .md 文件，可在下方新建"
          : "笔记目录中暂无 .md 文件，可在下方直接新建";
        listBox.appendChild(empty);
        return;
      }
      for (const file of filtered) {
        const rowBtn = el(doc, "div", "np-target-note-row");
        rowBtn.setAttribute("role", "button");
        rowBtn.tabIndex = 0;
        const titleEl = el(doc, "div", "np-target-note-title");
        titleEl.textContent = file.filename;
        if (file.path === lastUsedPath) {
          const badge = el(doc, "span", "np-target-note-recent");
          badge.textContent = "最近使用";
          titleEl.appendChild(badge);
        }
        rowBtn.appendChild(titleEl);

        const metaEl = el(doc, "div", "np-target-note-meta");
        const dateStr = file.mtime ? formatRecordDate(file.mtime) : "";
        const sourcePart = file.parentTitle ? `📖 ${file.parentTitle}` : file.path;
        metaEl.textContent = dateStr ? `${sourcePart} · ${dateStr}` : sourcePart;
        rowBtn.appendChild(metaEl);

        let busy = false;
        const chooseMd = async () => {
          if (busy) return;
          busy = true;
          rowBtn.setAttribute("aria-disabled", "true");
          rowBtn.style.opacity = "0.55";
          try {
            await this.mdStore.appendRecordsToMarkdownFile(file.path, targets);
            setRawPref("summary.lastTargetMdPath", file.path);
            this.onMdFileUpdated?.(file.path);
            backdrop.remove();
            this.toast(`已追加 ${targets.length} 条到 ${file.filename}`);
          } catch (error) {
            Zotero?.logError?.(error);
            this.toast(`写入失败：${String((error as Error)?.message || error)}`);
            busy = false;
            rowBtn.removeAttribute("aria-disabled");
            rowBtn.style.opacity = "";
          }
        };
        rowBtn.addEventListener("click", () => void chooseMd());
        rowBtn.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            void chooseMd();
          }
        });
        listBox.appendChild(rowBtn);
      }
    };

    searchInput.addEventListener("input", renderChoices);
    renderChoices();

    const createLabel = el(doc, "div", "np-target-note-section-label");
    createLabel.textContent = "或在 Markdown 笔记目录中新建 .md 文件：";
    const createWrap = el(doc, "div", "np-target-note-create");
    const newTitleInput = el(doc, "input");
    newTitleInput.type = "text";
    newTitleInput.placeholder = "输入新 .md 文件名（无需 .md 后缀）…";
    if (options.suggestedTitle) newTitleInput.value = options.suggestedTitle;

    const createBtn = el(doc, "button");
    createBtn.type = "button";
    createBtn.textContent = "+ 新建 .md";

    const submitCreate = async () => {
      if (createBtn.disabled) return;
      createBtn.disabled = true;
      try {
        const entered = newTitleInput.value.trim() || searchInput.value.trim();
        const title =
          entered ||
          (targets.length === 1
            ? `${targets[0].parentTitle} - 摘录`
            : `笔记汇总-${new Date().toISOString().slice(0, 10)}`);
        const createdPath = await this.mdStore.createStandaloneMarkdownFile(title, targets);
        setRawPref("summary.lastTargetMdPath", createdPath);
        this.onMdFileUpdated?.(createdPath);
        backdrop.remove();
        this.toast(`已新建 ${PathUtils.filename(createdPath)}`);
      } catch (error) {
        Zotero?.logError?.(error);
        this.toast(`新建 .md 失败：${String((error as Error)?.message || error)}`);
        createBtn.disabled = false;
      }
    };

    createBtn.addEventListener("click", () => void submitCreate());
    newTitleInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submitCreate();
      }
    });
    createWrap.append(newTitleInput, createBtn);

    const actions = el(doc, "div", "np-modal-actions");
    const cancel = el(doc, "button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => backdrop.remove());
    actions.appendChild(cancel);

    card.append(h3, searchInput, listBox, createLabel, createWrap, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    this.rootEl?.appendChild(backdrop);
    searchInput.focus();
  }

  private async saveFileWithPicker(
    doc: Document,
    defaultName: string,
    filterTitle: string,
    filterExt: string,
    content: string,
  ): Promise<boolean> {
    try {
      const classes = typeof Components !== "undefined" ? Components.classes : Cc;
      const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
      const fp = classes["@mozilla.org/filepicker;1"].createInstance(interfaces.nsIFilePicker);
      fp.init(
        doc.defaultView || Zotero.getMainWindow(),
        "导出 Notes-Plus 笔记汇总",
        interfaces.nsIFilePicker.modeSave,
      );
      fp.defaultString = defaultName;
      fp.appendFilter(filterTitle, filterExt);
      const res: number = await new Promise((resolve) => fp.open(resolve));
      if (
        res !== interfaces.nsIFilePicker.returnOK &&
        res !== interfaces.nsIFilePicker.returnReplace
      ) {
        return false;
      }
      await Zotero.File.putContentsAsync(fp.file.path, content);
      return true;
    } catch (error) {
      Zotero?.logError?.(error);
      copyTextToClipboard(content);
      this.toast("文件保存不可用，已改为复制到剪贴板");
      return false;
    }
  }

  private openImageLightbox(doc: Document, src: string, alt: string): void {
    const backdrop = el(doc, "div", "np-modal-backdrop");
    const card = el(doc, "div", "np-modal-card np-lightbox-card");
    const stage = el(doc, "div", "np-lightbox-stage");
    const img = el(doc, "img", "np-lightbox-img");
    img.src = src;
    img.alt = alt;
    stage.appendChild(img);

    let zoomScale: number | null = null; // null = fit proportionally within viewport

    const zoomLabel = el(doc, "span", "np-lightbox-zoom-label");
    zoomLabel.textContent = "适应";

    const applyZoom = (nextScale: number | null) => {
      if (nextScale === null || !img.naturalWidth) {
        zoomScale = null;
        stage.classList.remove("np-lightbox-zoomed");
        img.style.width = "";
        img.style.height = "";
        zoomLabel.textContent = "适应";
        return;
      }
      const clamped = Math.max(0.25, Math.min(4, Math.round(nextScale * 100) / 100));
      zoomScale = clamped;
      stage.classList.add("np-lightbox-zoomed");
      img.style.width = `${Math.max(1, Math.round(img.naturalWidth * clamped))}px`;
      img.style.height = "auto";
      zoomLabel.textContent = `${Math.round(clamped * 100)}%`;
    };

    const currentEffectiveScale = (): number => {
      if (zoomScale !== null) return zoomScale;
      if (img.naturalWidth > 0 && img.clientWidth > 0) {
        return img.clientWidth / img.naturalWidth;
      }
      return 1;
    };

    const actions = el(doc, "div", "np-modal-actions np-lightbox-toolbar");
    const zoomOutBtn = el(doc, "button");
    zoomOutBtn.type = "button";
    zoomOutBtn.textContent = "−";
    zoomOutBtn.title = "按比例缩小";
    zoomOutBtn.addEventListener("click", () => applyZoom(currentEffectiveScale() / 1.25));

    const zoomInBtn = el(doc, "button");
    zoomInBtn.type = "button";
    zoomInBtn.textContent = "+";
    zoomInBtn.title = "按比例放大";
    zoomInBtn.addEventListener("click", () => applyZoom(currentEffectiveScale() * 1.25));

    const fitBtn = el(doc, "button");
    fitBtn.type = "button";
    fitBtn.textContent = "适应窗口";
    fitBtn.addEventListener("click", () => applyZoom(null));

    const closeModal = () => {
      doc.removeEventListener("keydown", onKeyDown, true);
      backdrop.remove();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeModal();
      } else if (ev.key === "+" || ev.key === "=") {
        ev.preventDefault();
        applyZoom(currentEffectiveScale() * 1.25);
      } else if (ev.key === "-") {
        ev.preventDefault();
        applyZoom(currentEffectiveScale() / 1.25);
      } else if (ev.key === "0") {
        ev.preventDefault();
        applyZoom(null);
      }
    };

    const close = el(doc, "button");
    close.type = "button";
    close.textContent = "关闭";
    close.addEventListener("click", closeModal);

    img.addEventListener("click", () => {
      if (zoomScale === null) {
        applyZoom(Math.max(1, currentEffectiveScale() * 1.4));
      } else {
        applyZoom(null);
      }
    });

    stage.addEventListener(
      "wheel",
      (ev: WheelEvent) => {
        if (ev.ctrlKey || ev.metaKey || zoomScale === null) {
          ev.preventDefault();
          const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
          applyZoom(currentEffectiveScale() * factor);
        }
      },
      { passive: false },
    );

    actions.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, close);
    card.append(stage, actions);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
    doc.addEventListener("keydown", onKeyDown, true);
    this.rootEl?.appendChild(backdrop);
  }

  private toast(message: string): void {
    if (!this.rootEl) return;
    const doc = this.rootEl.ownerDocument!;
    const toast = el(doc, "div", "np-toast");
    toast.textContent = message;
    this.rootEl.appendChild(toast);
    setTimeout(() => toast.remove(), 2600);
  }
}

export function insertSummaryToolbarButton(
  win: Window,
  onOpen: () => void,
): void {
  const doc = win.document;
  if (doc.getElementById(TOOLBAR_BUTTON_ID)) return;

  const createXUL = (doc as any).createXULElement;
  const btn: HTMLElement = createXUL
    ? createXUL.call(doc, "toolbarbutton")
    : el(doc, "button");
  btn.id = TOOLBAR_BUTTON_ID;
  btn.classList.add("zotero-tb-button", "np-toolbar-button");
  btn.setAttribute("tabindex", "-1");
  btn.setAttribute("tooltiptext", "打开 Notes Cards (Shift+N)");
  btn.setAttribute("aria-label", "打开 Notes Cards (Shift+N)");
  btn.setAttribute("image", `${rootURI}content/icons/notesplus-toolbar.svg`);
  btn.addEventListener("dblclick", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  btn.addEventListener("command", () => onOpen());
  if (!createXUL) {
    btn.addEventListener("click", () => onOpen());
  }

  placeNotesPlusToolbarButton(doc, btn);
}

export function removeSummaryToolbarButton(win: Window): void {
  win.document.getElementById(TOOLBAR_BUTTON_ID)?.remove();
}
