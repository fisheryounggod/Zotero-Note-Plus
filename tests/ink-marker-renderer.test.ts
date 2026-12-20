import { describe, expect, it } from "vitest";
import { installInkMarkerRendering } from "../src/zotero/ink-marker-renderer";

class FakePage {
  _pageIndex: number;
  _layer: any;
  _originalPage: any;
  renderCount = 0;
  originalApplyCount = 0;

  constructor(pageIndex = 0, themeColorScheme: "light" | "dark" = "light") {
    this._pageIndex = pageIndex;
    this._layer = { _themeColorScheme: themeColorScheme };
  }

  get pageIndex() {
    return this._pageIndex;
  }

  _pushInk(items: any[], annotation: any) {
    items.push({
      kind: "path",
      d: `M${annotation?.position?.paths?.[0]?.[0] ?? 0} 0`,
      stroke: annotation?.color ?? "#000",
    });
    return items;
  }

  _createRectElement(_doc: any, item: any) {
    return { tagName: "div", className: "overlayRect", color: item.color || "" };
  }

  _createVectorElement(_doc: any, item: any) {
    return { tagName: "path", d: item.d || "", opacity: item.opacity };
  }

  _applyDisplayList(_items: any[]) {
    this.originalApplyCount += 1;
  }

  render() {
    this.renderCount += 1;
  }
}

function makeView(pages: any[], annotations: any[] = []) {
  const handlers: Record<string, (...args: any[]) => void> = {};
  return {
    _pages: pages,
    _annotations: annotations,
    _getPageAnnotations(pageIndex: number) {
      return this._annotations.filter((x: any) => x.position.pageIndex === pageIndex);
    },
    _iframeWindow: {
      PDFViewerApplication: {
        eventBus: {
          on: (name: string, handler: any) => {
            handlers[name] = handler;
          },
          off: (name: string) => {
            delete handlers[name];
          },
        },
      },
    },
    handlers,
  };
}

describe("transparent ink renderer", () => {
  it("applies opacity and multiply blend to Notes-Plus and My Zotero markers in light mode", () => {
    const first = new FakePage(0, "light");
    const second = new FakePage(1, "dark");
    const view = makeView([first, second]);

    const uninstall = installInkMarkerRendering(view);

    const npItems: any[] = [];
    first._pushInk(npItems, {
      color: "#5fb236",
      position: { pageIndex: 0, paths: [[1, 2]], npMarker: true, npOpacity: 0.35 },
    });
    expect(npItems[0].opacity).toBe(0.35);
    expect(npItems[0].blend).toBe("multiply");

    // Obsidian My Zotero `_myZoteroOpacity` compatibility
    const mzItems: any[] = [];
    first._pushInk(mzItems, {
      color: "#ffd400",
      position: { pageIndex: 0, paths: [[5, 6]], _myZoteroOpacity: 0.4 },
    });
    expect(mzItems[0].opacity).toBe(0.4);
    expect(mzItems[0].blend).toBe("multiply");

    // Dark mode omits multiply
    const darkItems: any[] = [];
    second._pushInk(darkItems, {
      color: "#ffd400",
      position: { pageIndex: 1, paths: [[5, 6]], _myZoteroOpacity: 0.35 },
    });
    expect(darkItems[0].opacity).toBe(0.35);
    expect(darkItems[0].blend).toBeUndefined();

    // Ordinary opaque ink untouched
    const plain: any[] = [];
    second._pushInk(plain, { color: "#5fb236", position: { pageIndex: 1, paths: [[1, 2]] } });
    expect(plain[0]).not.toHaveProperty("opacity");
    expect(plain[0]).not.toHaveProperty("blend");

    uninstall();
  });

  it("splits overlayVector SVGs by blend mode and delegates to original when unblended", () => {
    const page = new FakePage(0, "light");
    const makeEl = (tag: string) => {
      const attrs: Record<string, string> = {};
      const el: any = {
        tagName: tag,
        attrs,
        style: {} as Record<string, string>,
        children: [] as any[],
        className: "",
        setAttribute(k: string, v: string) {
          attrs[k] = v;
          if (k === "class") el.className = v;
        },
        append(...nodes: any[]) {
          el.children.push(...nodes);
        },
        replaceChildren(...nodes: any[]) {
          el.children = [...nodes];
        },
        remove() {
          el.removed = true;
        },
      };
      return el;
    };
    const fakeDoc = {
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    };
    let overlayEl: any = null;
    const pageDiv: any = {
      ownerDocument: fakeDoc,
      querySelector: (sel: string) => (sel.includes("annotationOverlay") ? overlayEl : null),
      append: (el: any) => {
        overlayEl = el;
      },
    };
    page._originalPage = { div: pageDiv, viewport: { width: 600, height: 800 } };
    const view = makeView([page]);

    const uninstall = installInkMarkerRendering(view);

    // Unblended list delegates straight to original `_applyDisplayList`
    page._applyDisplayList([{ kind: "path", d: "M0 0L10 10" }]);
    expect(page.originalApplyCount).toBe(1);

    // Blended list creates separate `<svg class="overlayVector">` for multiply vs normal
    page._applyDisplayList([
      { kind: "path", d: "M0 0L10 10" },
      { kind: "path", d: "M0 20L10 20", opacity: 0.35, blend: "multiply" },
      { kind: "path", d: "M0 30L10 30", opacity: 0.35, blend: "multiply" },
      { kind: "path", d: "M0 40L10 40" },
    ]);
    expect(page.originalApplyCount).toBe(1);
    expect(overlayEl).toBeTruthy();
    const svgs = overlayEl.children;
    expect(svgs).toHaveLength(3);
    expect(svgs[0].style.mixBlendMode).toBeUndefined();
    expect(svgs[1].style.mixBlendMode).toBe("multiply");
    expect(svgs[1].children).toHaveLength(2);
    expect(svgs[2].style.mixBlendMode).toBeUndefined();

    uninstall();
  });

  it("renders cross-page merged ink annotations (`pagePositions`) on secondary pages", () => {
    const crossPageInk = {
      id: "ANN1",
      type: "ink",
      color: "#5fb236",
      position: {
        pageIndex: 0,
        width: 2,
        shape: "line",
        paths: [[10, 20, 100, 20]],
        _myZoteroOpacity: 0.35,
        pagePositions: [{ pageIndex: 1, width: 2, shape: "line", paths: [[50, 80, 150, 80]] }],
      },
    };
    const page1 = new FakePage(1, "light");
    const view = makeView([page1], [crossPageInk]);

    const uninstall = installInkMarkerRendering(view);

    expect(view._getPageAnnotations(1)).toContain(crossPageInk);
    const items: any[] = [];
    page1._pushInk(items, crossPageInk);
    expect(items).toHaveLength(1);
    expect(items[0].d).toBe("M50 0");
    expect(items[0].opacity).toBe(0.35);
    expect(items[0].blend).toBe("multiply");

    uninstall();
    expect(view._getPageAnnotations(1)).toHaveLength(0);
  });

  it("covers pages created after installation and refreshes all existing pages on first patch", () => {
    const view = makeView([]);
    const uninstall = installInkMarkerRendering(view);

    const late0 = new FakePage(0, "light");
    const late1 = new FakePage(1, "light");
    view._pages.push(late0, late1);
    view.handlers.pagerendered?.({ pageNumber: 2 });

    expect(late0.renderCount).toBe(1);
    expect(late1.renderCount).toBe(1);

    const items: any[] = [];
    late0._pushInk(items, {
      color: "#5fb236",
      position: { pageIndex: 0, paths: [[1, 2]], npMarker: true, npOpacity: 0.2 },
    });
    expect(items[0].opacity).toBe(0.2);

    uninstall();
  });

  it("restores original prototype methods when the last reader is closed", () => {
    const page = new FakePage();
    const originalPush = page._pushInk;
    const originalApply = page._applyDisplayList;
    const view = makeView([page]);

    const uninstall = installInkMarkerRendering(view);
    expect(page._pushInk).not.toBe(originalPush);
    expect(page._applyDisplayList).not.toBe(originalApply);

    uninstall();
    expect(page._pushInk).toBe(originalPush);
    expect(page._applyDisplayList).toBe(originalApply);
  });

  it("patches separate reader iframe prototypes independently", () => {
    class OtherReaderPage extends FakePage {}
    OtherReaderPage.prototype._pushInk = function (items: any[], annotation: any) {
      items.push({ kind: "path", stroke: annotation.color });
      return items;
    };
    const first = new FakePage();
    const second = new OtherReaderPage();
    const originalSecond = second._pushInk;
    const uninstallFirst = installInkMarkerRendering(makeView([first]));
    const uninstallSecond = installInkMarkerRendering(makeView([second]));

    const marked = { color: "#ff0", position: { paths: [[1, 2]], npMarker: true, npOpacity: 0.35 } };
    const before: any[] = [];
    second._pushInk(before, marked);
    expect(before[0].opacity).toBe(0.35);

    uninstallFirst();
    const after: any[] = [];
    second._pushInk(after, marked);
    expect(after[0].opacity).toBe(0.35);

    uninstallSecond();
    expect(second._pushInk).toBe(originalSecond);
  });

  it("renders transparent marker ink thumbnails with multiply blend in PDFRenderer._renderAnnotationImage", async () => {
    const strokeRecords: Array<{ alpha: number; op: string }> = [];
    class FakePDFRenderer {
      async _renderPageRegion() {
        const ctx: any = {
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          save() {},
          restore() {
            this.globalAlpha = 1;
            this.globalCompositeOperation = "source-over";
          },
          stroke() {
            strokeRecords.push({
              alpha: this.globalAlpha,
              op: this.globalCompositeOperation,
            });
          },
        };
        return { canvas: {}, ctx, viewport: {} };
      }

      async _renderAnnotationImage(_annotation: any) {
        const rendered = await this._renderPageRegion();
        rendered.ctx.stroke();
        return "data:image/png;base64,ok";
      }
    }

    const renderer = new FakePDFRenderer();
    const originalRenderImage = renderer._renderAnnotationImage;
    const view: any = makeView([new FakePage(0, "light")]);
    view._pdfRenderer = renderer;

    const uninstall = installInkMarkerRendering(view);

    await renderer._renderAnnotationImage({
      type: "ink",
      position: { pageIndex: 0, paths: [[1, 2, 10, 2]], _myZoteroOpacity: 0.35 },
    });
    expect(strokeRecords).toEqual([{ alpha: 0.35, op: "multiply" }]);

    // Ordinary opaque ink leaves stroke untouched
    await renderer._renderAnnotationImage({
      type: "ink",
      position: { pageIndex: 0, paths: [[1, 2, 10, 2]] },
    });
    expect(strokeRecords[1]).toEqual({ alpha: 1, op: "source-over" });

    uninstall();
    expect(renderer._renderAnnotationImage).toBe(originalRenderImage);
  });
});
