import { applyMarkerToInkDisplayItem, markerOpacity } from "../core/ink-marker";
import { getInkPositionForPage, inkPositionAffectsPage } from "../core/ink-utils";
import { inkLog } from "./ink-diagnostics";

/**
 * Zotero's reader renders ink annotations with its own `Page` class (reader.js).
 * `Page._pushInk(items, annotation)` pushes `{ kind: "path", ... }` items and
 * `_createVectorElement()` honours `item.opacity`, while `_applyDisplayList()`
 * wraps consecutive vector primitives in `<svg class="overlayVector">`.
 *
 * To match Obsidian My Zotero's highlighter quality and cross-page straight lines:
 * 1. `_pushInk` reads both Notes-Plus (`npMarker`/`npOpacity`) and Obsidian My
 *    Zotero (`_myZoteroOpacity`) metadata, sets `item.opacity` and (in light
 *    mode) `item.blend = "multiply"`, and resolves cross-page `pagePositions`.
 * 2. `_applyDisplayList` splits `<svg class="overlayVector">` whenever a vector
 *    item carries `item.blend` and sets `svg.style.mixBlendMode = item.blend`
 *    so transparent marker strokes never wash out black PDF text (delegating
 *    directly to Zotero's original implementation when no blended vector exists).
 * 3. `view._getPageAnnotations` includes cross-page merged ink annotations whose
 *    `position.pagePositions` matches the page being rendered.
 *
 * Each reader iframe loads its own `Page` prototype, so every iframe prototype
 * is patched independently with reference counting and restored on uninstall.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

interface PrototypePatchEntry {
  originalPushInk: any;
  originalApplyDisplayList?: any;
  refs: number;
}

interface RendererPatchEntry {
  originalRenderAnnotationImage: any;
  refs: number;
}

const patchedPrototypes = new Map<any, PrototypePatchEntry>();
const patchedRenderers = new Map<any, RendererPatchEntry>();

function findPagePrototype(view: any): any {
  for (const page of view?._pages ?? []) {
    const proto = Object.getPrototypeOf(page);
    if (proto && typeof proto._pushInk === "function") return proto;
  }
  return null;
}

/**
 * Redraws the pages that are already on screen. `Page.render()` compares the
 * display-list signature and skips unchanged pages, so this only repaints the
 * pages whose ink display items actually changed.
 */
function refreshRenderedPages(view: any): void {
  for (const page of view?._pages ?? []) {
    try {
      page.render?.();
    } catch {
      // The page may already be closed.
    }
  }
}

/**
 * Installs transparent-marker (opacity + light-mode multiply) and cross-page
 * ink rendering hooks for one reader view. Returns an uninstall function.
 */
export function installInkMarkerRendering(view: any): () => void {
  let registeredProto: any = null;
  let registeredRendererProto: any = null;

  const ensureRendererPatched = (): boolean => {
    if (registeredRendererProto) return true;
    const renderer = view?._pdfRenderer;
    if (!renderer) return false;
    const proto = Object.getPrototypeOf(renderer);
    if (!proto || typeof proto._renderAnnotationImage !== "function") return false;

    let entry = patchedRenderers.get(proto);
    if (!entry) {
      const originalRenderAnnotationImage = proto._renderAnnotationImage;
      proto._renderAnnotationImage = async function (annotation: any) {
        const opacity =
          annotation?.type === "ink" ? markerOpacity(annotation?.position, annotation) : undefined;
        if (opacity === undefined || typeof this._renderPageRegion !== "function") {
          return originalRenderAnnotationImage.call(this, annotation);
        }

        const originalRenderPageRegion = this._renderPageRegion;
        this._renderPageRegion = async function (page: any, pageRect: any) {
          const rendered = await originalRenderPageRegion.call(this, page, pageRect);
          if (rendered?.ctx && typeof rendered.ctx.stroke === "function") {
            const ctx = rendered.ctx;
            const origStroke = ctx.stroke;
            ctx.stroke = function (...args: any[]) {
              ctx.save?.();
              ctx.globalAlpha = opacity;
              ctx.globalCompositeOperation = "multiply";
              try {
                return origStroke.apply(this, args);
              } finally {
                ctx.restore?.();
              }
            };
          }
          return rendered;
        };

        try {
          return await originalRenderAnnotationImage.call(this, annotation);
        } finally {
          this._renderPageRegion = originalRenderPageRegion;
        }
      };

      entry = { originalRenderAnnotationImage, refs: 0 };
      patchedRenderers.set(proto, entry);
      inkLog("patched reader PDFRenderer._renderAnnotationImage prototype");
    }

    entry.refs += 1;
    registeredRendererProto = proto;
    return true;
  };

  const ensurePatched = (): "already" | "newly" | "none" => {
    if (registeredProto) return "already";
    const proto = findPagePrototype(view);
    if (!proto) return "none";

    let entry = patchedPrototypes.get(proto);
    if (!entry) {
      const originalPushInk = proto._pushInk;
      const originalApplyDisplayList =
        typeof proto._applyDisplayList === "function" ? proto._applyDisplayList : undefined;

      proto._pushInk = function (items: any[], annotation: any) {
        const start = items.length;
        const pageIndex = typeof this._pageIndex === "number" ? this._pageIndex : this.pageIndex;
        let effectiveAnnotation = annotation;
        if (
          typeof pageIndex === "number" &&
          annotation?.position &&
          Array.isArray(annotation.position.pagePositions) &&
          annotation.position.pageIndex !== pageIndex
        ) {
          const slice = getInkPositionForPage(annotation.position, pageIndex);
          if (!slice) return undefined;
          effectiveAnnotation = { ...annotation, position: slice };
        }
        const result = originalPushInk.call(this, items, effectiveAnnotation);
        try {
          const dark = this._layer?._themeColorScheme === "dark";
          applyMarkerToInkDisplayItem(items, start, annotation?.position, {
            dark,
            annotation,
          });
        } catch {
          // Rendering ordinary Zotero ink must remain reliable.
        }
        return result;
      };

      if (originalApplyDisplayList) {
        proto._applyDisplayList = function (items: any[]) {
          const hasBlendedVector =
            Array.isArray(items) &&
            items.some((item) => item && item.kind !== "rect" && Boolean(item.blend));
          if (!hasBlendedVector) {
            return originalApplyDisplayList.call(this, items);
          }

          try {
            const pageDiv = this._originalPage?.div;
            const viewport = this._originalPage?.viewport;
            if (!pageDiv || !viewport) {
              return originalApplyDisplayList.call(this, items);
            }
            const doc: Document = pageDiv.ownerDocument;
            let overlay = pageDiv.querySelector(":scope > .annotationOverlay");
            if (!items.length) {
              overlay?.remove();
              return;
            }
            if (!overlay) {
              overlay = doc.createElement("div");
              overlay.className = "annotationOverlay";
              pageDiv.append(overlay);
            }
            const { width, height } = viewport;
            const children: Element[] = [];
            let svg: SVGSVGElement | null = null;
            let svgBlend = "";

            for (const item of items) {
              if (item.kind === "rect") {
                children.push(this._createRectElement(doc, item));
                svg = null;
                svgBlend = "";
              } else {
                const itemBlend = item.blend ? String(item.blend) : "";
                if (!svg || svgBlend !== itemBlend) {
                  svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
                  svg.setAttribute("class", "overlayVector");
                  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
                  if (itemBlend) {
                    svg.style.mixBlendMode = itemBlend;
                  }
                  children.push(svg);
                  svgBlend = itemBlend;
                }
                svg.append(this._createVectorElement(doc, item));
              }
            }
            overlay.replaceChildren(...children);
          } catch {
            return originalApplyDisplayList.call(this, items);
          }
        };
      }

      entry = { originalPushInk, originalApplyDisplayList, refs: 0 };
      patchedPrototypes.set(proto, entry);
      inkLog(
        `patched reader Page._pushInk${originalApplyDisplayList ? " + _applyDisplayList" : ""} prototype`,
      );
    }

    entry.refs += 1;
    registeredProto = proto;
    return "newly";
  };

  // Support cross-page merged straight lines (`position.pagePositions`) in `_getPageAnnotations`.
  const originalGetPageAnnotations =
    typeof view?._getPageAnnotations === "function" ? view._getPageAnnotations : null;
  if (originalGetPageAnnotations) {
    view._getPageAnnotations = function (pageIndex: number) {
      const base: any[] = originalGetPageAnnotations.call(this, pageIndex) || [];
      const all: any[] = this._annotations || [];
      let extras: any[] | null = null;
      for (const ann of all) {
        if (
          ann?.type === "ink" &&
          Array.isArray(ann.position?.pagePositions) &&
          ann.position.pageIndex !== pageIndex &&
          inkPositionAffectsPage(ann.position, pageIndex) &&
          !base.includes(ann)
        ) {
          if (!extras) extras = [];
          extras.push(ann);
        }
      }
      return extras ? [...base, ...extras] : base;
    };
  }

  inkLog(`install: pages=${view?._pages?.length ?? 0}`);
  const initialStatus = ensurePatched();
  ensureRendererPatched();
  if (initialStatus === "newly") {
    refreshRenderedPages(view);
  }

  const bus = view?._iframeWindow?.PDFViewerApplication?.eventBus;
  const onPageRendered = (event: any) => {
    ensureRendererPatched();
    const status = ensurePatched();
    if (status === "none") return;
    if (status === "newly") {
      // First time patching this iframe's Page prototype: refresh every already-built page.
      refreshRenderedPages(view);
      return;
    }
    const pageIndex = Number(event?.pageNumber) - 1;
    const page = view?._pages?.find((p: any) => p.pageIndex === pageIndex);
    try {
      page?.render?.();
    } catch {
      // Ignore pages that were closed in the meantime.
    }
  };
  bus?.on?.("pagerendered", onPageRendered);
  if (!bus) inkLog("install: PDF.js eventBus unavailable");

  return () => {
    try {
      bus?.off?.("pagerendered", onPageRendered);
    } catch {
      // ignore
    }
    if (originalGetPageAnnotations && view) {
      view._getPageAnnotations = originalGetPageAnnotations;
    }
    const entry = registeredProto && patchedPrototypes.get(registeredProto);
    if (entry && --entry.refs === 0) {
      registeredProto._pushInk = entry.originalPushInk;
      if (entry.originalApplyDisplayList) {
        registeredProto._applyDisplayList = entry.originalApplyDisplayList;
      }
      patchedPrototypes.delete(registeredProto);
      inkLog("restored reader Page prototype");
    }
    const rendererEntry = registeredRendererProto && patchedRenderers.get(registeredRendererProto);
    if (rendererEntry && --rendererEntry.refs === 0) {
      registeredRendererProto._renderAnnotationImage = rendererEntry.originalRenderAnnotationImage;
      patchedRenderers.delete(registeredRendererProto);
      inkLog("restored reader PDFRenderer prototype");
    }
  };
}
