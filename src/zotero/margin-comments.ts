/**
 * Pillar 2: 侧边显示注释 (Margin Comments for PDF & EPUB)
 * Migrated from My Zotero (`obsidian-margin-comments.js`,
 * `obsidian-epub-margin-comments.js`, `margin-comment-layout.mjs`),
 * adapted natively for Zotero 7/8/9/10 readers.
 */

import { ADDON_CONFIG, MarginDisplayMode } from "../core/constants";
import { isScatteredInkAnnotation } from "../core/ink-marker";
import {
  computeAnnotationAnchor,
  computePreviewLines,
  distributeMarginComments,
  layoutMarginCards,
  MarginPositionedItem,
} from "../core/margin-layout";
import { renderMarkdownInto } from "../core/markdown";
import {
  getMarginPreferences,
  getRawPref,
  MarginPreferences,
  onPrefChange,
  saveMarginWidth,
} from "../core/prefs";
import { AnnotationStore, copyTextToClipboard, MarginAnnotation } from "./annotation-store";

const STYLE_ID = "np-margin-comments-style";
const EPUB_STYLE_ID = "np-epub-margin-comments-style";
const LAYER_CLASS = "np-margin-comments-layer";
const GUTTER = 24;
const PADDING = 8;
const GAP = 8;
const PREVIEW_LINE_HEIGHT = 18;

const MARGIN_STYLES = `
.pdfViewer.np-margin-comments-enabled { padding-inline: 0 !important; }
.pdfViewer.np-margin-comments-enabled .page { margin-left: auto !important; margin-right: auto !important; }
.pdfViewer .page.np-mc-page-host { overflow: visible !important; }
.np-margin-comments-layer { position: absolute; top: 0; left: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 2; }
.np-mc-margin-background { position: absolute; top: 0; height: 100%; box-sizing: border-box; background: var(--material-background, transparent); pointer-events: none; }
.np-mc-margin-background-left { border-right: 1px solid rgba(127, 127, 127, 0.25); }
.np-mc-margin-background-right { border-left: 1px solid rgba(127, 127, 127, 0.25); }
.np-mc-divider-handle { position: absolute; top: 0; bottom: 0; width: 12px; margin-left: -6px; z-index: 5; cursor: col-resize; pointer-events: auto; touch-action: none; }
.np-mc-divider-handle::after { content: ""; position: absolute; top: 0; bottom: 0; left: 5px; width: 2px; background: rgba(127, 127, 127, 0.35); transition: opacity .15s, background .15s; }
.np-mc-divider-handle:hover::after, .np-mc-divider-handle.np-mc-dragging::after { background: #4f46e5; opacity: 0.95; }
.np-mc-lines { position: absolute; inset: 0 auto auto 0; overflow: visible; pointer-events: none; }
.np-mc-line { fill: none; stroke: #888; stroke-width: 1.3; stroke-dasharray: 5 4; opacity: 0.92; vector-effect: non-scaling-stroke; }
.np-mc-line.np-mc-selected { stroke: var(--np-mc-color, #111); stroke-width: 1.8; stroke-dasharray: none; }
.np-mc-annotation-frame { fill: none; stroke: #888; stroke-width: 1.2; stroke-dasharray: 5 4; opacity: 0.85; vector-effect: non-scaling-stroke; }
.np-mc-annotation-frame.np-mc-selected { stroke: var(--np-mc-color, #111); stroke-width: 1.7; stroke-dasharray: none; }
.np-mc-card { position: absolute; box-sizing: border-box; width: 100%; min-height: 36px; padding: 6px 8px; border: 1.25px solid rgba(20, 20, 24, 0.72); border-radius: 3px; background: var(--material-sidepane, #ffffff); color: var(--fill-primary, #1a1a1f); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06); font: var(--np-mc-font-size, 13px)/1.45 system-ui, -apple-system, "PingFang SC", sans-serif; pointer-events: auto; transition: border-color .12s, box-shadow .12s; }
.np-mc-card-left { border-right: 3.5px solid var(--np-mc-color, #ffd400); }
.np-mc-card-right { border-left: 3.5px solid var(--np-mc-color, #ffd400); }
.np-mc-card:hover, .np-mc-card.np-mc-active { border-color: var(--np-mc-color, #111); box-shadow: 0 3px 10px rgba(0, 0, 0, 0.14); z-index: 4; }
.np-mc-preview { width: 100%; overflow: hidden; line-height: 1.45; overflow-wrap: anywhere; cursor: text; user-select: text !important; }
.np-mc-preview > :first-child { margin-top: 0 !important; }
.np-mc-preview > :last-child { margin-bottom: 0 !important; }
.np-mc-preview p { margin: 0 0 0.4em; }
.np-mc-preview h1, .np-mc-preview h2, .np-mc-preview h3 { margin: 0.35em 0 0.2em; font-weight: 700; line-height: 1.3; font-size: 1.08em; }
.np-mc-preview code { padding: 0.05em 0.25em; border-radius: 3px; background: rgba(127, 127, 127, 0.16); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
.np-mc-preview pre { margin: 0.25em 0; padding: 0.4em 0.5em; border-radius: 4px; background: rgba(127, 127, 127, 0.14); white-space: pre-wrap; overflow-x: auto; }
.np-mc-preview pre code { padding: 0; background: transparent; }
.np-mc-preview ul, .np-mc-preview ol { margin: 0.2em 0 0.35em; padding-left: 1.35em; }
.np-mc-preview blockquote { margin: 0.2em 0; padding-left: 0.6em; border-left: 2px solid #888; opacity: 0.85; }
.np-mc-preview mark, .np-mc-preview mark.np-hl { padding: 0 0.14em; background: #fef08a; color: #111; border-radius: 2px; }
.np-mc-preview img.np-md-img { display: block; max-width: 100%; height: auto; border-radius: 4px; margin: 4px 0; }
.np-mc-preview .np-code-wrap { margin: 4px 0; border: 1px solid rgba(127, 127, 127, 0.24); border-radius: 5px; overflow: hidden; }
.np-mc-preview .np-code-header { display: flex; justify-content: space-between; padding: 2px 6px; background: rgba(127, 127, 127, 0.1); font-size: 10px; opacity: 0.8; }
.np-mc-preview .np-code-copy { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 10px; }
.np-mc-preview .np-code-pre { margin: 0; padding: 5px 6px; background: transparent; }
.np-mc-preview .np-tok-kw { color: #7c3aed; font-weight: 600; }
.np-mc-preview .np-tok-str { color: #059669; }
.np-mc-preview .np-tok-num { color: #d97706; }
.np-mc-preview .np-tok-com { color: #9ca3af; font-style: italic; }
.np-mc-preview .np-tok-fn { color: #2563eb; }
.np-mc-preview .np-tok-attr { color: #0284c7; }
.np-mc-preview .np-math-block { margin: 4px 0; overflow-x: auto; text-align: center; }
.np-mc-preview .np-math-inline { display: inline-block; padding: 0 1px; }
.np-mc-preview .np-mermaid-wrap { margin: 4px 0; border: 1px solid rgba(127, 127, 127, 0.24); border-radius: 5px; overflow: hidden; }
.np-mc-preview .np-mermaid-toolbar { display: flex; justify-content: space-between; padding: 2px 6px; background: rgba(127, 127, 127, 0.08); font-size: 10px; }
.np-mc-preview .np-mermaid-toggle { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 10px; }
.np-mc-preview .np-mermaid-diagram { padding: 4px; overflow-x: auto; text-align: center; }
.np-mc-preview .np-mermaid-svg { max-width: 100%; height: auto; }
.np-mc-preview .np-table-wrap { overflow-x: auto; margin: 4px 0; }
.np-mc-preview table { border-collapse: collapse; width: 100%; font-size: 0.9em; }
.np-mc-preview th, .np-mc-preview td { border: 1px solid rgba(127, 127, 127, 0.28); padding: 2px 5px; }
.np-mc-preview .np-callout { margin: 4px 0; padding: 4px 7px; border-left: 2.5px solid #4f46e5; background: rgba(79, 70, 229, 0.08); border-radius: 3px; }
.np-mc-preview .np-callout-title { font-weight: 650; margin-bottom: 2px; }
.np-mc-empty { color: rgba(127, 127, 127, 0.82); font-style: italic; font-size: 0.92em; }
.np-mc-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.np-mc-tag { font-size: 0.8em; padding: 0 5px; border-radius: 3px; background: rgba(127, 127, 127, 0.14); opacity: 0.85; }
.np-mc-editor-wrap { width: 100%; }
.np-mc-edit-textarea { display: block; box-sizing: border-box; width: 100%; min-height: 44px; max-height: calc(1.45em * 18 + 8px); overflow-y: auto; resize: none; padding: 3px 2px; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; line-height: 1.45; }
.np-mc-edit-hint { margin-top: 3px; font-size: 10.5px; opacity: 0.6; display: flex; justify-content: space-between; }
@media (prefers-color-scheme: dark) {
  .np-mc-card { background: #1e2024; color: #e5e7eb; border-color: rgba(255, 255, 255, 0.22); }
  .np-mc-line, .np-mc-annotation-frame { stroke: #9ca3af; }
}
`;

function promiseLike<T>(value: unknown): Promise<T | undefined> {
  if (value && typeof (value as PromiseLike<T>).then === "function") {
    return Promise.resolve(value as PromiseLike<T>);
  }
  return Promise.resolve(undefined);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface MountedPage {
  page: HTMLElement;
  layer: HTMLElement;
  backgroundLeft: HTMLElement;
  backgroundRight: HTMLElement;
  leftHandle: HTMLElement;
  rightHandle: HTMLElement;
  svg: SVGSVGElement;
  cards: Map<string, HTMLElement>;
}

/**
 * PDF Reader Margin Comments Session
 */
class PdfMarginSession {
  private readonly reader: any;
  private readonly store: AnnotationStore;
  private internalReader: any;
  private primaryView: any;
  private pdfWindow: Window | undefined;
  private pdfDocument: Document | undefined;
  private pdfViewer: any;
  private viewer: HTMLElement | null = null;
  private viewerContainer: HTMLElement | null = null;
  private styleEl: HTMLStyleElement | null = null;

  private pages = new Map<number, MountedPage>();
  private forcedKeys = new Set<string>();
  private cleanups: Array<() => void> = [];
  private activeKey: string | null = null;
  private prefs: MarginPreferences;
  private destroyed = false;
  private readyComplete = false;
  private refreshFrame = 0;
  private scaleFitTimer: ReturnType<typeof setTimeout> | null = null;
  private originalScale: number | null = null;
  private fittedScale: number | null = null;
  private userZoomRatio = 1;
  private fitReady = false;
  private fittingScale = false;

  constructor(reader: any, store: AnnotationStore) {
    this.reader = reader;
    this.store = store;
    this.prefs = getMarginPreferences();
  }

  async start(): Promise<void> {
    if (this.destroyed || this.readyComplete) return;
    await this.waitUntilReady();
    if (this.destroyed) return;
    this.readyComplete = true;

    this.ensureStyle();
    this.applyPreferences();
    this.bindEvents();
    this.scheduleScaleFit();
    this.scheduleRefresh();
  }

  private async waitUntilReady(timeoutMs = 12000): Promise<void> {
    await promiseLike(this.reader?._initPromise);
    const start = Date.now();
    while (!this.destroyed && Date.now() - start < timeoutMs) {
      this.internalReader = this.reader?._internalReader;
      this.primaryView = this.internalReader?._primaryView;
      if (this.primaryView) break;
      await delay(40);
    }
    if (this.destroyed || !this.primaryView) return;
    await promiseLike(this.primaryView?.initializedPromise);
    this.pdfWindow = this.primaryView?._iframeWindow;
    this.pdfDocument = this.primaryView?._iframeDocument ?? this.pdfWindow?.document;
    const app = (this.pdfWindow as any)?.PDFViewerApplication;
    await promiseLike(app?.initializedPromise);
    this.pdfViewer = app?.pdfViewer;
    await promiseLike(this.pdfViewer?.pagesPromise);
    this.viewer = this.pdfDocument?.getElementById("viewer") ?? null;
    this.viewerContainer = this.pdfDocument?.getElementById("viewerContainer") ?? null;
  }

  private ensureStyle(): void {
    if (!this.pdfDocument || this.pdfDocument.getElementById(STYLE_ID)) return;
    const style = this.pdfDocument.createElement("style");
    style.id = STYLE_ID;
    style.textContent = MARGIN_STYLES;
    this.pdfDocument.head.appendChild(style);
    this.styleEl = style;
  }

  private bindEvents(): void {
    if (!this.pdfDocument || !this.pdfWindow || !this.viewer) return;
    const app = (this.pdfWindow as any).PDFViewerApplication;
    const eventBus = app?.eventBus;

    this.originalScale = this.pdfViewer?.currentScale || 1;
    if (this.originalScale && this.originalScale > 5 && this.pdfViewer) {
      this.originalScale = 1;
      this.pdfViewer.currentScaleValue = "1.00";
    }

    const ResizeObs = (this.pdfWindow as any).ResizeObserver;
    if (ResizeObs && this.viewerContainer) {
      const ro = new ResizeObs(() => {
        this.scheduleScaleFit();
        this.scheduleRefresh();
      });
      ro.observe(this.viewerContainer);
      this.cleanups.push(() => ro.disconnect());
    }

    const events = [
      "pagerendered",
      "scalechanging",
      "rotationchanging",
      "updateviewarea",
      "pagechanging",
      "spreadmodechanged",
      "pagesloaded",
    ];
    for (const eventName of events) {
      const handler = (detail: any) => {
        if (eventName === "pagerendered" && !this.fitReady) {
          this.fitReady = true;
          this.scheduleScaleFit();
        }
        if (eventName === "scalechanging") {
          if (!this.fittingScale && this.fittedScale && this.fittedScale > 0 && detail?.scale > 0) {
            this.userZoomRatio = detail.scale / this.fittedScale;
          }
          this.scheduleScaleFit();
        }
        this.scheduleRefresh();
      };
      eventBus?.on?.(eventName, handler);
      this.cleanups.push(() => eventBus?.off?.(eventName, handler));
    }

    const onPointerOver = (event: Event) => {
      const target = (event.target as Element | null)?.closest?.("[data-annotation-id], [data-id]");
      const key =
        target?.getAttribute("data-annotation-id") || target?.getAttribute("data-id");
      if (key) {
        this.activate(key);
      }
    };
    this.pdfDocument.addEventListener("pointerover", onPointerOver, true);
    this.cleanups.push(() => this.pdfDocument?.removeEventListener("pointerover", onPointerOver, true));
  }

  onPreferencesUpdated(): void {
    const prevMode = this.prefs.mode;
    this.prefs = getMarginPreferences();
    this.applyPreferences();
    if (prevMode !== this.prefs.mode) {
      this.fittedScale = null;
      if (this.prefs.mode === "off") {
        this.clearMarginPages();
      }
    }
    this.scheduleScaleFit();
    this.scheduleRefresh();
  }

  async revealAndEdit(keys: string[]): Promise<void> {
    if (!keys.length) return;
    for (const k of keys) this.forcedKeys.add(k);
    if (this.prefs.mode === "off") {
      // Keep user preference intact only if they explicitly want off; otherwise refresh
      return;
    }
    this.render();
    const firstKey = keys[0];
    this.activate(firstKey);
    for (const mounted of this.pages.values()) {
      const card = mounted.cards.get(firstKey);
      if (card) {
        const ann = this.findAnnotation(firstKey);
        if (ann) this.startEditingCard(card, ann);
        card.scrollIntoView({ behavior: "smooth", block: "nearest" });
        break;
      }
    }
  }

  refresh(): void {
    this.scheduleRefresh();
  }

  private applyPreferences(): void {
    const root = this.pdfDocument?.documentElement;
    root?.style.setProperty("--np-mc-font-size", `${this.prefs.fontSize}px`);
  }

  private scheduleScaleFit(): void {
    if (this.destroyed) return;
    if (this.scaleFitTimer) clearTimeout(this.scaleFitTimer);
    this.scaleFitTimer = setTimeout(() => {
      this.scaleFitTimer = null;
      this.fitScaleToMargins();
    }, 90);
  }

  private fitScaleToMargins(): void {
    if (!this.pdfViewer || !this.viewerContainer || this.fittingScale) return;
    if (this.prefs.mode === "off") {
      this.clearMarginPageOffsets();
      return;
    }
    const pageView = this.pdfViewer.getPageView?.((this.pdfViewer.currentPageNumber || 1) - 1);
    const pageEl: HTMLElement | undefined = pageView?.div;
    const currentScale = Number(this.pdfViewer.currentScale || pageView?.scale || 1);
    const viewerWidth = this.viewerContainer.clientWidth;
    if (!pageEl || !(viewerWidth > 0)) return;

    const spread = pageEl.parentElement?.classList.contains("spread")
      ? pageEl.parentElement
      : null;
    const spreadPages = spread
      ? Array.from(spread.children).filter((el) => el.classList.contains("page"))
      : [pageEl];
    const firstRect = spreadPages[0]?.getBoundingClientRect();
    const lastRect = spreadPages[spreadPages.length - 1]?.getBoundingClientRect();
    const spreadWidth = firstRect && lastRect ? lastRect.right - firstRect.left : 0;
    if (!(spreadWidth > 0)) return;

    const baseSpreadWidth = (spreadWidth * (this.originalScale || currentScale)) / currentScale;
    const leftRatio = this.prefs.mode === "right" ? 0 : this.prefs.leftPercent / 100;
    const rightRatio = this.prefs.mode === "left" ? 0 : this.prefs.rightPercent / 100;
    const availableWidth = viewerWidth * Math.max(0.25, 1 - leftRatio - rightRatio);
    const fitScale = Math.max(
      0.1,
      ((this.originalScale || currentScale) * availableWidth) / baseSpreadWidth * 0.98,
    );
    const nextScale = Math.max(0.1, fitScale * this.userZoomRatio);

    for (const pv of this.pdfViewer._pages || []) {
      const el: HTMLElement | undefined = pv?.div;
      if (!el) continue;
      const parent = el.parentElement?.classList.contains("spread") ? el.parentElement : null;
      const group = parent
        ? Array.from(parent.children).filter((c) => c.classList.contains("page"))
        : [el];
      const pos = group.indexOf(el);
      if (!parent || pos === 0) {
        el.style.setProperty("margin-left", `${viewerWidth * leftRatio}px`, "important");
      } else {
        el.style.removeProperty("margin-left");
      }
      if (!parent || pos === group.length - 1) {
        el.style.setProperty("margin-right", `${viewerWidth * rightRatio}px`, "important");
      } else {
        el.style.removeProperty("margin-right");
      }
    }

    if (this.fittedScale && Math.abs(nextScale - this.fittedScale) < 0.01) return;
    if (Math.abs(nextScale - currentScale) < 0.01) return;

    this.fittedScale = nextScale;
    this.fittingScale = true;
    this.pdfViewer.currentScaleValue = nextScale.toFixed(2);
    (this.pdfWindow || window).requestAnimationFrame(() => {
      this.fittingScale = false;
    });
  }

  private clearMarginPageOffsets(): void {
    for (const pv of this.pdfViewer?._pages || []) {
      pv?.div?.style?.removeProperty("margin-left");
      pv?.div?.style?.removeProperty("margin-right");
    }
  }

  private clearMarginPages(): void {
    this.viewer?.classList.remove("np-margin-comments-enabled");
    for (const [index, mounted] of this.pages) {
      mounted.layer.remove();
      mounted.page.classList.remove("np-mc-page-host");
      this.pages.delete(index);
    }
    this.clearMarginPageOffsets();
  }

  private scheduleRefresh(): void {
    if (this.destroyed || !this.readyComplete || this.refreshFrame) return;
    const win = this.pdfWindow || window;
    this.refreshFrame = win.requestAnimationFrame(() => {
      this.refreshFrame = 0;
      this.render();
    });
  }

  private listVisibleAnnotations(): MarginAnnotation[] {
    if (!this.reader?.itemID) return [];
    const hideEmptyInk = Boolean(getRawPref("annotation.hideSidebarInk", true));
    const all = this.store.listForAttachment(Number(this.reader.itemID));
    return all.filter((ann) => {
      if (!Number.isInteger(ann.position?.pageIndex)) return false;
      if (!this.prefs.types[ann.type]) return false;
      if (hideEmptyInk && !this.forcedKeys.has(ann.key) && isScatteredInkAnnotation(ann)) {
        return false;
      }
      if (
        !this.prefs.showEmptyCards &&
        !this.forcedKeys.has(ann.key) &&
        ann.type !== "note" &&
        !ann.comment.trim()
      ) {
        return false;
      }
      return true;
    });
  }

  private findAnnotation(key: string): MarginAnnotation | undefined {
    if (!this.reader?.itemID) return undefined;
    return this.store.listForAttachment(Number(this.reader.itemID)).find((a) => a.key === key);
  }

  private render(): void {
    if (this.destroyed || !this.viewer || !this.pdfViewer || !this.viewerContainer || !this.pdfDocument) {
      return;
    }
    if (this.prefs.mode === "off") {
      this.clearMarginPages();
      return;
    }
    this.viewer.classList.add("np-margin-comments-enabled");

    const annotations = this.listVisibleAnnotations();
    const byPage = new Map<number, MarginAnnotation[]>();
    for (const ann of annotations) {
      const idx = ann.position.pageIndex as number;
      const list = byPage.get(idx) || [];
      list.push(ann);
      byPage.set(idx, list);
    }

    const visibleViews = this.pdfViewer._getVisiblePages?.()?.views;
    const pageViews: any[] = visibleViews
      ? visibleViews.map((v: any) => v.view)
      : this.pdfViewer._pages || [];
    const visibleIndices = new Set(pageViews.map((v) => (v?.id ? v.id - 1 : -1)));

    for (const [index, mounted] of this.pages) {
      if (!mounted.page.isConnected || !visibleIndices.has(index)) {
        mounted.layer.remove();
        mounted.page.classList.remove("np-mc-page-host");
        this.pages.delete(index);
      }
    }

    for (const pageView of pageViews) {
      const index = (pageView?.id ?? 0) - 1;
      if (!Number.isInteger(index) || index < 0) continue;
      if (!pageView?.div?.isConnected || !pageView.viewport) continue;

      let mounted = this.pages.get(index);
      if (!mounted || mounted.page !== pageView.div || !mounted.layer.isConnected) {
        if (mounted) {
          mounted.layer.remove();
          mounted.page.classList.remove("np-mc-page-host");
        }
        mounted = this.createPageLayer(pageView.div);
        this.pages.set(index, mounted);
      }

      this.updatePageLayer(mounted, byPage.get(index) || [], pageView.viewport);
    }
  }

  private createPageLayer(page: HTMLElement): MountedPage {
    const doc = this.pdfDocument!;
    page.classList.add("np-mc-page-host");

    const layer = doc.createElement("div");
    layer.className = LAYER_CLASS;

    const backgroundLeft = doc.createElement("div");
    backgroundLeft.className = "np-mc-margin-background np-mc-margin-background-left";
    const backgroundRight = doc.createElement("div");
    backgroundRight.className = "np-mc-margin-background np-mc-margin-background-right";

    const leftHandle = this.createDividerHandle("left");
    const rightHandle = this.createDividerHandle("right");

    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("np-mc-lines");

    layer.append(backgroundLeft, backgroundRight, leftHandle, rightHandle, svg);
    page.appendChild(layer);

    return {
      page,
      layer,
      backgroundLeft,
      backgroundRight,
      leftHandle,
      rightHandle,
      svg,
      cards: new Map(),
    };
  }

  private createDividerHandle(side: "left" | "right"): HTMLElement {
    const doc = this.pdfDocument!;
    const handle = doc.createElement("div");
    handle.className = `np-mc-divider-handle np-mc-divider-${side}`;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("title", "拖动调整边注宽度");

    handle.addEventListener("pointerdown", (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      handle.classList.add("np-mc-dragging");
      handle.setPointerCapture?.(event.pointerId);

      const onMove = (moveEvent: PointerEvent) => {
        if (!this.viewerContainer) return;
        const rect = this.viewerContainer.getBoundingClientRect();
        if (!(rect.width > 0)) return;
        const ratio =
          side === "left"
            ? (moveEvent.clientX - rect.left) / rect.width
            : (rect.right - moveEvent.clientX) / rect.width;
        this.prefs = saveMarginWidth(side, ratio * 100);
        this.scheduleScaleFit();
        this.scheduleRefresh();
      };

      const onStop = () => {
        handle.classList.remove("np-mc-dragging");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onStop);
        handle.removeEventListener("pointercancel", onStop);
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onStop, { once: true });
      handle.addEventListener("pointercancel", onStop, { once: true });
    });

    return handle;
  }

  private updatePageLayer(
    mounted: MountedPage,
    annotations: MarginAnnotation[],
    viewport: any,
  ): void {
    const doc = this.pdfDocument!;
    const win = this.pdfWindow!;
    const container = this.viewerContainer!;

    const width = mounted.page.offsetWidth || viewport.width;
    const height = mounted.page.offsetHeight || viewport.height;
    const pageLeft =
      mounted.page.getBoundingClientRect().left - container.getBoundingClientRect().left;
    const pageStyle = win.getComputedStyle(mounted.page);
    const leftMarginWidth = Math.max(0, parseFloat(pageStyle.marginLeft) || 0);
    const rightMarginWidth = Math.max(0, parseFloat(pageStyle.marginRight) || 0);

    const availableMarginWidth =
      this.prefs.mode === "left"
        ? leftMarginWidth
        : this.prefs.mode === "right"
          ? rightMarginWidth
          : Math.min(leftMarginWidth, rightMarginWidth);
    const cardWidth = Math.max(115, availableMarginWidth - GUTTER - 14);
    const layerWidth = container.clientWidth;

    mounted.layer.style.left = `${-pageLeft}px`;
    mounted.layer.style.width = `${layerWidth}px`;
    mounted.layer.style.height = `${height}px`;

    mounted.backgroundLeft.style.left = "0px";
    mounted.backgroundLeft.style.width = `${leftMarginWidth}px`;
    mounted.backgroundLeft.style.display = this.prefs.mode === "right" ? "none" : "";

    mounted.backgroundRight.style.left = `${pageLeft + width}px`;
    mounted.backgroundRight.style.width = `${rightMarginWidth}px`;
    mounted.backgroundRight.style.display = this.prefs.mode === "left" ? "none" : "";

    const spreadChildren = mounted.page.parentElement?.classList.contains("spread")
      ? Array.from(mounted.page.parentElement.children).filter((el) =>
          el.classList.contains("page"),
        )
      : [mounted.page];
    const isFirstSpread = spreadChildren[0] === mounted.page;
    const isLastSpread = spreadChildren[spreadChildren.length - 1] === mounted.page;

    mounted.leftHandle.style.left = `${pageLeft}px`;
    mounted.leftHandle.style.display =
      this.prefs.mode === "right" || !isFirstSpread ? "none" : "";
    mounted.rightHandle.style.left = `${pageLeft + width}px`;
    mounted.rightHandle.style.display =
      this.prefs.mode === "left" || !isLastSpread ? "none" : "";

    mounted.svg.setAttribute("width", String(layerWidth));
    mounted.svg.setAttribute("height", String(height));
    mounted.svg.replaceChildren();

    const activeKeys = new Set<string>();
    const positioned: MarginPositionedItem<{ annotation: MarginAnnotation; card: HTMLElement }>[] = [];

    for (const annotation of annotations) {
      const anchor = computeAnnotationAnchor(annotation.position, viewport);
      if (!anchor) continue;
      const card = this.ensureCard(mounted, annotation, cardWidth);
      activeKeys.add(annotation.key);
      positioned.push({
        id: annotation.key,
        anchor,
        data: { annotation, card },
      });
    }

    for (const [key, card] of mounted.cards) {
      if (!activeKeys.has(key)) {
        card.remove();
        mounted.cards.delete(key);
      }
    }

    const sides = distributeMarginComments(positioned, this.prefs.mode);
    for (const side of ["left", "right"] as const) {
      const items = sides[side];
      if (!items.length) continue;

      const cardLeft =
        side === "left"
          ? Math.max(4, pageLeft - cardWidth - GUTTER)
          : pageLeft + width + GUTTER;

      // Apply width and preview line clamping before measuring card height
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const { card, annotation } = item.data;
        card.classList.toggle("np-mc-card-left", side === "left");
        card.classList.toggle("np-mc-card-right", side === "right");
        card.classList.toggle("np-mc-active", annotation.key === this.activeKey);
        card.style.left = `${cardLeft}px`;
        card.style.width = `${cardWidth}px`;

        const previewLines = computePreviewLines(
          item.anchor.top,
          items[i + 1]?.anchor.top,
          height,
          PADDING,
          GAP,
          PREVIEW_LINE_HEIGHT,
        );
        const setLines = (card as any)._npSetPreviewLines;
        if (typeof setLines === "function") setLines(previewLines);
      }

      const layout = layoutMarginCards(
        items.map((item) => ({
          id: item.id,
          anchorTop: item.anchor.top,
          height: Math.max(36, item.data.card.offsetHeight || 40),
        })),
        { pageHeight: height, padding: PADDING, gap: GAP },
      );

      const yById = new Map(layout.map((l) => [l.id, l.y]));

      for (const item of items) {
        const { annotation, card } = item.data;
        const y = yById.get(item.id) ?? item.anchor.top;
        card.style.top = `${y}px`;

        const isSelected = annotation.key === this.activeKey;
        const leftSide = side === "left";
        const anchorX = pageLeft + (leftSide ? item.anchor.left : item.anchor.right);
        const dividerX = pageLeft + (leftSide ? 0 : width);
        const cardEdgeX = leftSide ? cardLeft + cardWidth : cardLeft;

        // Annotation dashed frame
        const frame = doc.createElementNS("http://www.w3.org/2000/svg", "rect");
        frame.classList.add("np-mc-annotation-frame");
        frame.classList.toggle("np-mc-selected", isSelected);
        frame.style.setProperty("--np-mc-color", annotation.color);
        frame.setAttribute("x", String(pageLeft + item.anchor.left));
        frame.setAttribute("y", String(item.anchor.top));
        frame.setAttribute("width", String(Math.max(1, item.anchor.right - item.anchor.left)));
        frame.setAttribute("height", String(Math.max(1, item.anchor.bottom - item.anchor.top)));
        mounted.svg.appendChild(frame);

        // Angled leader line from annotation bottom edge -> page border -> card top corner
        const line = doc.createElementNS("http://www.w3.org/2000/svg", "path");
        line.classList.add("np-mc-line");
        line.classList.toggle("np-mc-selected", isSelected);
        line.style.setProperty("--np-mc-color", annotation.color);
        line.setAttribute(
          "d",
          `M ${anchorX} ${item.anchor.bottom} H ${dividerX} L ${cardEdgeX} ${y}`,
        );
        mounted.svg.appendChild(line);
      }
    }
  }

  private ensureCard(
    mounted: MountedPage,
    annotation: MarginAnnotation,
    cardWidth: number,
  ): HTMLElement {
    const existing = mounted.cards.get(annotation.key);
    if (existing) {
      existing.style.setProperty("--np-mc-color", annotation.color);
      if (!(existing as any)._npEditing) {
        const prevComment = (existing as any)._npComment;
        const prevTags = (existing as any)._npTagsSig;
        const nextTags = annotation.tags.join("\u0000");
        if (prevComment !== annotation.comment || prevTags !== nextTags) {
          this.renderCardContent(existing, annotation);
        }
      }
      return existing;
    }

    const doc = this.pdfDocument!;
    const card = doc.createElement("div");
    card.className = "np-mc-card np-mc-card-right";
    card.style.width = `${cardWidth}px`;
    card.style.setProperty("--np-mc-color", annotation.color);

    const preview = doc.createElement("div");
    preview.className = "np-mc-preview";
    preview.tabIndex = 0;
    preview.setAttribute("role", "button");
    preview.setAttribute("aria-label", "点击或按 Enter 编辑批注");

    const tagsEl = doc.createElement("div");
    tagsEl.className = "np-mc-tags";

    const editorWrap = doc.createElement("div");
    editorWrap.className = "np-mc-editor-wrap";
    editorWrap.style.display = "none";

    card.append(preview, tagsEl, editorWrap);
    mounted.layer.appendChild(card);

    (card as any)._npPreview = preview;
    (card as any)._npTagsEl = tagsEl;
    (card as any)._npEditorWrap = editorWrap;
    (card as any)._npKey = annotation.key;
    (card as any)._npSetPreviewLines = (lines: number) => {
      if (!(card as any)._npEditing) {
        preview.style.maxHeight = `${Math.max(2, lines) * PREVIEW_LINE_HEIGHT}px`;
      }
    };

    this.renderCardContent(card, annotation);

    preview.addEventListener("click", (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("a, button")) return;
      const latest = this.findAnnotation(annotation.key) || annotation;
      this.startEditingCard(card, latest);
    });

    preview.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const latest = this.findAnnotation(annotation.key) || annotation;
        this.startEditingCard(card, latest);
      }
    });

    card.addEventListener("pointerdown", () => this.activate(annotation.key));

    mounted.cards.set(annotation.key, card);
    return card;
  }

  private renderCardContent(card: HTMLElement, annotation: MarginAnnotation): void {
    const preview: HTMLElement = (card as any)._npPreview;
    const tagsEl: HTMLElement = (card as any)._npTagsEl;
    const doc = this.pdfDocument!;
    (card as any)._npComment = annotation.comment;
    (card as any)._npTagsSig = annotation.tags.join("\u0000");

    if (!annotation.comment.trim()) {
      preview.replaceChildren();
      const empty = doc.createElement("span");
      empty.className = "np-mc-empty";
      empty.textContent = annotation.readOnly ? "（只读批注）" : "点击添加批注…";
      preview.appendChild(empty);
    } else {
      const enableMd = Boolean(getRawPref("annotation.markdownPreview", true));
      renderMarkdownInto(preview, annotation.comment, enableMd, {
        onCopyCode: copyTextToClipboard,
      });
    }

    tagsEl.replaceChildren();
    for (const tag of annotation.tags) {
      const chip = doc.createElement("span");
      chip.className = "np-mc-tag";
      chip.textContent = `#${tag}`;
      tagsEl.appendChild(chip);
    }
    tagsEl.style.display = annotation.tags.length ? "" : "none";
  }

  private startEditingCard(card: HTMLElement, annotation: MarginAnnotation): void {
    if (annotation.readOnly || (card as any)._npEditing) return;
    this.activate(annotation.key);
    (card as any)._npEditing = true;

    const doc = this.pdfDocument!;
    const preview: HTMLElement = (card as any)._npPreview;
    const editorWrap: HTMLElement = (card as any)._npEditorWrap;

    preview.style.display = "none";
    editorWrap.style.display = "block";
    editorWrap.replaceChildren();

    const textarea = doc.createElement("textarea");
    textarea.className = "np-mc-edit-textarea";
    textarea.value = annotation.comment;
    textarea.placeholder = "输入批注（支持 Markdown）…";

    const hint = doc.createElement("div");
    hint.className = "np-mc-edit-hint";
    hint.textContent = "Esc 保存关闭 · 点击外部自动保存";

    const fitHeight = () => {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.max(44, textarea.scrollHeight)}px`;
    };

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSavedValue = annotation.comment;

    const persistNow = async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const nextValue = textarea.value;
      if (nextValue === lastSavedValue) return;
      lastSavedValue = nextValue;
      try {
        await this.store.saveComment(annotation.itemID, nextValue);
      } catch (error) {
        Zotero?.logError?.(error);
      }
    };

    textarea.addEventListener("input", () => {
      fitHeight();
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        void persistNow();
      }, 450);
    });

    const close = async () => {
      doc.removeEventListener("pointerdown", onOutside, true);
      await persistNow();
      (card as any)._npEditing = false;
      editorWrap.style.display = "none";
      preview.style.display = "block";
      const updated = this.findAnnotation(annotation.key) || {
        ...annotation,
        comment: textarea.value,
      };
      this.renderCardContent(card, updated);
      this.scheduleRefresh();
    };

    const onOutside = (event: Event) => {
      if (!card.contains(event.target as Node)) {
        void close();
      }
    };

    textarea.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void close();
      } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void close();
      }
    });

    doc.addEventListener("pointerdown", onOutside, true);
    editorWrap.append(textarea, hint);
    fitHeight();
    textarea.focus();
  }

  private activate(key: string): void {
    if (this.activeKey === key) return;
    this.activeKey = key;
    for (const mounted of this.pages.values()) {
      for (const [cardKey, card] of mounted.cards) {
        card.classList.toggle("np-mc-active", cardKey === key);
      }
    }
    try {
      this.internalReader?.setSelectedAnnotations?.([key]);
    } catch {
      // ignore
    }
    this.scheduleRefresh();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.scaleFitTimer) clearTimeout(this.scaleFitTimer);
    if (this.refreshFrame) (this.pdfWindow || window).cancelAnimationFrame(this.refreshFrame);
    for (const cleanup of this.cleanups) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.cleanups = [];
    this.clearMarginPages();
    this.styleEl?.remove();
    this.pdfDocument?.documentElement?.style.removeProperty("--np-mc-font-size");
  }
}

/**
 * EPUB Reader Margin Comments Session
 * Migrated from My Zotero (`obsidian-epub-margin-comments.js`)
 */
class EpubMarginSession {
  private readonly reader: any;
  private readonly store: AnnotationStore;
  private primaryView: any;
  private frameElement: HTMLIFrameElement | null = null;
  private frameDocument: Document | null = null;
  private parentDocument: Document | null = null;
  private host: HTMLElement | null = null;
  private layer: HTMLElement | null = null;
  private svg: SVGSVGElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private cards = new Map<string, HTMLElement>();
  private cleanups: Array<() => void> = [];
  private prefs: MarginPreferences;
  private activeKey: string | null = null;
  private destroyed = false;
  private frame = 0;

  constructor(reader: any, store: AnnotationStore) {
    this.reader = reader;
    this.store = store;
    this.prefs = getMarginPreferences();
  }

  async start(): Promise<void> {
    if (this.destroyed || this.layer) return;
    await promiseLike(this.reader?._initPromise);
    const start = Date.now();
    while (!this.destroyed && Date.now() - start < 10000) {
      this.primaryView = this.reader?._internalReader?._primaryView;
      if (this.primaryView?._iframe && this.primaryView?._iframeDocument) break;
      await delay(50);
    }
    if (this.destroyed || !this.primaryView?._iframe) return;

    this.frameElement = this.primaryView._iframe;
    this.frameDocument = this.primaryView._iframeDocument;
    this.parentDocument = this.frameElement!.ownerDocument;
    this.host = this.frameElement!.parentElement;
    if (!this.host || !this.parentDocument) return;

    if (!this.parentDocument.getElementById(EPUB_STYLE_ID)) {
      const style = this.parentDocument.createElement("style");
      style.id = EPUB_STYLE_ID;
      style.textContent = `${MARGIN_STYLES}\n.np-epub-margin-layer { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 3; }`;
      this.parentDocument.head.appendChild(style);
      this.styleEl = style;
    }

    this.layer = this.parentDocument.createElement("div");
    this.layer.className = "np-margin-comments-layer np-epub-margin-layer";
    this.svg = this.parentDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("np-mc-lines");
    this.layer.appendChild(this.svg);
    this.host.appendChild(this.layer);

    const onScroll = () => this.render();
    this.frameDocument?.addEventListener("scroll", onScroll, { passive: true, capture: true });
    this.cleanups.push(() =>
      this.frameDocument?.removeEventListener("scroll", onScroll, true),
    );
    const onResize = () => this.scheduleRefresh();
    this.parentDocument.defaultView?.addEventListener("resize", onResize);
    this.cleanups.push(() =>
      this.parentDocument?.defaultView?.removeEventListener("resize", onResize),
    );

    this.applyLayoutMargins();
    this.scheduleRefresh();
  }

  onPreferencesUpdated(): void {
    this.prefs = getMarginPreferences();
    this.applyLayoutMargins();
    this.scheduleRefresh();
  }

  refresh(): void {
    this.scheduleRefresh();
  }

  private applyLayoutMargins(): void {
    if (!this.frameElement || !this.parentDocument) return;
    this.parentDocument.documentElement.style.setProperty(
      "--np-mc-font-size",
      `${this.prefs.fontSize}px`,
    );
    const left = this.prefs.mode === "right" || this.prefs.mode === "off" ? 0 : this.prefs.leftPercent;
    const right = this.prefs.mode === "left" || this.prefs.mode === "off" ? 0 : this.prefs.rightPercent;
    this.frameElement.style.boxSizing = "border-box";
    this.frameElement.style.marginLeft = left ? `${left}%` : "";
    this.frameElement.style.marginRight = right ? `${right}%` : "";
    this.frameElement.style.width = left || right ? `${Math.max(30, 100 - left - right)}%` : "";
  }

  private scheduleRefresh(): void {
    if (this.destroyed || this.frame || !this.layer) return;
    this.frame = (this.parentDocument?.defaultView || window).requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    if (this.destroyed || !this.layer || !this.svg || !this.host || !this.frameElement || !this.parentDocument) {
      return;
    }
    if (this.prefs.mode === "off") {
      this.layer.style.display = "none";
      return;
    }
    this.layer.style.display = "";

    const hostRect = this.host.getBoundingClientRect();
    const frameRect = this.frameElement.getBoundingClientRect();
    const pageLeft = frameRect.left - hostRect.left;
    const pageRight = pageLeft + frameRect.width;
    const marginWidth = Math.max(0, hostRect.width - frameRect.width);
    const cardWidth = Math.max(
      115,
      (this.prefs.mode === "both" ? marginWidth / 2 : marginWidth) - GUTTER - 8,
    );

    const annotations = this.reader?.itemID
      ? this.store.listForAttachment(Number(this.reader.itemID)).filter((a) => this.prefs.types[a.type])
      : [];

    const positioned: MarginPositionedItem<{ annotation: MarginAnnotation; card: HTMLElement }>[] = [];
    const activeKeys = new Set<string>();

    for (const ann of annotations) {
      let range: Range | null = null;
      try {
        range = this.primaryView.toDisplayedRange?.(ann.position) ?? null;
      } catch {
        continue;
      }
      if (!range) continue;
      const frameHeight = this.frameElement.clientHeight;
      const rects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < frameHeight,
      );
      if (!rects.length) continue;

      const left = pageLeft + Math.min(...rects.map((r) => r.left));
      const right = pageLeft + Math.max(...rects.map((r) => r.right));
      const top = frameRect.top - hostRect.top + Math.min(...rects.map((r) => r.top));
      const bottom = frameRect.top - hostRect.top + Math.max(...rects.map((r) => r.bottom));

      const card = this.ensureEpubCard(ann, cardWidth);
      activeKeys.add(ann.key);
      positioned.push({
        id: ann.key,
        anchor: { left, right, top, bottom },
        data: { annotation: ann, card },
      });
    }

    for (const [k, card] of this.cards) {
      if (!activeKeys.has(k)) {
        card.remove();
        this.cards.delete(k);
      }
    }

    this.svg.setAttribute("width", String(hostRect.width));
    this.svg.setAttribute("height", String(hostRect.height));
    this.svg.replaceChildren();

    const sides = distributeMarginComments(positioned, this.prefs.mode);
    for (const side of ["left", "right"] as const) {
      const items = sides[side];
      if (!items.length) continue;
      const cardLeft = side === "left" ? Math.max(4, pageLeft - cardWidth - GUTTER) : pageRight + GUTTER;
      for (const item of items) {
        item.data.card.style.left = `${cardLeft}px`;
        item.data.card.style.width = `${cardWidth}px`;
        item.data.card.classList.toggle("np-mc-card-left", side === "left");
        item.data.card.classList.toggle("np-mc-card-right", side === "right");
      }
      const layout = layoutMarginCards(
        items.map((item) => ({
          id: item.id,
          anchorTop: item.anchor.top,
          height: Math.max(36, item.data.card.offsetHeight || 40),
        })),
        { pageHeight: hostRect.height, padding: PADDING, gap: GAP },
      );
      const yMap = new Map(layout.map((l) => [l.id, l.y]));

      for (const item of items) {
        const y = yMap.get(item.id) ?? item.anchor.top;
        item.data.card.style.top = `${y}px`;
        const line = this.parentDocument.createElementNS("http://www.w3.org/2000/svg", "path");
        line.classList.add("np-mc-line");
        const anchorX = side === "left" ? item.anchor.left : item.anchor.right;
        const borderX = side === "left" ? pageLeft : pageRight;
        const cardEdge = side === "left" ? cardLeft + cardWidth : cardLeft;
        line.setAttribute("d", `M ${anchorX} ${item.anchor.bottom} H ${borderX} L ${cardEdge} ${y}`);
        this.svg.appendChild(line);
      }
    }
  }

  private ensureEpubCard(annotation: MarginAnnotation, width: number): HTMLElement {
    const existing = this.cards.get(annotation.key);
    if (existing) {
      if ((existing as any)._npComment !== annotation.comment) {
        renderMarkdownInto(existing, annotation.comment || "点击添加批注…", true);
        (existing as any)._npComment = annotation.comment;
      }
      return existing;
    }
    const card = this.parentDocument!.createElement("div");
    card.className = "np-mc-card";
    card.style.width = `${width}px`;
    card.style.setProperty("--np-mc-color", annotation.color);
    renderMarkdownInto(card, annotation.comment || "点击添加批注…", true);
    (card as any)._npComment = annotation.comment;
    card.addEventListener("click", () => {
      const next = this.parentDocument?.defaultView?.prompt?.("编辑批注：", annotation.comment);
      if (next !== null && next !== undefined) {
        void this.store.saveComment(annotation.itemID, next);
      }
    });
    this.layer!.appendChild(card);
    this.cards.set(annotation.key, card);
    return card;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.frame) this.parentDocument?.defaultView?.cancelAnimationFrame(this.frame);
    for (const c of this.cleanups) c();
    this.cleanups = [];
    this.layer?.remove();
    this.styleEl?.remove();
    if (this.frameElement) {
      this.frameElement.style.marginLeft = "";
      this.frameElement.style.marginRight = "";
      this.frameElement.style.width = "";
    }
  }
}

/**
 * Coordinates Margin Comments sessions across all open Zotero PDF and EPUB readers.
 */
export class MarginCommentsController {
  private readonly store: AnnotationStore;
  private readonly pdfSessions = new Map<any, PdfMarginSession>();
  private readonly epubSessions = new Map<any, EpubMarginSession>();
  private notifierID: string | undefined;
  private prefUnsub: (() => void) | undefined;
  private started = false;

  constructor(store: AnnotationStore) {
    this.store = store;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.notifierID = Zotero.Notifier.registerObserver(
      this.notifierObserver,
      ["item", "tab"],
      `${ADDON_CONFIG.addonID}-margin`,
    );

    this.prefUnsub = onPrefChange((key) => {
      if (
        key.startsWith("margin.") ||
        key === "annotation.markdownPreview" ||
        key === "annotation.hideSidebarInk"
      ) {
        this.notifyPreferencesChanged();
      }
    });

    for (const reader of Zotero.Reader?._readers ?? []) {
      void this.ensureSession(reader);
    }
  }

  stop(): void {
    this.started = false;
    if (this.notifierID) {
      Zotero.Notifier.unregisterObserver(this.notifierID);
      this.notifierID = undefined;
    }
    this.prefUnsub?.();
    this.prefUnsub = undefined;

    for (const session of this.pdfSessions.values()) session.destroy();
    this.pdfSessions.clear();
    for (const session of this.epubSessions.values()) session.destroy();
    this.epubSessions.clear();
  }

  notifyPreferencesChanged(): void {
    for (const session of this.pdfSessions.values()) session.onPreferencesUpdated();
    for (const session of this.epubSessions.values()) session.onPreferencesUpdated();
  }

  async ensureSession(reader: any): Promise<void> {
    if (!this.started || !reader) return;
    const readerType = String(reader.type || "pdf").toLowerCase();
    if (readerType === "pdf") {
      if (this.pdfSessions.has(reader)) {
        this.pdfSessions.get(reader)!.refresh();
        return;
      }
      const session = new PdfMarginSession(reader, this.store);
      this.pdfSessions.set(reader, session);
      try {
        await session.start();
      } catch (error) {
        this.pdfSessions.delete(reader);
        session.destroy();
        Zotero?.logError?.(error);
      }
    } else if (readerType === "epub") {
      if (this.epubSessions.has(reader)) {
        this.epubSessions.get(reader)!.refresh();
        return;
      }
      const session = new EpubMarginSession(reader, this.store);
      this.epubSessions.set(reader, session);
      try {
        await session.start();
      } catch (error) {
        this.epubSessions.delete(reader);
        session.destroy();
        Zotero?.logError?.(error);
      }
    }
  }

  async revealInMargin(reader: any, keys: string[]): Promise<void> {
    await this.ensureSession(reader);
    const pdfSession = this.pdfSessions.get(reader);
    if (pdfSession) {
      await pdfSession.revealAndEdit(keys);
    }
  }

  private readonly notifierObserver = {
    notify: (event: string, type: string, ids: any[]) => {
      if (!this.started) return;
      if (type === "tab") {
        if (event === "add" || event === "select") {
          for (const tabID of ids) {
            const reader = Zotero.Reader?.getByTabID?.(tabID);
            if (reader) void this.ensureSession(reader);
          }
        } else if (event === "close") {
          const liveReaders = new Set(Zotero.Reader?._readers ?? []);
          for (const [reader, session] of this.pdfSessions) {
            if (!liveReaders.has(reader)) {
              session.destroy();
              this.pdfSessions.delete(reader);
            }
          }
          for (const [reader, session] of this.epubSessions) {
            if (!liveReaders.has(reader)) {
              session.destroy();
              this.epubSessions.delete(reader);
            }
          }
        }
      } else if (type === "item" && ["add", "modify", "delete", "trash"].includes(event)) {
        for (const session of this.pdfSessions.values()) session.refresh();
        for (const session of this.epubSessions.values()) session.refresh();
      }
    },
  };
}
