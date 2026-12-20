import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationStore } from "../src/zotero/annotation-store";
import { ReaderEnhancementsController } from "../src/zotero/reader-enhancements";

class FakeElement {
  tagName: string;
  id = "";
  className = "";
  title = "";
  textContent = "";
  type = "";
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  ownerDocument: FakeDocument;
  private listeners = new Map<string, Array<(ev: any) => void>>();

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
  }

  get classList() {
    const getClasses = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (cls: string) => getClasses().includes(cls),
      toggle: (cls: string, force?: boolean) => {
        const set = new Set(getClasses());
        const shouldAdd = force === undefined ? !set.has(cls) : Boolean(force);
        if (shouldAdd) set.add(cls);
        else set.delete(cls);
        this.className = [...set].join(" ");
        return shouldAdd;
      },
    };
  }

  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
    if (k === "id") this.id = v;
    if (k === "class") this.className = v;
  }

  getAttribute(k: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }

  removeAttribute(k: string) {
    delete this.attrs[k];
  }

  insertBefore(node: FakeElement, ref: FakeElement | null) {
    node.parentNode = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, node);
    else this.children.push(node);
    return node;
  }

  appendChild(child: FakeElement) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]) {
    for (const n of nodes) this.appendChild(n);
  }

  prepend(...nodes: FakeElement[]) {
    for (const n of nodes) n.parentNode = this;
    this.children.unshift(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]) {
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  matchesSingle(selector: string): boolean {
    const trimmed = selector.trim();
    const roleMatch = trimmed.match(/^\[data-np-role="([^"]+)"\]$/);
    if (roleMatch) return this.dataset.npRole === roleMatch[1];
    const parts = trimmed.split(/\s+/);
    const last = parts[parts.length - 1];
    const classes = last.split(".").filter(Boolean);
    const classSet = new Set(this.className.split(/\s+/).filter(Boolean));
    if (!classes.every((c) => classSet.has(c))) return false;
    if (parts.length === 1) return true;
    const ancestorSel = parts.slice(0, -1).join(" ");
    let cur = this.parentNode;
    while (cur) {
      if (cur.matchesSingle(ancestorSel)) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    const candidates = selector.split(",").map((s) => s.trim());
    let cur: FakeElement | null = this;
    while (cur) {
      if (candidates.some((sel) => cur!.matchesSingle(sel))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  click() {
    const ev = this.ownerDocument.dispatchClick(this);
    if (!ev.propagationStopped) {
      for (const fn of this.listeners.get("click") || []) fn(ev);
    }
    return ev;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (selector.split(",").some((sel) => child.matchesSingle(sel))) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  head: FakeElement;
  body: FakeElement;
  private captureListeners = new Map<string, Array<(ev: any) => void>>();

  constructor() {
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
  }

  createElement(tag: string) {
    return new FakeElement(tag, this);
  }

  createElementNS(_ns: string, tag: string) {
    return new FakeElement(tag, this);
  }

  getElementById(id: string): FakeElement | null {
    const search = (node: FakeElement): FakeElement | null => {
      if (node.id === id) return node;
      for (const child of node.children) {
        const hit = search(child);
        if (hit) return hit;
      }
      return null;
    };
    return search(this.head) || search(this.body);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, fn: (ev: any) => void, _capture?: boolean) {
    const list = this.captureListeners.get(type) || [];
    list.push(fn);
    this.captureListeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: any) => void, _capture?: boolean) {
    const list = this.captureListeners.get(type) || [];
    this.captureListeners.set(
      type,
      list.filter((item) => item !== fn),
    );
  }

  dispatchClick(target: FakeElement) {
    const ev = {
      target,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    for (const fn of this.captureListeners.get("click") || []) {
      fn(ev);
    }
    return ev;
  }
}

function createFakeReaderEnv() {
  const listeners = new Map<string, any[]>();
  const prefs = new Map<string, any>();

  const readerDoc = new FakeDocument();
  const toolbar = readerDoc.createElement("div");
  toolbar.className = "toolbar";
  const nativeInkBtn = readerDoc.createElement("button");
  nativeInkBtn.className = "toolbar-button ink";
  const nativeHighlightBtn = readerDoc.createElement("button");
  nativeHighlightBtn.className = "toolbar-button highlight";
  const endSlot = readerDoc.createElement("div");
  endSlot.className = "end";
  toolbar.append(nativeInkBtn, nativeHighlightBtn, endSlot);
  readerDoc.body.appendChild(toolbar);

  const pdfWin = new EventTarget() as any;
  pdfWin.PDFViewerApplication = {
    eventBus: {
      on: vi.fn(),
      off: vi.fn(),
    },
  };

  const addedAnnotations: any[] = [];
  const view: any = {
    _iframeWindow: pdfWin,
    _pages: [],
    _annotations: [],
    _lastAddedInkAnnotationID: "PREV_INK_1",
    action: null,
    _render: vi.fn(),
    pointerEventToAltPosition: vi.fn((ev: any) => ({
      pageIndex: 0,
      rects: [[ev.pdfX ?? 180, ev.pdfY ?? 102, ev.pdfX ?? 180, ev.pdfY ?? 102]],
    })),
    _onAddAnnotation: vi.fn((ann: any) => {
      addedAnnotations.push(ann);
      return { id: `NEW_${addedAnnotations.length}` };
    }),
    _onUpdateAnnotations: vi.fn(),
  };

  const state: any = {
    readOnly: false,
    tool: { type: "pointer", color: "#2ea8e5", size: 2 },
  };
  const setToolCalls: any[] = [];
  const internalReader = {
    _state: state,
    _primaryView: view,
    _secondaryView: null,
    setTool: vi.fn((params: any) => {
      setToolCalls.push({ ...params });
      state.tool = { ...state.tool, ...params };
    }),
  };

  const reader: any = {
    itemID: 101,
    type: "pdf",
    _initPromise: Promise.resolve(),
    _iframeWindow: { document: readerDoc },
    _internalReader: internalReader,
  };

  (globalThis as any).Zotero = {
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, val: any) => prefs.set(key, val),
    },
    Reader: {
      _readers: [reader],
      registerEventListener: (type: string, handler: any) => {
        const list = listeners.get(type) || [];
        list.push(handler);
        listeners.set(type, list);
      },
      _unregisterEventListenerByPluginID: vi.fn(),
    },
    Notifier: {
      registerObserver: vi.fn(() => "obs-1"),
      unregisterObserver: vi.fn(),
    },
    Items: {
      get: vi.fn(),
      trashTx: vi.fn(),
    },
    logError: vi.fn(),
  };

  return {
    listeners,
    prefs,
    reader,
    readerDoc,
    nativeInkBtn,
    nativeHighlightBtn,
    endSlot,
    pdfWin,
    view,
    state,
    setToolCalls,
    addedAnnotations,
  };
}

describe("ReaderEnhancementsController brush & straight-line tools", () => {
  let env: ReturnType<typeof createFakeReaderEnv>;
  let controller: ReaderEnhancementsController;

  beforeEach(async () => {
    env = createFakeReaderEnv();
    controller = new ReaderEnhancementsController(new AnnotationStore(), {
      onMarginModeChanged: vi.fn(),
      onRevealInMargin: vi.fn(async () => {}),
      onOpenSummaryForAttachment: vi.fn(async () => {}),
    });
    controller.start();

    const renderToolbarHandlers = env.listeners.get("renderToolbar") || [];
    for (const h of renderToolbarHandlers) {
      h({
        reader: env.reader,
        doc: env.readerDoc as unknown as Document,
        append: (...nodes: any[]) => env.endSlot.append(...nodes),
      });
    }
    await Promise.resolve();
    await Promise.resolve();
  });

  afterEach(() => {
    controller?.stop();
    delete (globalThis as any).Zotero;
  });

  it("activates ink tool when clicking Straight-Line button and returns to pointer when toggled off", () => {
    const lineBtn = env.readerDoc.querySelector('[data-np-role="straight-ink"]')!;
    expect(lineBtn).toBeTruthy();

    lineBtn.click();
    expect(env.state.tool.type).toBe("ink");
    expect(env.state.tool.size).toBe(2);
    expect(env.state.tool.color).toBe("#5fb236");
    expect(lineBtn.classList.contains("active")).toBe(true);

    lineBtn.click();
    expect(env.state.tool.type).toBe("pointer");
    expect(lineBtn.classList.contains("active")).toBe(false);
  });

  it("combines Transparent Marker + Straight-Line cleanly and restores Normal Pen on native ink click", () => {
    const lineBtn = env.readerDoc.querySelector('[data-np-role="straight-ink"]')!;
    const markerBtn = env.readerDoc.querySelector('[data-np-role="ink-marker"]')!;

    // 1. Enable Transparent Marker -> yellow, size 9
    markerBtn.click();
    expect(env.state.tool.type).toBe("ink");
    expect(env.state.tool.size).toBe(9);
    expect(env.state.tool.color).toBe("#ffd400");

    // 2. Also enable Straight-Line -> keeps marker width/color for straight highlighter!
    lineBtn.click();
    expect(env.state.tool.type).toBe("ink");
    expect(env.state.tool.size).toBe(9);
    expect(env.state.tool.color).toBe("#ffd400");
    expect(lineBtn.classList.contains("active")).toBe(true);
    expect(markerBtn.classList.contains("active")).toBe(true);

    // 3. Click Zotero native ink button -> exits both modes, switches to normal pen size 2
    const nativeEv = env.nativeInkBtn.click();
    expect(nativeEv.defaultPrevented).toBe(true);
    expect(lineBtn.classList.contains("active")).toBe(false);
    expect(markerBtn.classList.contains("active")).toBe(false);
    expect(env.state.tool.type).toBe("ink");
    expect(env.state.tool.size).toBe(2);
  });

  it("exits Notes-Plus brush modes cleanly when user clicks native Highlight button", () => {
    const markerBtn = env.readerDoc.querySelector('[data-np-role="ink-marker"]')!;
    markerBtn.click();
    expect(markerBtn.classList.contains("active")).toBe(true);

    const clickEv = env.nativeHighlightBtn.click();
    expect(clickEv.defaultPrevented).toBe(false);
    expect(markerBtn.classList.contains("active")).toBe(false);
  });

  it("keeps crisp 2-point straight lines, writes shape='line' & marker metadata, and prevents auto-merge", () => {
    const markerBtn = env.readerDoc.querySelector('[data-np-role="ink-marker"]')!;
    const lineBtn = env.readerDoc.querySelector('[data-np-role="straight-ink"]')!;
    markerBtn.click();
    lineBtn.click();

    // Simulate Zotero's mousedown creating action
    env.view.action = {
      type: "ink",
      annotation: {
        type: "ink",
        color: "#ffd400",
        position: { pageIndex: 0, width: 9, paths: [[10, 100]] },
      },
    };
    env.pdfWin.dispatchEvent(new Event("mousedown"));
    expect(env.view.action.annotation.position.npMarker).toBe(true);
    expect(env.view.action.annotation.position._myZoteroOpacity).toBe(0.35);

    // Simulate pointermove with jittery points
    env.view.action.annotation.position.paths[0].push(50, 114, 120, 95);
    env.pdfWin.dispatchEvent(new Event("pointermove"));
    expect(env.view.action.annotation.position.paths[0]).toEqual([10, 100, 120, 100]);
    expect(env.view.action.annotation.position.shape).toBe("line");

    // Simulate pointerup (capture) at (180, 102) -> snapped to (180, 100) and clears _lastAddedInkAnnotationID
    const upEv: any = new Event("pointerup");
    upEv.pdfX = 180;
    upEv.pdfY = 102;
    env.pdfWin.dispatchEvent(upEv);
    expect(env.view._lastAddedInkAnnotationID).toBeNull();

    // Simulate Zotero's Chaikin smoothing bloating the path before calling `_onAddAnnotation`
    const bloated = {
      type: "ink",
      color: "#ffd400",
      position: {
        pageIndex: 0,
        width: 9,
        paths: [[10, 100, 52.5, 100, 95, 100, 137.5, 100, 180, 100]],
      },
    };
    env.view._onAddAnnotation(bloated);

    expect(env.addedAnnotations).toHaveLength(1);
    expect(env.addedAnnotations[0].position.paths[0]).toEqual([10, 100, 180, 100]);
    expect(env.addedAnnotations[0].position.shape).toBe("line");
    expect(env.addedAnnotations[0].position.npMarker).toBe(true);
    expect(env.addedAnnotations[0].position.npOpacity).toBe(0.35);
    expect(env.addedAnnotations[0].position._myZoteroOpacity).toBe(0.35);
  });

  it("exposes marker, straight-line, circle, and opacity presets in createColorContextMenu", () => {
    const markerBtn = env.readerDoc.querySelector('[data-np-role="ink-marker"]')!;
    markerBtn.click();

    const groups: any[][] = [];
    const handlers = env.listeners.get("createColorContextMenu") || [];
    for (const h of handlers) {
      h({
        reader: env.reader,
        doc: env.readerDoc as unknown as Document,
        params: {},
        append: (...items: any[]) => groups.push(items),
      });
    }

    expect(groups.length).toBeGreaterThanOrEqual(2);
    const flatLabels = groups.flat().map((item) => item.label);
    expect(flatLabels.some((l) => l.includes("透明高亮画笔"))).toBe(true);
    expect(flatLabels.some((l) => l.includes("直线约束"))).toBe(true);
    expect(flatLabels.some((l) => l.includes("圆形画笔"))).toBe(true);
    expect(flatLabels.some((l) => l.includes("50%"))).toBe(true);

    const pct50 = groups.flat().find((item) => item.label.includes("50%"));
    pct50.onCommand();
    expect(markerBtn.title).toContain("50%");
  });

  it("hides scattered empty ink cards in left sidebar by default and lets user toggle them with 1-line bar", () => {
    // Build Zotero left sidebar DOM (`#annotationsView > #annotations > .annotation`)
    const annotationsView = env.readerDoc.createElement("div");
    annotationsView.setAttribute("id", "annotationsView");
    const annotationsList = env.readerDoc.createElement("div");
    annotationsList.setAttribute("id", "annotations");
    annotationsView.appendChild(annotationsList);
    env.readerDoc.body.appendChild(annotationsView);

    const addCard = (id: string) => {
      const card = env.readerDoc.createElement("div");
      card.className = "annotation";
      card.setAttribute("data-sidebar-annotation-id", id);
      annotationsList.appendChild(card);
      return card;
    };

    const inkEmpty1 = addCard("INK_EMPTY_1");
    const inkEmpty2 = addCard("INK_EMPTY_2");
    const inkCommented = addCard("INK_COMMENTED");
    const inkExtracted = addCard("INK_EXTRACTED");
    const highlightCard = addCard("HL_1");

    env.state.annotations = [
      { id: "INK_EMPTY_1", type: "ink", comment: "", text: "", tags: [] },
      { id: "INK_EMPTY_2", type: "ink", comment: "", text: "", tags: [] },
      { id: "INK_COMMENTED", type: "ink", comment: "关键结论", text: "", tags: [] },
      { id: "INK_EXTRACTED", type: "ink", comment: "", text: "", tags: [] },
      { id: "HL_1", type: "highlight", comment: "", text: "高亮原文", tags: [] },
    ];
    // Simulate Zotero DB holding extracted annotationText on INK_EXTRACTED (omitted by Zotero's toJSONSync)
    (globalThis as any).Zotero.Items.get = vi.fn(() => ({
      getAnnotations: () => [
        { key: "INK_EXTRACTED", annotationType: "ink", annotationText: "提取的直线句", annotationComment: "", getTags: () => [] },
      ],
    }));

    // Re-run renderToolbar to attach sidebar filter against the newly built `#annotations`
    const renderToolbarHandlers = env.listeners.get("renderToolbar") || [];
    for (const h of renderToolbarHandlers) {
      h({
        reader: env.reader,
        doc: env.readerDoc as unknown as Document,
        append: () => {},
      });
    }

    // Scattered empty ink cards are hidden; commented ink, extracted-text ink, and highlights stay visible
    expect(inkEmpty1.getAttribute("data-np-hidden-ink")).toBe("1");
    expect(inkEmpty2.getAttribute("data-np-hidden-ink")).toBe("1");
    expect(inkCommented.getAttribute("data-np-hidden-ink")).toBeNull();
    expect(inkExtracted.getAttribute("data-np-hidden-ink")).toBeNull();
    expect(highlightCard.getAttribute("data-np-hidden-ink")).toBeNull();

    // Compact toggle bar shows count and expands/collapses on click
    const bar = env.readerDoc.querySelector(".np-sidebar-ink-bar")!;
    expect(bar).toBeTruthy();
    expect(bar.querySelector(".np-sidebar-ink-label")?.textContent).toContain("已隐藏 2 条零散画笔");

    const toggleBtn = bar.querySelector(".np-sidebar-ink-toggle")!;
    toggleBtn.click();
    expect(inkEmpty1.getAttribute("data-np-hidden-ink")).toBeNull();
    expect(inkEmpty2.getAttribute("data-np-hidden-ink")).toBeNull();
    expect(bar.querySelector(".np-sidebar-ink-label")?.textContent).toContain("已显示 2 条零散画笔");

    toggleBtn.click();
    expect(inkEmpty1.getAttribute("data-np-hidden-ink")).toBe("1");
    expect(inkEmpty2.getAttribute("data-np-hidden-ink")).toBe("1");
  });

  it("renders a 写入日志 button in PDF text selection popup and passes text with source link", async () => {
    const writtenPayloads: any[] = [];
    controller.stop();
    controller = new ReaderEnhancementsController(new AnnotationStore(), {
      onMarginModeChanged: vi.fn(),
      onRevealInMargin: vi.fn(async () => {}),
      onOpenSummaryForAttachment: vi.fn(async () => {}),
      onWriteSelectionToLog: vi.fn(async (_reader, payload) => {
        writtenPayloads.push(payload);
      }),
    });
    controller.start();

    (globalThis as any).Zotero.Items.get = vi.fn((id: number) => {
      if (id === 101) return { id: 101, key: "ATTKEY1", parentID: 202, libraryID: 1 };
      if (id === 202) return { id: 202, getDisplayTitle: () => "国际收支与汇率政策" };
      return null;
    });

    const popupContainer = env.readerDoc.createElement("div");
    const handlers = env.listeners.get("renderTextSelectionPopup") || [];
    const latestHandler = handlers[handlers.length - 1];
    latestHandler({
      reader: env.reader,
      doc: env.readerDoc as unknown as Document,
      params: {
        annotation: {
          text: "汇率调整是恢复国际收支平衡的重要手段",
          pageLabel: "15",
          key: "ANNKEY9",
          color: "#ffd400",
        },
      },
      append: (...nodes: any[]) => popupContainer.append(...nodes),
    });

    const logBtn = popupContainer.querySelector('[data-np-role="selection-write-log"]')!;
    expect(logBtn).toBeTruthy();
    expect(logBtn.textContent).toBe("写入日志");

    logBtn.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(writtenPayloads).toHaveLength(1);
    expect(writtenPayloads[0].text).toBe(
      "汇率调整是恢复国际收支平衡的重要手段 — [国际收支与汇率政策 p.15](zotero://open-pdf/library/items/ATTKEY1?page=15&annotation=ANNKEY9)",
    );
    expect(writtenPayloads[0].color).toBe("#ffd400");
    expect(logBtn.textContent).toBe("已写入 ✓");
  });
});
