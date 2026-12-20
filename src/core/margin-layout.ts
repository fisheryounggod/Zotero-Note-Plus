/**
 * Margin comment distribution and collision-free vertical layout algorithms.
 * Migrated from My Zotero (`margin-comment-layout.mjs` & `obsidian-margin-comments.js`).
 */

import type { MarginDisplayMode } from "./constants";

export interface MarginAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface MarginPositionedItem<T = unknown> {
  id: string;
  anchor: MarginAnchor;
  data: T;
}

export interface LayoutCardInput {
  id: string;
  anchorTop: number;
  height: number;
}

export interface LayoutCardResult extends LayoutCardInput {
  y: number;
}

/**
 * Split a page's margin comments between left and right gutters in reading order.
 */
export function distributeMarginComments<T>(
  items: MarginPositionedItem<T>[],
  mode: MarginDisplayMode = "both",
): { left: MarginPositionedItem<T>[]; right: MarginPositionedItem<T>[] } {
  const sides = {
    left: [] as MarginPositionedItem<T>[],
    right: [] as MarginPositionedItem<T>[],
  };
  if (mode === "off") return sides;

  const ordered = [...items].sort(
    (a, b) => a.anchor.top - b.anchor.top || a.id.localeCompare(b.id),
  );

  if (mode === "left") {
    sides.left.push(...ordered);
    return sides;
  }
  if (mode === "right") {
    sides.right.push(...ordered);
    return sides;
  }

  ordered.forEach((item, index) => {
    sides[index % 2 === 0 ? "left" : "right"].push(item);
  });
  return sides;
}

/**
 * Compute dynamic preview line clamp (2–10 lines) based on vertical clearance
 * to the next annotation on the same margin column.
 */
export function computePreviewLines(
  idealTop: number,
  nextAnchorTop: number | undefined,
  pageHeight: number,
  padding = 8,
  gap = 8,
  lineHeight = 18,
  minLines = 2,
  maxLines = 10,
): number {
  const ceiling = nextAnchorTop !== undefined ? nextAnchorTop - gap : pageHeight - padding;
  const availableHeight = Math.max(0, Math.min(pageHeight - padding, ceiling) - idealTop);
  const contentHeight = Math.max(0, availableHeight - 16);
  return Math.max(minLines, Math.min(maxLines, Math.floor(contentHeight / lineHeight)));
}

/**
 * Collision-free vertical packing of margin cards within `[padding, pageHeight - padding]`.
 * First pushes cards downward to avoid overlap, then nudges back upward if the stack
 * hits the bottom edge of the page, while keeping strict non-overlapping invariants.
 */
export function layoutMarginCards(
  items: LayoutCardInput[],
  options: { pageHeight: number; padding?: number; gap?: number },
): LayoutCardResult[] {
  const padding = Math.max(0, options.padding ?? 8);
  const gap = Math.max(0, options.gap ?? 8);
  const bottom = Math.max(padding, options.pageHeight - padding);

  const sorted = [...items]
    .map((item) => ({ ...item, height: Math.max(24, item.height) }))
    .sort((a, b) => a.anchorTop - b.anchorTop || a.id.localeCompare(b.id));

  const positioned: LayoutCardResult[] = [];
  for (const item of sorted) {
    const desired = Math.max(padding, Math.min(bottom - item.height, item.anchorTop));
    const prev = positioned[positioned.length - 1];
    positioned.push({
      ...item,
      y: prev ? Math.max(desired, prev.y + prev.height + gap) : desired,
    });
  }

  // Backward pull-up pass when bottom overflows
  for (let idx = positioned.length - 1; idx >= 0; idx -= 1) {
    const item = positioned[idx];
    const next = positioned[idx + 1];
    const latest = next ? next.y - gap - item.height : bottom - item.height;
    item.y = Math.max(padding, Math.min(item.y, latest));
  }

  // Final forward pass guarantees no overlap even when total height exceeds pageHeight
  for (let idx = 1; idx < positioned.length; idx += 1) {
    const prev = positioned[idx - 1];
    positioned[idx].y = Math.max(positioned[idx].y, prev.y + prev.height + gap);
  }

  return positioned;
}

/**
 * Convert PDF bottom-up annotation rects or ink paths into viewport bounding box.
 */
export function computeAnnotationAnchor(
  position: { rects?: number[][]; paths?: number[][] } | null | undefined,
  viewport: { width: number; height: number; convertToViewportPoint: (x: number, y: number) => [number, number] },
): MarginAnchor | null {
  if (!position) return null;

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  const rects = position.rects || [];
  for (const rect of rects) {
    if (!Array.isArray(rect) || rect.length < 4) continue;
    const a = viewport.convertToViewportPoint(rect[0], rect[1]);
    const b = viewport.convertToViewportPoint(rect[2], rect[3]);
    left = Math.min(left, a[0], b[0]);
    top = Math.min(top, a[1], b[1]);
    right = Math.max(right, a[0], b[0]);
    bottom = Math.max(bottom, a[1], b[1]);
  }

  if (!Number.isFinite(left) && Array.isArray(position.paths)) {
    for (const path of position.paths) {
      if (!Array.isArray(path)) continue;
      for (let i = 0; i + 1 < path.length; i += 2) {
        const pt = viewport.convertToViewportPoint(path[i], path[i + 1]);
        left = Math.min(left, pt[0]);
        right = Math.max(right, pt[0]);
        top = Math.min(top, pt[1]);
        bottom = Math.max(bottom, pt[1]);
      }
    }
  }

  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
    return null;
  }

  return {
    left: Math.max(0, Math.min(viewport.width, left)),
    right: Math.max(0, Math.min(viewport.width, right)),
    top: Math.max(4, Math.min(viewport.height - 4, top)),
    bottom: Math.max(4, Math.min(viewport.height - 4, bottom)),
  };
}
