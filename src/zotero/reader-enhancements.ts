/**
 * Pillar 1: 笔记标注增强 (Migrated from My Zotero / `my-zobdian`)
 *
 * Features:
 * 1. Auto-disable note / text / image tools after creating an annotation
 * 2. Tool Auto-Tags: automatically apply preset tags per annotation tool on creation
 * 3. Straight-line Ink Constraint (toggleable toolbar button + Shift key)
 * 4. Enhanced Selection Popup: Copy text, Copy Markdown quote with Zotero backlink
 * 5. Enhanced Annotation Context Menu:
 *    - Reveal & edit in Margin Comments
 *    - Copy full Markdown (quote + comment + tags + backlink)
 *    - Highlight ↔ Underline conversion
 *    - Batch edit tags / change color
 *    - Merge selected ink annotations (including cross-page straight lines)
 *    - Extract PDF text covered by straight-line ink strokes
 *    - Merge selected annotations into a Zotero child note
 * 6. Reader Toolbar buttons: Margin Mode cycle, Straight-Line Ink toggle, Tool Auto-Tags, Open Document Summary
 */

import {
  ADDON_CONFIG,
  ALL_ANNOTATION_TYPES,
  ANNOTATION_TYPE_LABELS,
  MARGIN_MODE_LABELS,
  ZOTERO_COLORS,
} from "../core/constants";
import {
  formatRecordForSideMark,
  formatSelectionForSideMark,
  formatSingleRecordMarkdown,
} from "../core/export";
import { MEMORY_STANDARD_FACETS } from "../core/paper-memory";
import {
  constrainInkPathToLine,
  roundInkPath,
  updateInkPath,
} from "../core/ink-utils";
import { isScatteredInkAnnotation, markerOpacity, setMarkerPosition } from "../core/ink-marker";
import { inkLog } from "./ink-diagnostics";
import { installInkMarkerRendering } from "./ink-marker-renderer";
import { recoverGarbledPdfComment } from "../core/annotation-comment-encoding";
import {
  cycleMarginMode,
  getMarginPreferences,
  getRawPref,
  getToolAutoTags,
  onPrefChange,
  parseTagList,
  setRawPref,
  setToolAutoTags,
} from "../core/prefs";
import type { SummaryRecord } from "../core/summary-filter";
import {
  AnnotationStore,
  copyTextToClipboard,
  getAnnotationImagePathAsync,
} from "./annotation-store";

export interface ReaderEnhancementsCallbacks {
  onMarginModeChanged: () => void;
  onRevealInMargin: (reader: any, annotationKeys: string[]) => Promise<void>;
  onOpenSummaryForAttachment: (attachmentID: number) => Promise<void>;
  onToggleMdPane?: (reader: any) => boolean;
  isMdPaneOpen?: (reader: any) => boolean;
  onInsertMarkdownToMdPane?: (reader: any, markdown: string) => Promise<void>;
  onInsertRecordsToMdPane?: (reader: any, records: SummaryRecord[]) => Promise<void>;
  onSendToMemory?: (
    reader: any,
    facet: string,
    payload: {
      snippet: string;
      pageLabel?: string;
      note?: string;
      autoAiMerge?: boolean;
    },
  ) => Promise<void>;
  onWriteSelectionToLog?: (
    reader: any,
    payload: { text: string; comment?: string; color?: string; libraryID?: number },
  ) => Promise<void>;
}

const TOOLBAR_GROUP_CLASS = "np-reader-toolbar-group";
const TOOLBAR_STYLE_ID = "np-reader-toolbar-style";
const LINE_PROMPT_CLASS = "np-line-workflow-prompt";
const SIDEBAR_INK_BAR_CLASS = "np-sidebar-ink-bar";
const PATCHED_INK_FLAG = "__npStraightInkPatched";
const SVG_NS = "http://www.w3.org/2000/svg";

const READER_TOOLBAR_STYLES = `
.${TOOLBAR_GROUP_CLASS} {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-inline: 4px;
  flex: 0 0 auto;
}
.${TOOLBAR_GROUP_CLASS} .toolbar-button.np-tb-btn {
  display: inline-flex !important;
  align-items: center;
  justify-content: center;
  width: 28px !important;
  min-width: 28px !important;
  height: 28px !important;
  padding: 0 !important;
  margin: 0 !important;
  white-space: nowrap;
  overflow: hidden;
  border-radius: 5px;
  line-height: 1;
}
.${TOOLBAR_GROUP_CLASS} .toolbar-button.np-tb-btn svg {
  width: 18px;
  height: 18px;
  display: block;
  flex: 0 0 auto;
  pointer-events: none;
}
#annotations .annotation[data-np-hidden-ink="1"] {
  display: none !important;
}
.${SIDEBAR_INK_BAR_CLASS} {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 10px;
  margin: 6px 8px 2px;
  border-radius: 6px;
  border: 1px solid rgba(127, 127, 127, 0.22);
  background: rgba(127, 127, 127, 0.08);
  color: inherit;
  font-size: 11.5px;
  line-height: 1.3;
  flex: 0 0 auto;
}
.${SIDEBAR_INK_BAR_CLASS} .np-sidebar-ink-toggle {
  appearance: none;
  margin: 0;
  padding: 1px 7px;
  border-radius: 4px;
  border: 1px solid rgba(127, 127, 127, 0.35);
  background: transparent;
  color: inherit;
  font-size: 11px;
  cursor: pointer;
  flex: 0 0 auto;
}
.${SIDEBAR_INK_BAR_CLASS} .np-sidebar-ink-toggle:hover {
  background: rgba(127, 127, 127, 0.14);
}
`;

function createToolbarSvg(
  doc: Document,
  paths: Array<{ tag: "path" | "rect" | "line" | "circle"; attrs: Record<string, string> }>,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const item of paths) {
    const node = doc.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }
  return svg;
}

function buildMarginModeSvg(doc: Document, mode: "both" | "right" | "left" | "off"): SVGSVGElement {
  if (mode === "both") {
    return createToolbarSvg(doc, [
      { tag: "rect", attrs: { x: "2", y: "3.2", width: "16", height: "13.6", rx: "2" } },
      { tag: "line", attrs: { x1: "6.5", y1: "3.4", x2: "6.5", y2: "16.6" } },
      { tag: "line", attrs: { x1: "13.5", y1: "3.4", x2: "13.5", y2: "16.6" } },
      { tag: "line", attrs: { x1: "3.6", y1: "7.5", x2: "5", y2: "7.5" } },
      { tag: "line", attrs: { x1: "3.6", y1: "10.5", x2: "5", y2: "10.5" } },
      { tag: "line", attrs: { x1: "15", y1: "7.5", x2: "16.4", y2: "7.5" } },
      { tag: "line", attrs: { x1: "15", y1: "10.5", x2: "16.4", y2: "10.5" } },
    ]);
  }
  if (mode === "right") {
    return createToolbarSvg(doc, [
      { tag: "rect", attrs: { x: "2", y: "3.2", width: "16", height: "13.6", rx: "2" } },
      { tag: "line", attrs: { x1: "12", y1: "3.4", x2: "12", y2: "16.6" } },
      { tag: "line", attrs: { x1: "13.8", y1: "7.5", x2: "16.2", y2: "7.5" } },
      { tag: "line", attrs: { x1: "13.8", y1: "10.5", x2: "16.2", y2: "10.5" } },
      { tag: "line", attrs: { x1: "13.8", y1: "13.5", x2: "15.5", y2: "13.5" } },
    ]);
  }
  if (mode === "left") {
    return createToolbarSvg(doc, [
      { tag: "rect", attrs: { x: "2", y: "3.2", width: "16", height: "13.6", rx: "2" } },
      { tag: "line", attrs: { x1: "8", y1: "3.4", x2: "8", y2: "16.6" } },
      { tag: "line", attrs: { x1: "3.8", y1: "7.5", x2: "6.2", y2: "7.5" } },
      { tag: "line", attrs: { x1: "3.8", y1: "10.5", x2: "6.2", y2: "10.5" } },
      { tag: "line", attrs: { x1: "3.8", y1: "13.5", x2: "5.5", y2: "13.5" } },
    ]);
  }
  return createToolbarSvg(doc, [
    { tag: "rect", attrs: { x: "2", y: "3.2", width: "16", height: "13.6", rx: "2", opacity: "0.55" } },
    { tag: "line", attrs: { x1: "12", y1: "3.4", x2: "12", y2: "16.6", opacity: "0.45" } },
    { tag: "line", attrs: { x1: "3", y1: "17", x2: "17", y2: "3" } },
  ]);
}

function buildStraightInkSvg(doc: Document): SVGSVGElement {
  return createToolbarSvg(doc, [
    { tag: "line", attrs: { x1: "4.5", y1: "15.5", x2: "15.5", y2: "4.5", "stroke-width": "1.9" } },
    { tag: "circle", attrs: { cx: "4.5", cy: "15.5", r: "1.6", fill: "currentColor", stroke: "none" } },
    { tag: "circle", attrs: { cx: "15.5", cy: "4.5", r: "1.6", fill: "currentColor", stroke: "none" } },
  ]);
}

function buildAutoTagSvg(doc: Document): SVGSVGElement {
  return createToolbarSvg(doc, [
    { tag: "path", attrs: { d: "M3.5 9.6V4.5a1 1 0 0 1 1-1h5.1a1 1 0 0 1 .7.3l6.2 6.2a1 1 0 0 1 0 1.4l-5.1 5.1a1 1 0 0 1-1.4 0L3.8 10.3a1 1 0 0 1-.3-.7Z" } },
    { tag: "circle", attrs: { cx: "7.2", cy: "7.2", r: "1.1", fill: "currentColor", stroke: "none" } },
  ]);
}

function buildSummarySvg(doc: Document): SVGSVGElement {
  return createToolbarSvg(doc, [
    { tag: "rect", attrs: { x: "3.5", y: "2.8", width: "13", height: "14.4", rx: "2" } },
    { tag: "line", attrs: { x1: "6.8", y1: "7", x2: "13.2", y2: "7" } },
    { tag: "line", attrs: { x1: "6.8", y1: "10.2", x2: "13.2", y2: "10.2" } },
    { tag: "line", attrs: { x1: "6.8", y1: "13.4", x2: "10.8", y2: "13.4" } },
  ]);
}

function buildMdPaneSvg(doc: Document): SVGSVGElement {
  return createToolbarSvg(doc, [
    { tag: "rect", attrs: { x: "2.2", y: "3.2", width: "15.6", height: "13.6", rx: "2" } },
    { tag: "line", attrs: { x1: "10.6", y1: "3.4", x2: "10.6", y2: "16.6" } },
    { tag: "path", attrs: { d: "M4.5 13V7.2L6.6 10L8.7 7.2V13", "stroke-width": "1.5" } },
    { tag: "line", attrs: { x1: "12.8", y1: "7.8", x2: "15.8", y2: "7.8" } },
    { tag: "line", attrs: { x1: "12.8", y1: "11.2", x2: "15.8", y2: "11.2" } },
  ]);
}

export class ReaderEnhancementsController {
  private readonly store: AnnotationStore;
  private readonly callbacks: ReaderEnhancementsCallbacks;
  private started = false;
  private notifierID: string | undefined;
  private prefUnsub: (() => void) | undefined;
  private straightInkEnabled = false;
  private inkMarkerEnabled = false;
  private circleInkEnabled = false;
  private inkMarkerOpacity = 35;
  private inkMarkerColor = "#ffd400";
  private inkMarkerSize = 9;
  private straightInkColor = "#5fb236";
  private straightInkSize = 2;
  private circleInkColor = "#000000";
  private circleInkSize = 2;
  private normalInkColor = "";
  private normalInkSize = 2;
  private shiftPressedGlobal = false;
  private pendingLineIDsByAttachment = new Map<number, number[]>();
  private linePromptTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private patchedViews = new WeakSet<object>();
  private inkToolbarDocs = new WeakSet<Document>();
  private sidebarObservedDocs = new WeakSet<Document>();
  private showSidebarInkOverride = new WeakMap<Document, boolean>();
  private hideSidebarInk = true;
  private cleanups: Array<() => void> = [];

  constructor(store: AnnotationStore, callbacks: ReaderEnhancementsCallbacks) {
    this.store = store;
    this.callbacks = callbacks;
  }

  private loadBrushPrefs(): void {
    this.hideSidebarInk = Boolean(getRawPref("annotation.hideSidebarInk", true));
    this.straightInkEnabled = Boolean(getRawPref("annotation.straightInkDefault", false));
    this.inkMarkerEnabled = Boolean(getRawPref("annotation.inkMarkerDefault", false));
    this.inkMarkerOpacity = this.clampOpacityPercent(getRawPref("annotation.inkMarkerOpacity", 35));
    this.inkMarkerColor = String(getRawPref("annotation.inkMarkerColor", "#ffd400") || "#ffd400");
    this.inkMarkerSize = this.clampBrushSize(getRawPref("annotation.inkMarkerSize", 9), 9);
    this.straightInkColor = String(getRawPref("annotation.straightInkColor", "#5fb236") || "#5fb236");
    this.straightInkSize = this.clampBrushSize(getRawPref("annotation.straightInkSize", 2), 2);
    this.circleInkColor = String(getRawPref("annotation.circleInkColor", "#000000") || "#000000");
    this.circleInkSize = this.clampBrushSize(getRawPref("annotation.circleInkSize", 2), 2);
    this.normalInkColor = String(getRawPref("annotation.normalInkColor", "") || "");
    this.normalInkSize = this.clampBrushSize(getRawPref("annotation.normalInkSize", 2), 2);
  }

  private clampOpacityPercent(raw: unknown): number {
    const n = Math.round(Number(raw));
    return Number.isFinite(n) ? Math.max(5, Math.min(100, n)) : 35;
  }

  private clampBrushSize(raw: unknown, fallback: number): number {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.max(0.5, Math.min(40, n)) : fallback;
  }

  private getActiveBrushKind(): "marker" | "circle" | "straight" | "normal" {
    if (this.inkMarkerEnabled) return "marker";
    if (this.circleInkEnabled) return "circle";
    if (this.straightInkEnabled) return "straight";
    return "normal";
  }

  private savePresetAppearance(
    kind: "marker" | "circle" | "straight" | "normal",
    color?: string,
    size?: number,
  ): void {
    const validColor = typeof color === "string" && /^#[0-9a-f]{3,8}$/i.test(color.trim())
      ? color.trim().toLowerCase()
      : undefined;
    const validSize =
      typeof size === "number" && Number.isFinite(size) && size > 0
        ? this.clampBrushSize(size, 2)
        : undefined;

    if (kind === "marker") {
      if (validColor && validColor !== this.inkMarkerColor) {
        this.inkMarkerColor = validColor;
        setRawPref("annotation.inkMarkerColor", validColor);
      }
      if (validSize !== undefined && validSize !== this.inkMarkerSize) {
        this.inkMarkerSize = validSize;
        setRawPref("annotation.inkMarkerSize", validSize);
      }
    } else if (kind === "straight") {
      if (validColor && validColor !== this.straightInkColor) {
        this.straightInkColor = validColor;
        setRawPref("annotation.straightInkColor", validColor);
      }
      if (validSize !== undefined && validSize !== this.straightInkSize) {
        this.straightInkSize = validSize;
        setRawPref("annotation.straightInkSize", validSize);
      }
    } else if (kind === "circle") {
      if (validColor && validColor !== this.circleInkColor) {
        this.circleInkColor = validColor;
        setRawPref("annotation.circleInkColor", validColor);
      }
      if (validSize !== undefined && validSize !== this.circleInkSize) {
        this.circleInkSize = validSize;
        setRawPref("annotation.circleInkSize", validSize);
      }
    } else {
      if (validColor && validColor !== this.normalInkColor) {
        this.normalInkColor = validColor;
        setRawPref("annotation.normalInkColor", validColor);
      }
      if (validSize !== undefined && validSize !== this.normalInkSize) {
        this.normalInkSize = validSize;
        setRawPref("annotation.normalInkSize", validSize);
      }
    }
  }

  private captureCurrentBrushPreset(reader: any): void {
    const tool = reader?._internalReader?._state?.tool;
    if (!tool || tool.type !== "ink") return;
    this.savePresetAppearance(this.getActiveBrushKind(), tool.color, Number(tool.size));
  }

  private getPresetAppearance(kind: "marker" | "circle" | "straight" | "normal"): {
    size: number;
    color?: string;
  } {
    if (kind === "marker") {
      return { size: this.inkMarkerSize, color: this.inkMarkerColor || "#ffd400" };
    }
    if (kind === "straight") {
      return { size: this.straightInkSize, color: this.straightInkColor || "#5fb236" };
    }
    if (kind === "circle") {
      return { size: this.circleInkSize, color: this.circleInkColor || "#000000" };
    }
    return {
      size: this.normalInkSize,
      ...(this.normalInkColor ? { color: this.normalInkColor } : {}),
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.loadBrushPrefs();

    const readerApi = Zotero.Reader;
    if (readerApi?.registerEventListener) {
      readerApi.registerEventListener("renderToolbar", this.onRenderToolbar, ADDON_CONFIG.addonID);
      readerApi.registerEventListener(
        "renderTextSelectionPopup",
        this.onRenderTextSelectionPopup,
        ADDON_CONFIG.addonID,
      );
      readerApi.registerEventListener(
        "createAnnotationContextMenu",
        this.onCreateAnnotationContextMenu,
        ADDON_CONFIG.addonID,
      );
      readerApi.registerEventListener(
        "createColorContextMenu",
        this.onCreateColorContextMenu,
        ADDON_CONFIG.addonID,
      );
    }

    this.notifierID = Zotero.Notifier.registerObserver(
      this.notifierObserver,
      ["item"],
      `${ADDON_CONFIG.addonID}-enhancements`,
    );

    this.prefUnsub = onPrefChange((key) => {
      if (key === "annotation.straightInkDefault") {
        this.straightInkEnabled = Boolean(getRawPref("annotation.straightInkDefault", false));
        this.updateToolbarStates();
      }
      if (key === "annotation.inkMarkerDefault") {
        this.inkMarkerEnabled = Boolean(getRawPref("annotation.inkMarkerDefault", false));
        this.updateToolbarStates();
      }
      if (key === "annotation.inkMarkerOpacity") {
        this.inkMarkerOpacity = this.clampOpacityPercent(getRawPref("annotation.inkMarkerOpacity", 35));
        this.updateToolbarStates();
      }
      if (
        key === "annotation.inkMarkerColor" ||
        key === "annotation.inkMarkerSize" ||
        key === "annotation.straightInkColor" ||
        key === "annotation.straightInkSize" ||
        key === "annotation.circleInkColor" ||
        key === "annotation.circleInkSize"
      ) {
        this.loadBrushPrefs();
        this.updateToolbarStates();
      }
      if (key === "annotation.hideSidebarInk") {
        this.hideSidebarInk = Boolean(getRawPref("annotation.hideSidebarInk", true));
        this.syncAllReaderSidebars();
      }
      if (key.startsWith("margin.")) {
        this.updateToolbarStates();
      }
    });

    // Attach to already-open readers
    for (const reader of readerApi?._readers ?? []) {
      void this.attachStraightInkHook(reader);
      setTimeout(() => this.ensureFallbackToolbar(reader), 300);
    }
  }

  stop(): void {
    this.started = false;
    try {
      Zotero.Reader?._unregisterEventListenerByPluginID?.(ADDON_CONFIG.addonID);
    } catch {
      // ignore
    }
    if (this.notifierID) {
      Zotero.Notifier.unregisterObserver(this.notifierID);
      this.notifierID = undefined;
    }
    this.prefUnsub?.();
    this.prefUnsub = undefined;

    for (const cleanup of this.cleanups) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.cleanups = [];

    for (const timer of this.linePromptTimers.values()) clearTimeout(timer);
    this.linePromptTimers.clear();
    this.pendingLineIDsByAttachment.clear();

    for (const reader of Zotero.Reader?._readers ?? []) {
      const doc = reader?._iframeWindow?.document;
      doc?.querySelectorAll(`.${TOOLBAR_GROUP_CLASS}`).forEach((node: Element) => node.remove());
      doc?.querySelectorAll(`.${LINE_PROMPT_CLASS}`).forEach((node: Element) => node.remove());
      doc?.querySelectorAll(`.${SIDEBAR_INK_BAR_CLASS}`).forEach((node: Element) => node.remove());
      doc
        ?.querySelectorAll('#annotations .annotation[data-np-hidden-ink="1"]')
        .forEach((node: Element) => node.removeAttribute("data-np-hidden-ink"));
      doc?.getElementById(TOOLBAR_STYLE_ID)?.remove();
    }
  }

  toggleStraightInk(reader?: any): boolean {
    if (reader) this.captureCurrentBrushPreset(reader);
    if (this.circleInkEnabled) this.circleInkEnabled = false;
    this.straightInkEnabled = !this.straightInkEnabled;
    setRawPref("annotation.straightInkDefault", this.straightInkEnabled);
    if (reader) {
      if (this.straightInkEnabled) {
        const preset = this.getPresetAppearance(this.inkMarkerEnabled ? "marker" : "straight");
        this.setReaderTool(reader, "ink", preset.size, preset.color);
      } else if (this.inkMarkerEnabled) {
        const preset = this.getPresetAppearance("marker");
        this.setReaderTool(reader, "ink", preset.size, preset.color);
      } else if (reader?._internalReader?._state?.tool?.type === "ink") {
        this.setReaderTool(reader, "pointer");
      }
    }
    this.updateToolbarStates();
    inkLog(`straight ink toggled: ${this.straightInkEnabled ? "on" : "off"}`);
    return this.straightInkEnabled;
  }

  toggleInkMarker(reader?: any): boolean {
    if (reader) this.captureCurrentBrushPreset(reader);
    if (this.circleInkEnabled) this.circleInkEnabled = false;
    this.inkMarkerEnabled = !this.inkMarkerEnabled;
    setRawPref("annotation.inkMarkerDefault", this.inkMarkerEnabled);
    if (reader) {
      if (this.inkMarkerEnabled) {
        const preset = this.getPresetAppearance("marker");
        this.setReaderTool(reader, "ink", preset.size, preset.color);
      } else if (this.straightInkEnabled) {
        const preset = this.getPresetAppearance("straight");
        this.setReaderTool(reader, "ink", preset.size, preset.color);
      } else if (reader?._internalReader?._state?.tool?.type === "ink") {
        this.setReaderTool(reader, "pointer");
      }
    }
    this.updateToolbarStates();
    inkLog(`transparent brush toggled: ${this.inkMarkerEnabled ? "on" : "off"}`);
    return this.inkMarkerEnabled;
  }

  toggleCircleInk(reader?: any): boolean {
    if (reader) this.captureCurrentBrushPreset(reader);
    const next = !this.circleInkEnabled;
    this.circleInkEnabled = next;
    if (next) {
      if (this.straightInkEnabled) {
        this.straightInkEnabled = false;
        setRawPref("annotation.straightInkDefault", false);
      }
      if (this.inkMarkerEnabled) {
        this.inkMarkerEnabled = false;
        setRawPref("annotation.inkMarkerDefault", false);
      }
      if (reader) {
        const preset = this.getPresetAppearance("circle");
        this.setReaderTool(reader, "ink", preset.size, preset.color);
      }
    } else if (reader && reader?._internalReader?._state?.tool?.type === "ink") {
      this.setReaderTool(reader, "pointer");
    }
    this.updateToolbarStates();
    inkLog(`circle ink toggled: ${this.circleInkEnabled ? "on" : "off"}`);
    return this.circleInkEnabled;
  }

  setInkMarkerOpacity(percent: number): number {
    const clamped = this.clampOpacityPercent(percent);
    this.inkMarkerOpacity = clamped;
    setRawPref("annotation.inkMarkerOpacity", clamped);
    this.updateToolbarStates();
    inkLog(`transparent brush opacity set: ${clamped}%`);
    return clamped;
  }

  private setReaderTool(
    reader: any,
    type: "ink" | "pointer",
    size?: number,
    color?: string,
  ): boolean {
    const internal = reader?._internalReader;
    if (!internal?.setTool) {
      inkLog(`cannot select ${type}: reader is not initialized`);
      return false;
    }
    try {
      const params: Record<string, any> = { type };
      if (size !== undefined && Number.isFinite(size) && size > 0) params.size = size;
      if (color && /^#[0-9a-f]{3,8}$/i.test(color.trim())) params.color = color.trim().toLowerCase();
      // The reader runs in its own iframe compartment. Pass it an object from
      // that compartment, just as Zotero does for other reader API calls.
      const cloneInto = (globalThis as any).Components?.utils?.cloneInto;
      internal.setTool(cloneInto ? cloneInto(params, reader._iframeWindow) : params);
      const selected = internal._state?.tool?.type === type;
      inkLog(
        `select ${type}${size ? ` size=${size}` : ""}${color ? ` color=${color}` : ""}: ${
          selected ? "ok" : "failed"
        }, readOnly=${Boolean(internal._state?.readOnly)}`,
      );
      return selected;
    } catch (error) {
      inkLog(`select ${type} error: ${String(error)}`);
      return false;
    }
  }

  private readonly notifierObserver = {
    notify: (event: string, type: string, ids: number[]) => {
      if (!this.started || type !== "item") return;
      if (event === "add") {
        void this.handleNewAnnotations(ids);
      }
      if (event === "add" || event === "modify" || event === "delete" || event === "trash") {
        this.syncAllReaderSidebars();
      }
    },
  };

  private async handleNewAnnotations(ids: number[]): Promise<void> {
    const autoTagsMap = getToolAutoTags();
    const autoDisable = Boolean(getRawPref("annotation.autoDisableNoteImageText", true));

    for (const id of ids) {
      const item = Zotero.Items.get(id);
      if (!item?.isAnnotation?.()) continue;
      const annType = String(item.annotationType || "");

      // 1. Auto-attach preset tags for this annotation tool if annotation has no tags yet
      const presetTags = autoTagsMap[annType];
      if (presetTags?.length && item.isEditable?.() !== false) {
        const existing = item.getTags?.() || [];
        if (existing.length === 0) {
          try {
            item.setTags(presetTags.map((tag) => ({ tag })));
            await item.saveTx();
          } catch (error) {
            Zotero?.logError?.(error);
          }
        }
      }

      // 2. Auto-revert note / text / image tool back to pointer after creating annotation
      if (autoDisable && ["note", "text", "image"].includes(annType)) {
        const parentID = item.parentID;
        for (const reader of Zotero.Reader?._readers ?? []) {
          if (Number(reader.itemID) !== Number(parentID)) continue;
          this.setReaderTool(reader, "pointer");
        }
      }

      // 3. Straight-line multi-stroke merge workflow (Obsidian My Zotero style)
      let parsedInkPos: any = null;
      if (annType === "ink") {
        try {
          parsedInkPos = JSON.parse(String(item.annotationPosition || "null"));
        } catch {
          parsedInkPos = null;
        }
      }
      const isStraightLineInk =
        annType === "ink" &&
        !this.circleInkEnabled &&
        (parsedInkPos?.shape === "line" || this.straightInkEnabled || this.shiftPressedGlobal);
      if (isStraightLineInk) {
        const attachmentID = Number(item.parentID || 0);
        if (attachmentID) {
          const pending = this.pendingLineIDsByAttachment.get(attachmentID) || [];
          if (!pending.includes(Number(item.id))) pending.push(Number(item.id));
          this.pendingLineIDsByAttachment.set(attachmentID, pending);
          this.scheduleLineWorkflowPrompt(attachmentID);
        }
      }

      // 4. Transparent brush: the ink annotation must carry its opacity, or
      //    the reader has nothing to render it with.
      if (annType === "ink" && this.inkMarkerEnabled) {
        await this.ensureInkMarkerMetadata(Number(item.id));
      }
    }
  }

  /**
   * Safety net for the transparent brush: writes `npMarker` / `npOpacity` into
   * the stored annotation position of an ink annotation that was saved without
   * them. The reader hook normally stamps the position before the annotation
   * is committed; this covers the paths that bypass it.
   */
  private async ensureInkMarkerMetadata(itemID: number): Promise<void> {
    try {
      const item = Zotero.Items.get(itemID);
      if (!item?.isAnnotation?.()) return;
      const raw = String(item.annotationPosition || "");
      if (!raw) return;
      const position = JSON.parse(raw);
      if (!position || !Array.isArray(position.paths)) return;
      if (markerOpacity(position) !== undefined) return;
      const opacity = Number(getRawPref("annotation.inkMarkerOpacity", 35));
      if (!setMarkerPosition(position, opacity)) return;
      item.annotationPosition = JSON.stringify(position);
      await item.saveTx();
      inkLog(`stamped saved ink annotation ${itemID} opacity=${opacity}`);
    } catch (error) {
      Zotero?.logError?.(error);
    }
  }

  private scheduleLineWorkflowPrompt(attachmentID: number): void {
    const prevTimer = this.linePromptTimers.get(attachmentID);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      this.linePromptTimers.delete(attachmentID);
      const pending = this.pendingLineIDsByAttachment.get(attachmentID) || [];
      if (!pending.length) return;
      const reader = (Zotero.Reader?._readers ?? []).find(
        (r: any) => Number(r?.itemID) === attachmentID,
      );
      if (!reader) return;
      this.showLineWorkflowPrompt(reader, attachmentID, pending.length);
    }, 650);
    this.linePromptTimers.set(attachmentID, timer);
  }

  private hideLineWorkflowPrompt(reader: any, attachmentID: number): void {
    const timer = this.linePromptTimers.get(attachmentID);
    if (timer) {
      clearTimeout(timer);
      this.linePromptTimers.delete(attachmentID);
    }
    reader?._iframeWindow?.document
      ?.querySelectorAll(`.${LINE_PROMPT_CLASS}`)
      .forEach((n: Element) => n.remove());
  }

  private showLineWorkflowPrompt(reader: any, attachmentID: number, count: number): void {
    const doc: Document | undefined = reader?._iframeWindow?.document;
    if (!doc?.body) return;
    doc.querySelectorAll(`.${LINE_PROMPT_CLASS}`).forEach((n: Element) => n.remove());

    const bar = doc.createElement("div");
    bar.className = LINE_PROMPT_CLASS;
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "完成直线合并或取消划线");
    bar.style.cssText =
      "position:fixed;z-index:100000;left:50%;bottom:44px;transform:translateX(-50%);" +
      "display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:10px;" +
      "border:1px solid rgba(127,127,127,0.35);background:var(--material-background,#fff);" +
      "color:var(--fill-primary,#1f2937);box-shadow:0 6px 22px rgba(0,0,0,0.22);" +
      "font-size:12.5px;font-family:system-ui,-apple-system,'PingFang SC',sans-serif;pointer-events:auto;";
    const stopEvent = (ev: Event) => ev.stopPropagation();
    bar.addEventListener("pointerdown", stopEvent);
    bar.addEventListener("mousedown", stopEvent);

    const label = doc.createElement("span");
    label.textContent = count >= 2 ? `已画 ${count} 条直线` : "已画 1 条直线";
    label.style.cssText = "opacity:0.82;margin-right:2px;";

    const finishBtn = doc.createElement("button");
    finishBtn.type = "button";
    finishBtn.textContent = count >= 2 ? "完成划线并合并" : "完成并提取文字";
    finishBtn.style.cssText =
      "appearance:none;max-height:none;margin:0;padding:4px 11px;border-radius:6px;" +
      "border:1px solid #4f46e5;background:#4f46e5;color:#fff;font-size:12px;cursor:pointer;";
    finishBtn.addEventListener("pointerdown", stopEvent);
    finishBtn.addEventListener("mousedown", stopEvent);
    finishBtn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const ids = (this.pendingLineIDsByAttachment.get(attachmentID) || []).slice();
      this.pendingLineIDsByAttachment.delete(attachmentID);
      this.hideLineWorkflowPrompt(reader, attachmentID);
      try {
        let revealKey = "";
        if (ids.length >= 2) {
          const merged = await this.store.mergeAnnotations(ids, { reader });
          revealKey = String(merged?.key || "");
        } else if (ids.length === 1) {
          const item = Zotero.Items.get(ids[0]);
          if (item?.key) {
            revealKey = String(item.key);
            await this.store.extractInkTextFromReader(reader, revealKey);
          }
        }
        this.captureCurrentBrushPreset(reader);
        this.straightInkEnabled = false;
        this.circleInkEnabled = false;
        this.inkMarkerEnabled = false;
        this.setReaderTool(reader, "pointer");
        this.updateToolbarStates();
        if (revealKey) {
          void this.callbacks.onRevealInMargin(reader, [revealKey]);
        }
      } catch (error) {
        Zotero?.logError?.(error);
      }
    });

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消划线";
    cancelBtn.style.cssText =
      "appearance:none;max-height:none;margin:0;padding:4px 10px;border-radius:6px;" +
      "border:1px solid rgba(127,127,127,0.35);background:transparent;color:inherit;font-size:12px;cursor:pointer;";
    cancelBtn.addEventListener("pointerdown", stopEvent);
    cancelBtn.addEventListener("mousedown", stopEvent);
    cancelBtn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const ids = (this.pendingLineIDsByAttachment.get(attachmentID) || []).slice();
      this.pendingLineIDsByAttachment.delete(attachmentID);
      this.hideLineWorkflowPrompt(reader, attachmentID);
      try {
        if (ids.length) await Zotero.Items.trashTx(ids);
        this.captureCurrentBrushPreset(reader);
        this.straightInkEnabled = false;
        this.circleInkEnabled = false;
        this.inkMarkerEnabled = false;
        this.setReaderTool(reader, "pointer");
        this.updateToolbarStates();
      } catch (error) {
        Zotero?.logError?.(error);
      }
    });

    bar.append(label, finishBtn, cancelBtn);
    doc.body.appendChild(bar);
  }

  private readonly onRenderToolbar = (event: {
    reader: any;
    doc: Document;
    append: (...nodes: Node[]) => void;
  }) => {
    const { reader, doc, append } = event;
    void this.attachStraightInkHook(reader);
    const group = this.buildToolbarGroup(reader, doc);
    append(group);
  };

  private ensureFallbackToolbar(reader: any): void {
    const doc = reader?._iframeWindow?.document;
    if (!doc || doc.querySelector(`.${TOOLBAR_GROUP_CLASS}`)) return;
    const endSlot = doc.querySelector(".toolbar .end");
    if (!endSlot) return;
    endSlot.prepend(this.buildToolbarGroup(reader, doc));
  }

  private ensureToolbarStyle(doc: Document): void {
    if (doc.getElementById(TOOLBAR_STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = TOOLBAR_STYLE_ID;
    style.textContent = READER_TOOLBAR_STYLES;
    doc.head?.appendChild(style);
  }

  private buildToolbarGroup(reader: any, doc: Document): HTMLElement {
    this.ensureToolbarStyle(doc);
    this.attachNormalInkButton(reader, doc);
    this.attachSidebarInkFilter(reader, doc);
    const group = doc.createElement("div");
    group.className = TOOLBAR_GROUP_CLASS;

    // 1. Margin Comments Mode Cycle Button (SVG icon)
    const marginBtn = doc.createElement("button");
    marginBtn.type = "button";
    marginBtn.className = "toolbar-button np-tb-btn np-tb-margin";
    marginBtn.dataset.npRole = "margin-mode";
    this.syncMarginButtonVisual(marginBtn);
    marginBtn.addEventListener("click", () => {
      cycleMarginMode();
      this.callbacks.onMarginModeChanged();
      this.updateToolbarStates();
    });
    group.appendChild(marginBtn);

    // 2. Straight-line Ink & Transparent Marker Brush Toggles (PDF only, SVG icons)
    if (!reader?.type || reader.type === "pdf") {
      const lineBtn = doc.createElement("button");
      lineBtn.type = "button";
      lineBtn.className = "toolbar-button np-tb-btn np-tb-straight-ink";
      lineBtn.dataset.npRole = "straight-ink";
      this.syncStraightInkButtonVisual(lineBtn);
      lineBtn.addEventListener("click", () => {
        this.toggleStraightInk(reader);
      });
      group.appendChild(lineBtn);

      const markerBtn = doc.createElement("button");
      markerBtn.type = "button";
      markerBtn.className = "toolbar-button np-tb-btn np-tb-ink-marker";
      markerBtn.dataset.npRole = "ink-marker";
      this.syncInkMarkerButtonVisual(markerBtn);
      markerBtn.addEventListener("click", () => {
        this.toggleInkMarker(reader);
      });
      markerBtn.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.promptMarkerOpacity(doc);
      });
      group.appendChild(markerBtn);
    }

    // 3. Tool Auto-Tags Quick Setup (SVG icon)
    const tagBtn = doc.createElement("button");
    tagBtn.type = "button";
    tagBtn.className = "toolbar-button np-tb-btn np-tb-autotags";
    tagBtn.title = "Notes-Plus：配置当前工具默认标签";
    tagBtn.setAttribute("aria-label", tagBtn.title);
    tagBtn.appendChild(buildAutoTagSvg(doc));
    tagBtn.addEventListener("click", () => {
      const currentTool = reader?._internalReader?._state?.tool?.type || "highlight";
      const toolKey = ALL_ANNOTATION_TYPES.includes(currentTool) ? currentTool : "highlight";
      const currentTags = getToolAutoTags()[toolKey] || [];
      const win = doc.defaultView || Zotero.getMainWindow?.();
      const input = win?.prompt?.(
        `设置「${ANNOTATION_TYPE_LABELS[toolKey as keyof typeof ANNOTATION_TYPE_LABELS] || toolKey}」新建标注的自动标签（逗号分隔，留空清除）：`,
        currentTags.join(", "),
      );
      if (input !== null && input !== undefined) {
        setToolAutoTags(toolKey, parseTagList(input));
      }
    });
    group.appendChild(tagBtn);

    // 4. Open Notes Summary filtered to current attachment (SVG icon)
    const summaryBtn = doc.createElement("button");
    summaryBtn.type = "button";
    summaryBtn.className = "toolbar-button np-tb-btn np-tb-summary";
    summaryBtn.title = "Notes-Plus：查看本文 Notes Cards";
    summaryBtn.setAttribute("aria-label", summaryBtn.title);
    summaryBtn.appendChild(buildSummarySvg(doc));
    summaryBtn.addEventListener("click", () => {
      if (reader?.itemID) {
        void this.callbacks.onOpenSummaryForAttachment(Number(reader.itemID));
      }
    });
    group.appendChild(summaryBtn);

    // 5. Switch to Markdown in the shared Notes-Plus side panel (SVG icon)
    if (this.callbacks.onToggleMdPane) {
      const mdBtn = doc.createElement("button");
      mdBtn.type = "button";
      mdBtn.className = "toolbar-button np-tb-btn np-tb-md-pane";
      mdBtn.dataset.npRole = "md-pane";
      const isOpen = Boolean(this.callbacks.isMdPaneOpen?.(reader));
      mdBtn.classList.toggle("active", isOpen);
      mdBtn.title = "Notes-Plus：打开/收起右侧 MD / Summary / AI 共用面板";
      mdBtn.setAttribute("aria-label", mdBtn.title);
      mdBtn.appendChild(buildMdPaneSvg(doc));
      mdBtn.addEventListener("click", () => {
        const nextOpen = Boolean(this.callbacks.onToggleMdPane?.(reader));
        mdBtn.classList.toggle("active", nextOpen);
      });
      group.appendChild(mdBtn);
    }

    return group;
  }

  private promptMarkerOpacity(doc?: Document): void {
    const win = doc?.defaultView || Zotero.getMainWindow?.();
    const input = win?.prompt?.(
      "设置透明高亮画笔不透明度（5–100%，推荐 35%）：",
      String(this.inkMarkerOpacity),
    );
    if (input === null || input === undefined || !String(input).trim()) return;
    const parsed = Number(String(input).trim().replace(/%$/, ""));
    if (Number.isFinite(parsed)) {
      this.setInkMarkerOpacity(parsed);
    }
  }

  private readonly onCreateColorContextMenu = (event: {
    reader: any;
    doc?: Document;
    params?: any;
    append: (...items: any[]) => void;
  }) => {
    const { reader, doc, append } = event;
    const toolType = reader?._internalReader?._state?.tool?.type;
    if (toolType !== "ink" && toolType !== "eraser") return;
    if (reader?.type && reader.type !== "pdf") return;

    const modeItems: any[] = [
      {
        label: `Notes-Plus：透明高亮画笔（${this.inkMarkerOpacity}%）`,
        checked: this.inkMarkerEnabled,
        onCommand: () => {
          this.toggleInkMarker(reader);
        },
      },
      {
        label: "Notes-Plus：直线约束（Shift 可临时拉直线）",
        checked: this.straightInkEnabled,
        onCommand: () => {
          this.toggleStraightInk(reader);
        },
      },
      {
        label: "Notes-Plus：圆形画笔",
        checked: this.circleInkEnabled,
        onCommand: () => {
          this.toggleCircleInk(reader);
        },
      },
    ];
    append(...modeItems);

    if (this.inkMarkerEnabled) {
      const opacitySteps = [25, 35, 50, 65];
      append(
        ...opacitySteps.map((pct) => ({
          label: pct === 35 ? `透明画笔不透明度：${pct}%（推荐）` : `透明画笔不透明度：${pct}%`,
          checked: this.inkMarkerOpacity === pct,
          onCommand: () => {
            this.setInkMarkerOpacity(pct);
          },
        })),
        {
          label: "自定义透明画笔不透明度…",
          onCommand: () => {
            this.promptMarkerOpacity(doc || reader?._iframeWindow?.document);
          },
        },
      );
    }
  };

  private attachSidebarInkFilter(reader: any, doc: Document): void {
    if (this.sidebarObservedDocs.has(doc)) {
      this.syncReaderSidebarInk(reader, doc);
      return;
    }
    this.sidebarObservedDocs.add(doc);

    let scheduled = false;
    const scheduleSync = () => {
      if (scheduled) return;
      scheduled = true;
      const scheduleFn =
        doc.defaultView?.requestAnimationFrame ||
        ((cb: () => void) => setTimeout(cb, 0));
      scheduleFn(() => {
        scheduled = false;
        if (!this.started) return;
        this.syncReaderSidebarInk(reader, doc);
      });
    };

    const MutationObserverCtor =
      (doc.defaultView as any)?.MutationObserver || (globalThis as any).MutationObserver;
    let observer: MutationObserver | null = null;
    if (typeof MutationObserverCtor === "function" && doc.body) {
      const createdObserver: MutationObserver = new MutationObserverCtor(() => {
        scheduleSync();
      });
      createdObserver.observe(doc.body, { childList: true, subtree: true });
      observer = createdObserver;
    }

    this.syncReaderSidebarInk(reader, doc);
    this.cleanups.push(() => {
      try {
        observer?.disconnect();
      } catch {
        // ignore
      }
      this.sidebarObservedDocs.delete(doc);
      this.showSidebarInkOverride.delete(doc);
    });
  }

  private syncAllReaderSidebars(): void {
    for (const reader of Zotero.Reader?._readers ?? []) {
      const doc: Document | undefined = reader?._iframeWindow?.document;
      if (doc) this.syncReaderSidebarInk(reader, doc);
    }
  }

  private syncReaderSidebarInk(reader: any, doc: Document): void {
    const listEl = doc.getElementById?.("annotations");
    if (!listEl) return;

    // Combine reader's in-memory annotations with Zotero DB items so we also
    // detect extracted `annotationText` on straight-line ink excerpts (which
    // Zotero's `toJSONSync` omits from `ink` payloads).
    const annByKey = new Map<string, any>();
    for (const ann of reader?._internalReader?._state?.annotations ?? []) {
      if (ann?.id) annByKey.set(String(ann.id), ann);
    }
    try {
      const attachment = reader?.itemID ? Zotero.Items.get(reader.itemID) : null;
      for (const item of attachment?.getAnnotations?.(false) ?? []) {
        const key = String(item?.key || "");
        if (!key) continue;
        const existing = annByKey.get(key);
        const extractedText = String(item.annotationText || "").trim();
        if (existing) {
          if (extractedText && !existing.text) {
            annByKey.set(key, { ...existing, text: extractedText });
          }
        } else {
          annByKey.set(key, {
            id: key,
            type: item.annotationType,
            comment: item.annotationComment,
            text: item.annotationText,
            tags: item.getTags?.() || [],
          });
        }
      }
    } catch {
      // Fallback to reader state only
    }

    const cards = listEl.querySelectorAll?.(".annotation") ?? [];
    const showingOverride = Boolean(this.showSidebarInkOverride.get(doc));
    const shouldHide = this.hideSidebarInk && !showingOverride;
    let scatteredCount = 0;

    for (const card of cards) {
      const key = String(card.getAttribute?.("data-sidebar-annotation-id") || "");
      const ann = key ? annByKey.get(key) : undefined;
      if (ann && isScatteredInkAnnotation(ann)) {
        scatteredCount += 1;
        if (shouldHide) {
          if (card.getAttribute?.("data-np-hidden-ink") !== "1") {
            card.setAttribute("data-np-hidden-ink", "1");
          }
        } else if (card.getAttribute?.("data-np-hidden-ink") === "1") {
          card.removeAttribute("data-np-hidden-ink");
        }
      } else if (card.getAttribute?.("data-np-hidden-ink") === "1") {
        card.removeAttribute("data-np-hidden-ink");
      }
    }

    const container = doc.getElementById?.("annotationsView") || listEl.parentNode;
    if (!container) return;
    let bar = doc.querySelector?.(`.${SIDEBAR_INK_BAR_CLASS}`) as HTMLElement | null;

    if (!this.hideSidebarInk || scatteredCount === 0) {
      bar?.remove();
      return;
    }

    if (!bar) {
      bar = doc.createElement("div");
      bar.className = SIDEBAR_INK_BAR_CLASS;
      bar.setAttribute("role", "status");
      const textSpan = doc.createElement("span");
      textSpan.className = "np-sidebar-ink-label";
      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "np-sidebar-ink-toggle";
      toggleBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.showSidebarInkOverride.set(doc, !this.showSidebarInkOverride.get(doc));
        this.syncReaderSidebarInk(reader, doc);
      });
      bar.append(textSpan, toggleBtn);
      if (typeof (container as any).insertBefore === "function") {
        (container as any).insertBefore(bar, listEl);
      } else {
        (container as any).prepend?.(bar);
      }
    }

    const labelEl = bar.querySelector?.(".np-sidebar-ink-label");
    const btnEl = bar.querySelector?.(".np-sidebar-ink-toggle");
    if (labelEl) {
      labelEl.textContent = shouldHide
        ? `已隐藏 ${scatteredCount} 条零散画笔`
        : `已显示 ${scatteredCount} 条零散画笔`;
    }
    if (btnEl) {
      btnEl.textContent = shouldHide ? "显示" : "隐藏";
    }
  }

  private attachNormalInkButton(reader: any, doc: Document): void {
    if (this.inkToolbarDocs.has(doc)) return;
    this.inkToolbarDocs.add(doc);
    const onNativeToolbarClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest) return;

      // 1. Clicking Zotero's native Ink button exits Notes-Plus special brush modes
      //    and restores normal opaque freehand ink (width 2 / remembered normal preset).
      if (target.closest(".toolbar .toolbar-button.ink")) {
        if (!this.inkMarkerEnabled && !this.straightInkEnabled && !this.circleInkEnabled) return;
        event.preventDefault();
        event.stopPropagation();
        this.captureCurrentBrushPreset(reader);
        if (this.inkMarkerEnabled) {
          this.inkMarkerEnabled = false;
          setRawPref("annotation.inkMarkerDefault", false);
        }
        if (this.straightInkEnabled) {
          this.straightInkEnabled = false;
          setRawPref("annotation.straightInkDefault", false);
        }
        this.circleInkEnabled = false;
        const normal = this.getPresetAppearance("normal");
        this.setReaderTool(reader, "ink", normal.size, normal.color);
        this.updateToolbarStates();
        inkLog("native ink click: normal brush");
        return;
      }

      // 2. Clicking any other native Zotero tool button (Highlight, Underline, Note,
      //    Text, Area, Eraser, Hand, Pointer) deactivates Notes-Plus brush modes so
      //    toolbar highlights stay consistent without blocking Zotero's native action.
      if (
        target.closest(
          ".toolbar .toolbar-button.highlight, .toolbar .toolbar-button.underline, " +
            ".toolbar .toolbar-button.note, .toolbar .toolbar-button.text, " +
            ".toolbar .toolbar-button.area, .toolbar .toolbar-button.eraser, " +
            ".toolbar .toolbar-button.hand, .toolbar .toolbar-button.pointer",
        )
      ) {
        if (!this.inkMarkerEnabled && !this.straightInkEnabled && !this.circleInkEnabled) return;
        this.captureCurrentBrushPreset(reader);
        this.inkMarkerEnabled = false;
        this.straightInkEnabled = false;
        this.circleInkEnabled = false;
        this.updateToolbarStates();
        inkLog("native non-ink tool click: exited special brush modes");
      }
    };
    doc.addEventListener("click", onNativeToolbarClick, true);
    this.cleanups.push(() => {
      doc.removeEventListener("click", onNativeToolbarClick, true);
      this.inkToolbarDocs.delete(doc);
    });
  }

  private syncMarginButtonVisual(btn: HTMLButtonElement): void {
    const mode = getMarginPreferences().mode;
    const label = MARGIN_MODE_LABELS[mode];
    btn.title = `Notes-Plus 边注模式：${label}（点击切换）`;
    btn.setAttribute("aria-label", btn.title);
    btn.classList.toggle("active", mode !== "off");
    btn.replaceChildren(buildMarginModeSvg(btn.ownerDocument, mode));
  }

  private syncStraightInkButtonVisual(btn: HTMLButtonElement): void {
    const combo = this.straightInkEnabled && this.inkMarkerEnabled ? "（透明直线高亮）" : "";
    btn.title = `Notes-Plus 直线画笔${combo}：${this.straightInkEnabled ? "已开启" : "已关闭"}（点击直接启用；画墨迹时按住 Shift 也可临时拉直线）`;
    btn.setAttribute("aria-label", btn.title);
    btn.classList.toggle("active", this.straightInkEnabled);
    btn.style.color = this.straightInkEnabled ? this.straightInkColor : "";
    btn.replaceChildren(buildStraightInkSvg(btn.ownerDocument));
  }

  private syncInkMarkerButtonVisual(btn: HTMLButtonElement): void {
    btn.title = `Notes-Plus 透明高亮画笔：${this.inkMarkerEnabled ? "已开启" : "已关闭"}（不透明度 ${this.inkMarkerOpacity}%，右键可快速调整）`;
    btn.setAttribute("aria-label", btn.title);
    btn.classList.toggle("active", this.inkMarkerEnabled);
    btn.style.color = this.inkMarkerEnabled ? this.inkMarkerColor : "";
    const visualOpacity = Math.max(0.25, Math.min(0.85, this.inkMarkerOpacity / 100));
    btn.replaceChildren(
      createToolbarSvg(btn.ownerDocument, [
        { tag: "path", attrs: { d: "M2.5 11.5h15", "stroke-width": "6", opacity: String(visualOpacity) } },
        { tag: "path", attrs: { d: "M2.5 16h15", "stroke-width": "1.2" } },
      ]),
    );
  }

  private updateToolbarStates(): void {
    for (const reader of Zotero.Reader?._readers ?? []) {
      const doc: Document | undefined = reader?._iframeWindow?.document;
      if (!doc) continue;
      doc.querySelectorAll<HTMLButtonElement>('[data-np-role="margin-mode"]').forEach((btn) =>
        this.syncMarginButtonVisual(btn),
      );
      doc.querySelectorAll<HTMLButtonElement>('[data-np-role="straight-ink"]').forEach((btn) =>
        this.syncStraightInkButtonVisual(btn),
      );
      doc.querySelectorAll<HTMLButtonElement>('[data-np-role="ink-marker"]').forEach((btn) =>
        this.syncInkMarkerButtonVisual(btn),
      );
    }
  }

  private readonly onRenderTextSelectionPopup = (event: {
    reader: any;
    doc: Document;
    params: { annotation?: any };
    append: (...nodes: Node[]) => void;
  }) => {
    const { reader, doc, params, append } = event;
    const text = String(params?.annotation?.text || "").trim();
    if (!text) return;

    const bar = doc.createElement("div");
    bar.className = "np-selection-actions";
    bar.style.cssText =
      "display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 6px;border-top:1px solid rgba(127,127,127,0.22);margin-top:4px;font-size:12px;";

    const copyBtn = doc.createElement("button");
    copyBtn.type = "button";
    copyBtn.textContent = "复制";
    copyBtn.style.cssText =
      "padding:2px 8px;border-radius:4px;border:1px solid rgba(127,127,127,0.3);background:transparent;color:inherit;cursor:pointer;";
    copyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      copyTextToClipboard(text);
    });

    const resolveSelectionMeta = () => {
      const attachment = Zotero.Items.get(reader?.itemID);
      const topItem = attachment?.parentID ? Zotero.Items.get(attachment.parentID) : attachment;
      const title = String(topItem?.getDisplayTitle?.() || "文献");
      const pageLabel = String(
        params.annotation?.pageLabel ||
          (Number.isInteger(params.annotation?.position?.pageIndex)
            ? params.annotation.position.pageIndex + 1
            : ""),
      );
      const annKey = String(params.annotation?.key || "").trim();
      const qsParts: string[] = [];
      if (pageLabel) qsParts.push(`page=${encodeURIComponent(pageLabel)}`);
      if (annKey) qsParts.push(`annotation=${encodeURIComponent(annKey)}`);
      const link = attachment?.key
        ? `zotero://open-pdf/library/items/${attachment.key}${qsParts.length ? `?${qsParts.join("&")}` : ""}`
        : "";
      const libraryID = Number(attachment?.libraryID || Zotero.Libraries?.userLibraryID || 1);
      return { title, pageLabel, link, libraryID };
    };

    const buildLogPayload = () => {
      const { title, pageLabel, link, libraryID } = resolveSelectionMeta();
      const sourceLabel = `${title}${pageLabel ? ` p.${pageLabel}` : ""}`;
      const sourceRef = link ? `[${sourceLabel}](${link})` : sourceLabel;
      return {
        text: `${text} — ${sourceRef}`,
        comment: recoverGarbledPdfComment(String(params.annotation?.comment || "")),
        color: params.annotation?.color ? String(params.annotation.color) : undefined,
        libraryID,
      };
    };

    const buildQuoteMd = () => {
      const { title, pageLabel, link } = resolveSelectionMeta();
      return `> ${text.replace(/\n/g, "\n> ")}\n\n— [${title}${pageLabel ? ` p.${pageLabel}` : ""}](${link})`;
    };

    const buildSideMarkMd = () => {
      const { title, pageLabel, link } = resolveSelectionMeta();
      return formatSelectionForSideMark({
        text,
        comment: recoverGarbledPdfComment(String(params.annotation?.comment || "")),
        title,
        pageLabel,
        link,
        annotationType: params.annotation?.type ? String(params.annotation.type) : undefined,
        color: params.annotation?.color ? String(params.annotation.color) : undefined,
        dateTs: Date.now(),
      });
    };

    const copyMdBtn = doc.createElement("button");
    copyMdBtn.type = "button";
    copyMdBtn.textContent = "复制引用 MD";
    copyMdBtn.style.cssText = copyBtn.style.cssText;
    copyMdBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      copyTextToClipboard(buildQuoteMd());
    });

    bar.append(copyBtn, copyMdBtn);

    if (this.callbacks.onInsertMarkdownToMdPane) {
      const insertMdBtn = doc.createElement("button");
      insertMdBtn.type = "button";
      insertMdBtn.textContent = "写入右侧 MD";
      insertMdBtn.style.cssText = copyBtn.style.cssText;
      insertMdBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.callbacks.onInsertMarkdownToMdPane?.(reader, buildSideMarkMd());
      });
      bar.appendChild(insertMdBtn);
    }

    if (this.callbacks.onWriteSelectionToLog) {
      const writeLogBtn = doc.createElement("button");
      writeLogBtn.type = "button";
      writeLogBtn.dataset.npRole = "selection-write-log";
      writeLogBtn.textContent = "写入日志";
      writeLogBtn.style.cssText = copyBtn.style.cssText;
      writeLogBtn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (writeLogBtn.disabled) return;
        writeLogBtn.disabled = true;
        writeLogBtn.textContent = "写入中…";
        try {
          await this.callbacks.onWriteSelectionToLog?.(reader, buildLogPayload());
          writeLogBtn.textContent = "已写入 ✓";
          setTimeout(() => {
            writeLogBtn.textContent = "写入日志";
            writeLogBtn.disabled = false;
          }, 1200);
        } catch (err) {
          Zotero?.logError?.(err);
          writeLogBtn.textContent = "写入失败";
          setTimeout(() => {
            writeLogBtn.textContent = "写入日志";
            writeLogBtn.disabled = false;
          }, 1500);
        }
      });
      bar.appendChild(writeLogBtn);
    }

    if (this.callbacks.onSendToMemory) {
      const memWrap = doc.createElement("span");
      memWrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;position:relative;";
      const memBtn = doc.createElement("button");
      memBtn.type = "button";
      memBtn.dataset.npRole = "selection-send-memory";
      memBtn.textContent = "记入记忆 ▾";
      memBtn.style.cssText = copyBtn.style.cssText;

      const picker = doc.createElement("div");
      picker.style.cssText =
        "display:none;flex-wrap:wrap;gap:4px;padding:4px 6px;margin-top:4px;width:100%;border-top:1px dashed rgba(127,127,127,0.22);";
      for (const def of MEMORY_STANDARD_FACETS) {
        const pill = doc.createElement("button");
        pill.type = "button";
        pill.textContent = `+ ${def.label}`;
        pill.style.cssText =
          "padding:2px 7px;border-radius:999px;border:1px solid rgba(127,127,127,0.35);background:transparent;color:inherit;cursor:pointer;font-size:11px;";
        pill.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const { pageLabel } = resolveSelectionMeta();
          const note = recoverGarbledPdfComment(String(params.annotation?.comment || "")).trim();
          void this.callbacks.onSendToMemory?.(reader, def.facet, {
            snippet: text,
            pageLabel: pageLabel || undefined,
            note: note || undefined,
          });
        });
        picker.appendChild(pill);
      }

      memBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isOpen = picker.style.display === "flex";
        picker.style.display = isOpen ? "none" : "flex";
      });

      memWrap.appendChild(memBtn);
      bar.appendChild(memWrap);
      bar.appendChild(picker);
    }

    append(bar);
  };

  private readonly onCreateAnnotationContextMenu = (event: {
    reader: any;
    params: { ids: string[]; currentID?: string };
    append: (item: any) => void;
  }) => {
    const { reader, params, append } = event;
    const keys = (params?.ids || []).filter(Boolean);
    if (!keys.length || !reader?.itemID) return;

    const attachmentID = Number(reader.itemID);
    const attachment = Zotero.Items.get(attachmentID);
    const allAnnotations = attachment?.getAnnotations?.(false) || [];
    const selectedItems = allAnnotations.filter((item: any) => keys.includes(String(item.key)));
    if (!selectedItems.length) return;

    const selectedIDs = selectedItems.map((i: any) => Number(i.id));
    const hasHighlightOrUnderline = selectedItems.some((i: any) =>
      ["highlight", "underline"].includes(i.annotationType),
    );
    const allInk = selectedItems.length >= 2 && selectedItems.every((i: any) => i.annotationType === "ink");
    const hasInk = selectedItems.some((i: any) => i.annotationType === "ink");

    append({
      label: "Notes-Plus：在边注中显示并编辑",
      onCommand: () => {
        void this.callbacks.onRevealInMargin(reader, keys);
      },
    });

    append({
      label: "Notes-Plus：复制完整 Markdown",
      onCommand: async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const md = records.map((r) => formatSingleRecordMarkdown(r)).join("\n\n---\n\n");
        copyTextToClipboard(md);
      },
    });

    if (this.callbacks.onInsertRecordsToMdPane || this.callbacks.onInsertMarkdownToMdPane) {
      append({
        label: "Notes-Plus：写入右侧 Markdown 笔记",
        onCommand: async () => {
          const records = await this.itemsToSummaryRecords(selectedItems, attachment);
          if (this.callbacks.onInsertRecordsToMdPane) {
            await this.callbacks.onInsertRecordsToMdPane(reader, records);
          } else {
            const md = records.map((r) => formatRecordForSideMark(r)).join("\n\n\n");
            await this.callbacks.onInsertMarkdownToMdPane?.(reader, md);
          }
        },
      });
    }

    if (this.callbacks.onSendToMemory) {
      const buildSnippetPayload = async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const snippets = records
          .map((r) => {
            const parts: string[] = [];
            if (r.text?.trim()) parts.push(r.text.trim());
            if (r.comment?.trim()) parts.push(`思考：${r.comment.trim()}`);
            if (r.pageLabel) parts.push(`[p.${r.pageLabel}]`);
            return parts.join(" ");
          })
          .filter(Boolean);
        return {
          snippet: snippets.join("\n"),
          pageLabel: records.length === 1 ? records[0].pageLabel : undefined,
        };
      };

      append({
        label: "Notes-Plus：记入研究记忆",
        children: [
          ...MEMORY_STANDARD_FACETS.map((def) => ({
            label: `写入「${def.label}」`,
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, def.facet, payload);
            },
          })),
          {
            label: "✨ AI 自动匹配维度并融合迭代",
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, "overview", {
                ...payload,
                autoAiMerge: true,
              });
            },
          },
        ],
      });
    }

    if (hasHighlightOrUnderline) {
      const targetType = selectedItems[0].annotationType === "highlight" ? "underline" : "highlight";
      append({
        label: targetType === "underline" ? "Notes-Plus：转为下划线" : "Notes-Plus：转为高亮",
        onCommand: () => {
          void this.store.convertAnnotationType(selectedIDs, targetType);
        },
      });
    }

    if (this.callbacks.onSendToMemory) {
      const buildSnippetPayload = async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const snippets = records
          .map((r) => {
            const parts: string[] = [];
            if (r.text?.trim()) parts.push(r.text.trim());
            if (r.comment?.trim()) parts.push(`思考：${r.comment.trim()}`);
            if (r.pageLabel) parts.push(`[p.${r.pageLabel}]`);
            return parts.join(" ");
          })
          .filter(Boolean);
        return {
          snippet: snippets.join("\n"),
          pageLabel: records.length === 1 ? records[0].pageLabel : undefined,
        };
      };

      append({
        label: "Notes-Plus：记入研究记忆",
        children: [
          ...MEMORY_STANDARD_FACETS.map((def) => ({
            label: `写入「${def.label}」`,
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, def.facet, payload);
            },
          })),
          {
            label: "✨ AI 自动匹配维度并融合迭代",
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, "overview", {
                ...payload,
                autoAiMerge: true,
              });
            },
          },
        ],
      });
    }

    append({
      label: "Notes-Plus：批量添加标签…",
      onCommand: () => {
        const win = reader?._iframeWindow || Zotero.getMainWindow?.();
        const input = win?.prompt?.("输入要添加的标签（逗号分隔）：", "");
        if (input) {
          void this.store.batchUpdateTags(selectedIDs, "add", parseTagList(input));
        }
      },
    });

    if (selectedItems.length >= 2) {
      append({
        label: "Notes-Plus：合并选中标注（合并原文/批注/位置）",
        onCommand: async () => {
          try {
            await this.store.mergeAnnotations(selectedIDs, { reader });
          } catch (error) {
            Zotero.getMainWindow?.()?.alert?.(String((error as Error)?.message || error));
          }
        },
      });
      append({
        label: "Notes-Plus：汇总选中标注为独立笔记",
        onCommand: async () => {
          const records = await this.itemsToSummaryRecords(selectedItems, attachment);
          await this.store.createMergedZoteroNote(records, "合并标注笔记");
        },
      });
    }

    if (this.callbacks.onSendToMemory) {
      const buildSnippetPayload = async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const snippets = records
          .map((r) => {
            const parts: string[] = [];
            if (r.text?.trim()) parts.push(r.text.trim());
            if (r.comment?.trim()) parts.push(`思考：${r.comment.trim()}`);
            if (r.pageLabel) parts.push(`[p.${r.pageLabel}]`);
            return parts.join(" ");
          })
          .filter(Boolean);
        return {
          snippet: snippets.join("\n"),
          pageLabel: records.length === 1 ? records[0].pageLabel : undefined,
        };
      };

      append({
        label: "Notes-Plus：记入研究记忆",
        children: [
          ...MEMORY_STANDARD_FACETS.map((def) => ({
            label: `写入「${def.label}」`,
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, def.facet, payload);
            },
          })),
          {
            label: "✨ AI 自动匹配维度并融合迭代",
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, "overview", {
                ...payload,
                autoAiMerge: true,
              });
            },
          },
        ],
      });
    } else if (selectedItems.length === 1 && selectedItems[0].isEditable?.() !== false) {
      const sortedEditable = allAnnotations
        .filter((a: any) => !a.deleted && a.isEditable?.() !== false)
        .sort((a: any, b: any) =>
          String(a.annotationSortIndex || "").localeCompare(String(b.annotationSortIndex || "")) ||
          Number(a.id) - Number(b.id),
        );
      const curIdx = sortedEditable.findIndex((a: any) => Number(a.id) === selectedIDs[0]);
      const prevAnn = curIdx > 0 ? sortedEditable[curIdx - 1] : null;
      const nextAnn =
        curIdx >= 0 && curIdx + 1 < sortedEditable.length ? sortedEditable[curIdx + 1] : null;

      if (prevAnn) {
        append({
          label: "Notes-Plus：与上一条标注合并",
          onCommand: async () => {
            try {
              await this.store.mergeAnnotations([Number(prevAnn.id), selectedIDs[0]], { reader });
            } catch (error) {
              Zotero.getMainWindow?.()?.alert?.(String((error as Error)?.message || error));
            }
          },
        });
      }
      if (nextAnn) {
        append({
          label: "Notes-Plus：与下一条标注合并",
          onCommand: async () => {
            try {
              await this.store.mergeAnnotations([selectedIDs[0], Number(nextAnn.id)], { reader });
            } catch (error) {
              Zotero.getMainWindow?.()?.alert?.(String((error as Error)?.message || error));
            }
          },
        });
      }
    }

    if (allInk) {
      append({
        label: "Notes-Plus：合并选中墨迹标注",
        onCommand: async () => {
          try {
            await this.store.mergeAnnotations(selectedIDs, { reader });
          } catch (error) {
            Zotero.getMainWindow?.()?.alert?.(String((error as Error)?.message || error));
          }
        },
      });
    }

    if (this.callbacks.onSendToMemory) {
      const buildSnippetPayload = async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const snippets = records
          .map((r) => {
            const parts: string[] = [];
            if (r.text?.trim()) parts.push(r.text.trim());
            if (r.comment?.trim()) parts.push(`思考：${r.comment.trim()}`);
            if (r.pageLabel) parts.push(`[p.${r.pageLabel}]`);
            return parts.join(" ");
          })
          .filter(Boolean);
        return {
          snippet: snippets.join("\n"),
          pageLabel: records.length === 1 ? records[0].pageLabel : undefined,
        };
      };

      append({
        label: "Notes-Plus：记入研究记忆",
        children: [
          ...MEMORY_STANDARD_FACETS.map((def) => ({
            label: `写入「${def.label}」`,
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, def.facet, payload);
            },
          })),
          {
            label: "✨ AI 自动匹配维度并融合迭代",
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, "overview", {
                ...payload,
                autoAiMerge: true,
              });
            },
          },
        ],
      });
    }

    if (hasInk) {
      append({
        label: "Notes-Plus：提取墨迹下方 PDF 文字",
        onCommand: async () => {
          for (const item of selectedItems) {
            if (item.annotationType === "ink") {
              await this.store.extractInkTextFromReader(reader, String(item.key));
            }
          }
        },
      });
    }

    if (this.callbacks.onSendToMemory) {
      const buildSnippetPayload = async () => {
        const records = await this.itemsToSummaryRecords(selectedItems, attachment);
        const snippets = records
          .map((r) => {
            const parts: string[] = [];
            if (r.text?.trim()) parts.push(r.text.trim());
            if (r.comment?.trim()) parts.push(`思考：${r.comment.trim()}`);
            if (r.pageLabel) parts.push(`[p.${r.pageLabel}]`);
            return parts.join(" ");
          })
          .filter(Boolean);
        return {
          snippet: snippets.join("\n"),
          pageLabel: records.length === 1 ? records[0].pageLabel : undefined,
        };
      };

      append({
        label: "Notes-Plus：记入研究记忆",
        children: [
          ...MEMORY_STANDARD_FACETS.map((def) => ({
            label: `写入「${def.label}」`,
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, def.facet, payload);
            },
          })),
          {
            label: "✨ AI 自动匹配维度并融合迭代",
            onCommand: async () => {
              const payload = await buildSnippetPayload();
              await this.callbacks.onSendToMemory?.(reader, "overview", {
                ...payload,
                autoAiMerge: true,
              });
            },
          },
        ],
      });
    }

    // Quick color submenu items
    append({
      label: "Notes-Plus：快速更换颜色（循环下一色）",
      onCommand: () => {
        const currentHex = String(selectedItems[0]?.annotationColor || "#ffd400").toLowerCase();
        const idx = ZOTERO_COLORS.findIndex((c) => c.hex === currentHex);
        const nextHex = ZOTERO_COLORS[(idx + 1) % ZOTERO_COLORS.length].hex;
        void this.store.batchUpdateColor(selectedIDs, nextHex);
      },
    });
  };

  private async itemsToSummaryRecords(items: any[], attachment: any): Promise<SummaryRecord[]> {
    const topItem = attachment?.parentID ? Zotero.Items.get(attachment.parentID) : attachment;
    const parentTitle = String(topItem?.getDisplayTitle?.() || "未命名文献");
    return Promise.all(
      items.map(async (item) => {
        const imagePath = await getAnnotationImagePathAsync(item);
        const rawComment = String(item.annotationComment || "");
        const comment = recoverGarbledPdfComment(rawComment);
        return {
          uid: `${item.libraryID}:${item.key}`,
          itemID: Number(item.id),
          key: String(item.key),
          libraryID: Number(item.libraryID),
          attachmentID: attachment ? Number(attachment.id) : undefined,
          attachmentKey: attachment ? String(attachment.key) : undefined,
          parentItemID: topItem ? Number(topItem.id) : undefined,
          parentTitle,
          authors: [],
          authorDisplay: "",
          year: "",
          collectionKeys: [],
          format: "PDF" as const,
          annotationType: item.annotationType || "highlight",
          color: String(item.annotationColor || "#ffd400"),
          text: String(item.annotationText || ""),
          comment,
          commentGarbled: comment !== rawComment,
          tags: (item.getTags?.() || []).map((t: any) => t.tag).filter(Boolean),
          pageLabel: String(item.annotationPageLabel || ""),
          sortIndex: String(item.annotationSortIndex || ""),
          imagePath,
          dateAdded: Date.parse(item.dateAdded || "") || 0,
          dateModified: Date.parse(item.dateModified || "") || 0,
          readOnly: item.isEditable?.() === false,
        };
      }),
    );
  }

  /**
   * Constrains ink strokes to clean straight lines while Shift is held, or
   * whenever the "直线约束" toolbar toggle is enabled.
   *
   * Zotero's `PDFView` registers its pointermove listener inside `_init()`
   * (`this._handlePointerMove.bind(this)`), so replacing the instance property
   * afterwards never reaches the listener — the bound original keeps running.
   * We therefore hook the DOM events directly:
   * - Bubble-phase `pointermove` (registered after Zotero's `_init()`) runs
   *   after Zotero appends the latest sample, collapses the live stroke in
   *   place, and triggers a redraw of the active page.
   * - Capture-phase `keydown` snaps an in-progress stroke immediately if the
   *   user presses Shift mid-drag.
   * - Capture-phase `pointerup` runs right before Zotero's `_handlePointerUp`
   *   commits the stroke (`smoothPath`), guaranteeing the saved path is straight.
   */
  private async attachStraightInkHook(reader: any): Promise<void> {
    try {
      await reader?._initPromise;
      const internal = reader?._internalReader;
      if (!internal) return;
      await Promise.all([
        this.attachStraightInkToView(internal._primaryView, reader),
        this.attachStraightInkToView(internal._secondaryView, reader),
      ]);
    } catch {
      // Ignore if reader closed before init finished
    }
  }

  private async attachStraightInkToView(view: any, reader?: any): Promise<void> {
    try {
      if (!view) return;
      if (view.initializedPromise) {
        await view.initializedPromise;
      }
      if (this.patchedViews.has(view) || view[PATCHED_INK_FLAG]) return;

      const pdfWin = view._iframeWindow;
      if (!pdfWin?.addEventListener) return;

      this.patchedViews.add(view);
      view[PATCHED_INK_FLAG] = true;

      const self = this;
      const uninstallMarkerRendering = installInkMarkerRendering(view);

      // Track the active in-progress stroke so straight lines and circles keep
      // exact geometry (undoing Zotero's Chaikin smoothing bloat on commit) and
      // never lose their origin point when circle mode replaces `paths[0]`.
      let activeStrokeOrigin: [number, number] | null = null;
      let activeStrokeShape: "line" | "circle" | null = null;
      let activeStrokeFinalPath: number[] | null = null;
      let shiftHeld = false;

      const setShift = (value: boolean) => {
        shiftHeld = value;
        self.shiftPressedGlobal = value;
      };

      const redrawActionPage = (action: any): void => {
        try {
          const pageIndex = action?.annotation?.position?.pageIndex;
          if (typeof pageIndex === "number") {
            view._render?.([pageIndex]);
          } else {
            view._render?.();
          }
        } catch {
          // Never disrupt native pointer handling
        }
      };

      const resolvePointerPdfPoint = (
        ev: PointerEvent,
        pageIndex?: number,
      ): [number, number] | null => {
        try {
          const pos =
            (typeof pageIndex === "number"
              ? view.pointerEventToAltPosition?.(ev, pageIndex)
              : null) || view.pointerEventToPosition?.(ev);
          const rect = pos?.rects?.[0];
          if (Array.isArray(rect) && Number.isFinite(rect[0]) && Number.isFinite(rect[1])) {
            return [Number(rect[0]), Number(rect[1])];
          }
        } catch {
          // Fallback to existing path end point
        }
        return null;
      };

      // The transparent brush and geometric shape metadata must be written
      // before Zotero commits the annotation. Both `_onAddAnnotation` and
      // `_onUpdateAnnotations` are plain instance properties on `PDFView`.
      const originalAddAnnotation = view._onAddAnnotation;
      const originalUpdateAnnotations = view._onUpdateAnnotations;

      const stampInkAdd = (annotation: any): void => {
        if (!annotation || annotation.type !== "ink" || !annotation.position) return;
        if (
          activeStrokeFinalPath &&
          Array.isArray(annotation.position.paths) &&
          annotation.position.paths.length > 0
        ) {
          annotation.position.paths[0] = activeStrokeFinalPath.slice();
        }
        if (activeStrokeShape) {
          annotation.position.shape = activeStrokeShape;
        }
        if (self.inkMarkerEnabled) {
          if (setMarkerPosition(annotation.position, self.inkMarkerOpacity)) {
            inkLog(`ink add stamped opacity=${self.inkMarkerOpacity}`);
          }
        }
        self.savePresetAppearance(
          self.getActiveBrushKind(),
          annotation.color,
          Number(annotation.position.width),
        );
        self.updateToolbarStates();
        activeStrokeOrigin = null;
        activeStrokeShape = null;
        activeStrokeFinalPath = null;
      };

      const stampMarkerUpdate = (payload: any): void => {
        if (!self.inkMarkerEnabled) return;
        if (!payload?.position) return;
        const isInk =
          payload.type === "ink" ||
          (view._annotations ?? []).some((a: any) => a.id === payload.id && a.type === "ink");
        if (!isInk) return;
        if (setMarkerPosition(payload.position, self.inkMarkerOpacity)) {
          inkLog(`ink update stamped opacity=${self.inkMarkerOpacity}`);
        }
      };

      if (typeof originalAddAnnotation === "function") {
        view._onAddAnnotation = function (annotation: any, ...rest: any[]) {
          stampInkAdd(annotation);
          return originalAddAnnotation.apply(this, [annotation, ...rest]);
        };
      }
      if (typeof originalUpdateAnnotations === "function") {
        view._onUpdateAnnotations = function (annotations: any) {
          for (const payload of annotations ?? []) stampMarkerUpdate(payload);
          return originalUpdateAnnotations.apply(this, [annotations]);
        };
      }

      const constrainActiveStroke = (redraw: boolean, overrideEnd?: [number, number]): boolean => {
        const action = view.action ?? view._action;
        if (!action || action.type !== "ink") return false;
        const pos = action.annotation?.position;
        const paths = pos?.paths;
        if (!Array.isArray(paths) || !paths.length) return false;
        const path = paths[paths.length - 1];
        if (!Array.isArray(path) || path.length < 2) return false;
        if (!activeStrokeOrigin) {
          activeStrokeOrigin = [path[0], path[1]];
        }
        let changed = false;
        if (self.circleInkEnabled) {
          const endPt =
            overrideEnd ??
            (path.length >= 4 ? ([path[path.length - 2], path[path.length - 1]] as [number, number]) : null);
          if (endPt) {
            updateInkPath(path, endPt, "circle", activeStrokeOrigin);
            pos.shape = "circle";
            activeStrokeShape = "circle";
            changed = true;
          }
        } else if (constrainInkPathToLine(path, overrideEnd, activeStrokeOrigin)) {
          pos.shape = "line";
          activeStrokeShape = "line";
          changed = true;
        }
        if (changed && redraw) {
          redrawActionPage(action);
        }
        return changed;
      };

      const isShiftKey = (ev: KeyboardEvent) =>
        ev.key === "Shift" || ev.code === "ShiftLeft" || ev.code === "ShiftRight";
      const onKeyEvent = (ev: KeyboardEvent) => {
        if (!isShiftKey(ev)) return;
        const pressed = ev.type === "keydown";
        setShift(pressed);
        if (pressed) {
          constrainActiveStroke(true);
        }
      };
      const onBlur = () => {
        setShift(false);
      };
      const onPointerEvent = (ev: PointerEvent) => {
        if (typeof ev.shiftKey === "boolean") setShift(ev.shiftKey);
      };

      // Bubble-phase mousedown runs right after Zotero's capture-phase
      // `_handlePointerDown` creates `action = { type: 'ink', annotation }`.
      const onMouseDownBubble = (ev: MouseEvent) => {
        if (typeof ev.shiftKey === "boolean") setShift(ev.shiftKey);
        activeStrokeOrigin = null;
        activeStrokeShape = null;
        activeStrokeFinalPath = null;
        const action = view.action ?? view._action;
        if (action?.type !== "ink") return;
        const pos = action.annotation?.position;
        const firstPath = pos?.paths?.[0];
        if (Array.isArray(firstPath) && firstPath.length >= 2) {
          activeStrokeOrigin = [firstPath[0], firstPath[1]];
        }
        // Immediately dismiss any pending straight-line finish prompt when the
        // user starts drawing another line (matches Obsidian My Zotero UX).
        if (self.straightInkEnabled || shiftHeld) {
          const attachmentID = Number(reader?.itemID || 0);
          if (attachmentID) self.hideLineWorkflowPrompt(reader, attachmentID);
        }
        // Stamp marker metadata on pointerdown so even the initial dot renders
        // transparently without an opaque flash.
        if (self.inkMarkerEnabled && setMarkerPosition(pos, self.inkMarkerOpacity)) {
          redrawActionPage(action);
        }
      };

      const onConstrainPointerMove = (ev: PointerEvent) => {
        onPointerEvent(ev);
        const action = view.action ?? view._action;
        if (action?.type !== "ink") return;
        const pos = action.annotation?.position;
        let needsRedraw = false;
        if (self.inkMarkerEnabled && pos && !pos.npMarker) {
          if (setMarkerPosition(pos, self.inkMarkerOpacity)) {
            needsRedraw = true;
          }
        }
        if (self.circleInkEnabled) {
          const endPt = resolvePointerPdfPoint(ev, pos?.pageIndex) ?? undefined;
          if (constrainActiveStroke(false, endPt)) needsRedraw = true;
        } else if (self.straightInkEnabled || shiftHeld) {
          if (constrainActiveStroke(false)) needsRedraw = true;
        }
        if (needsRedraw) {
          redrawActionPage(action);
        }
      };

      const onPointerUpCapture = (ev: PointerEvent) => {
        onPointerEvent(ev);
        const action = view.action ?? view._action;
        if (action?.type !== "ink") return;
        const pos = action.annotation?.position;
        if (self.inkMarkerEnabled && pos) {
          setMarkerPosition(pos, self.inkMarkerOpacity);
        }
        const isConstrained =
          self.circleInkEnabled ||
          self.straightInkEnabled ||
          shiftHeld ||
          activeStrokeShape !== null;
        if (isConstrained && Array.isArray(pos?.paths) && pos.paths.length > 0) {
          const finalPt = resolvePointerPdfPoint(ev, pos.pageIndex) ?? undefined;
          if (constrainActiveStroke(false, finalPt)) {
            activeStrokeFinalPath = roundInkPath(pos.paths[pos.paths.length - 1]);
          }
        }
        // Prevent Zotero's 10-second / 50pt auto-merge from silently fusing
        // separate straight-line excerpts or mixing opaque & transparent strokes.
        if (self.inkMarkerEnabled || isConstrained) {
          try {
            view._lastAddedInkAnnotationID = null;
          } catch {
            // ignore
          }
        }
      };

      pdfWin.addEventListener("keydown", onKeyEvent, true);
      pdfWin.addEventListener("keyup", onKeyEvent, true);
      pdfWin.addEventListener("blur", onBlur);
      pdfWin.addEventListener("pointerdown", onPointerEvent, true);
      pdfWin.addEventListener("pointermove", onPointerEvent, true);
      pdfWin.addEventListener("pointerup", onPointerUpCapture, true);
      // Bubble phase, registered after Zotero's own listeners → runs right after them
      pdfWin.addEventListener("mousedown", onMouseDownBubble);
      pdfWin.addEventListener("pointermove", onConstrainPointerMove);
      this.cleanups.push(() => {
        pdfWin.removeEventListener("keydown", onKeyEvent, true);
        pdfWin.removeEventListener("keyup", onKeyEvent, true);
        pdfWin.removeEventListener("blur", onBlur);
        pdfWin.removeEventListener("pointerdown", onPointerEvent, true);
        pdfWin.removeEventListener("pointermove", onPointerEvent, true);
        pdfWin.removeEventListener("pointerup", onPointerUpCapture, true);
        pdfWin.removeEventListener("mousedown", onMouseDownBubble);
        pdfWin.removeEventListener("pointermove", onConstrainPointerMove);
        if (typeof originalAddAnnotation === "function") view._onAddAnnotation = originalAddAnnotation;
        if (typeof originalUpdateAnnotations === "function") {
          view._onUpdateAnnotations = originalUpdateAnnotations;
        }
        uninstallMarkerRendering();
        delete view[PATCHED_INK_FLAG];
      });
    } catch {
      // Ignore if view closed before init finished
    }
  }
}
