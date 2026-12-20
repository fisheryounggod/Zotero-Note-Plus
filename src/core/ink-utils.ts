/**
 * Ink & Straight-Line Annotation Utilities
 * Migrated & aligned with Obsidian My Zotero (`ink-line-constraint.mjs`,
 * `ink-line-text.mjs`, `ink-line-crops.mjs`, `ink-pages.mjs`, and
 * `annotation-manager.js`).
 */

import { markerOpacity } from "./ink-marker";

export interface PdfChar {
  c: string;
  rect?: [number, number, number, number];
  ignorable?: boolean;
  spaceAfter?: boolean;
  lineBreakAfter?: boolean;
}

export interface InkCropPadding {
  x?: number;
  below?: number;
  above?: number;
}

export interface InkPagePosition {
  pageIndex: number;
  pageLabel?: string;
  width: number;
  shape?: "line" | "circle";
  paths: number[][];
  cropPaddings?: InkCropPadding[];
  npMarker?: boolean;
  npOpacity?: number;
  _myZoteroOpacity?: number;
}

export interface InkAnnotationPosition extends InkPagePosition {
  pagePositions?: InkPagePosition[];
}

export const DEFAULT_INK_LINE_CROP: Readonly<Required<InkCropPadding>> = Object.freeze({
  x: 6,
  below: 3,
  above: 18,
});

const CJK_OR_FULLWIDTH_SOURCE =
  "[\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\u3000-\\u303F\\uFF00-\\uFFEF\\u2014\\u2018\\u2019\\u201C\\u201D\\u2026\\u3001-\\u301F]";
const SPACE_AFTER_CJK_RE = new RegExp(`(${CJK_OR_FULLWIDTH_SOURCE}) +`, "g");
const SPACE_BEFORE_CJK_RE = new RegExp(` +(${CJK_OR_FULLWIDTH_SOURCE})`, "g");

/**
 * Clean recognized straight-line / merged ink text: strip line breaks,
 * CJK kerning spaces, stray punctuation spaces, and English hyphenation
 * (aligned with Obsidian My Zotero `ink-line-text.mjs`).
 */
export function cleanInkLineText(rawText: string | null | undefined): string {
  if (!rawText) return "";
  let text = String(rawText)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "");
  text = text.replace(/([A-Za-z])-[ \t]*\n+[ \t]*([A-Za-z])/g, "$1$2");
  text = text.replace(/[\s\u00A0\u3000]+/g, " ").trim();
  text = text
    .replace(SPACE_AFTER_CJK_RE, "$1")
    .replace(SPACE_BEFORE_CJK_RE, "$1")
    .replace(/ +([,.;:?!%)\]}])/g, "$1")
    .replace(/([([{]) +/g, "$1");
  return text.trim();
}

function roundCoord(value: number): number {
  return Number(value.toFixed(3));
}

/**
 * Update the last point for straight-line drawing, circle shape, or append a freehand point.
 * When `constrainLine === "horizontal"`, snaps Y to the start point's Y for crisp horizontal underlines.
 */
export function updateInkPath(
  path: number[],
  point: [number, number],
  constrainLine: boolean | "circle" | "horizontal",
  start: [number, number] = [path[0] ?? point[0], path[1] ?? point[1]],
): void {
  if (constrainLine === "circle") {
    const [x, y] = start;
    const dx = point[0] - x;
    const dy = point[1] - y;
    const diameter = Math.max(Math.abs(dx), Math.abs(dy));
    const cx = x + Math.sign(dx || 1) * (diameter / 2);
    const cy = y + Math.sign(dy || 1) * (diameter / 2);
    const radius = diameter / 2;
    path.length = 0;
    for (let i = 0; i <= 64; i += 1) {
      const angle = (2 * Math.PI * i) / 64;
      path.push(roundCoord(cx + Math.cos(angle) * radius), roundCoord(cy + Math.sin(angle) * radius));
    }
    return;
  }

  if (!constrainLine) {
    path.push(point[0], point[1]);
    return;
  }

  let targetX = point[0];
  let targetY = point[1];
  if (constrainLine === "horizontal") {
    targetY = start[1];
  } else {
    // Snap near-horizontal or near-vertical strokes within ~6 degrees for clean underlines
    const dx = targetX - start[0];
    const dy = targetY - start[1];
    if (Math.abs(dx) > 4 && Math.abs(dy) / Math.abs(dx) < 0.1) {
      targetY = start[1];
    } else if (Math.abs(dy) > 4 && Math.abs(dx) / Math.abs(dy) < 0.1) {
      targetX = start[0];
    }
  }

  if (path.length === 2) {
    path.push(targetX, targetY);
  } else if (path.length >= 4) {
    path[path.length - 2] = targetX;
    path[path.length - 1] = targetY;
  } else {
    path.push(targetX, targetY);
  }
}

/**
 * Rewrite an ink path in place so that it collapses into a single straight
 * segment from its start point to its current (or overridden) end point.
 *
 * Returns `false` when the path is too short to constrain (a single point
 * without an explicit end point).
 */
export function constrainInkPathToLine(
  path: number[],
  overrideEnd?: [number, number],
  overrideStart?: [number, number],
): boolean {
  if (!Array.isArray(path) || path.length < 2) return false;
  const start: [number, number] = overrideStart ?? [path[0], path[1]];
  if (!overrideEnd && path.length < 4) return false;
  const end: [number, number] = overrideEnd ?? [path[path.length - 2], path[path.length - 1]];
  path.length = 0;
  path.push(start[0], start[1]);
  updateInkPath(path, end, true, start);
  return path.length >= 4;
}

/**
 * Returns a clean rounded 2-point straight segment from a path (removing any
 * intermediate points inserted by Chaikin smoothing).
 */
export function roundInkPath(path: number[]): number[] {
  return path.map((value) => roundCoord(Number(value)));
}

/**
 * Extract the PDF text directly covered by each straight ink stroke, cleaned
 * with `cleanInkLineText` (matching Obsidian My Zotero v1.7.2+).
 */
export function extractInkLineText(chars: PdfChar[] | undefined, paths: number[][] | undefined): string {
  if (!chars?.length || !paths?.length) return "";
  const rows: PdfChar[][] = [];
  let row: PdfChar[] = [];
  for (const char of chars) {
    row.push(char);
    if (char.lineBreakAfter) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);

  const selections: Array<{ y: number; x: number; text: string }> = [];
  for (const path of paths) {
    if (!path || path.length < 4) continue;
    const xs = path.filter((_, index) => index % 2 === 0);
    const ys = path.filter((_, index) => index % 2 === 1);
    const left = Math.min(...xs) - 1;
    const right = Math.max(...xs) + 1;
    const y = ys.reduce((sum, value) => sum + value, 0) / ys.length;

    let best: { selected: PdfChar[]; score: number } | null = null;
    for (const current of rows) {
      const selected = current.filter((char) => {
        if (char.ignorable || !char.rect) return false;
        const centerX = (char.rect[0] + char.rect[2]) / 2;
        return centerX >= left && centerX <= right;
      });
      if (!selected.length) continue;
      const bottom = Math.min(...selected.map((char) => char.rect![1]));
      const top = Math.max(...selected.map((char) => char.rect![3]));
      const distance = y < bottom ? bottom - y : y > top ? y - top : 0;
      const height = top - bottom;
      if (distance > Math.max(8, height * 0.85)) continue;
      // Prefer the line sitting just above an underline stroke
      const score = distance + (y > top ? height * 0.5 : 0);
      if (!best || score < best.score) best = { selected, score };
    }
    if (!best) continue;
    const text = best.selected
      .map((char) => char.c + (char.spaceAfter ? " " : ""))
      .join("")
      .trim();
    if (text) selections.push({ y, x: left, text });
  }
  selections.sort((a, b) => b.y - a.y || a.x - b.x);
  return cleanInkLineText(selections.map((item) => item.text).join("\n"));
}

/**
 * Compute clipped PDF crop rectangle around a straight ink stroke (bottom-up PDF coords).
 */
export function getInkLineCropRect(
  path: number[],
  pageView: [number, number, number, number],
  padding: InkCropPadding = DEFAULT_INK_LINE_CROP,
): [number, number, number, number] | null {
  if (!path || path.length < 4) return null;
  const xs = path.filter((_, index) => index % 2 === 0);
  const ys = path.filter((_, index) => index % 2 === 1);
  const rect: [number, number, number, number] = [
    Math.min(...xs) - (padding.x ?? DEFAULT_INK_LINE_CROP.x),
    Math.min(...ys) - (padding.below ?? DEFAULT_INK_LINE_CROP.below),
    Math.max(...xs) + (padding.x ?? DEFAULT_INK_LINE_CROP.x),
    Math.max(...ys) + (padding.above ?? DEFAULT_INK_LINE_CROP.above),
  ];
  const clipped: [number, number, number, number] = [
    Math.max(pageView[0], rect[0]),
    Math.max(pageView[1], rect[1]),
    Math.min(pageView[2], rect[2]),
    Math.min(pageView[3], rect[3]),
  ];
  return clipped[2] > clipped[0] && clipped[3] > clipped[1] ? clipped : null;
}

export function getInkLineCropRects(
  paths: number[][],
  pageView: [number, number, number, number],
  paddings?: InkCropPadding | InkCropPadding[],
): [number, number, number, number][] {
  return (paths || [])
    .map((path, index) =>
      getInkLineCropRect(path, pageView, Array.isArray(paddings) ? paddings[index] : paddings),
    )
    .filter((rect): rect is [number, number, number, number] => rect !== null)
    .sort((a, b) => b[3] - a[3] || a[0] - b[0]);
}

export function getInkPagePositions(position: InkAnnotationPosition): InkPagePosition[] {
  const base: InkPagePosition = {
    pageIndex: position.pageIndex,
    pageLabel: position.pageLabel,
    width: position.width,
    shape: position.shape,
    paths: position.paths || [],
    cropPaddings: position.cropPaddings,
  };
  return [base, ...(position.pagePositions || [])];
}

/**
 * Returns the page-specific ink position slice for `pageIndex`, supporting
 * multi-page merged straight lines (`position.pagePositions`), aligned with
 * Obsidian My Zotero's `ink-pages.mjs`.
 */
export function getInkPositionForPage(
  position: InkAnnotationPosition | undefined | null,
  pageIndex: number,
): InkPagePosition | null {
  if (!position || typeof position !== "object") return null;
  if (position.pageIndex === pageIndex && Array.isArray(position.paths)) {
    return position;
  }
  if (Array.isArray(position.pagePositions)) {
    const match = position.pagePositions.find(
      (entry) => entry && entry.pageIndex === pageIndex && Array.isArray(entry.paths),
    );
    if (match) {
      return {
        ...match,
        width: match.width ?? position.width,
        shape: match.shape ?? position.shape,
        ...(position.npMarker ? { npMarker: position.npMarker } : {}),
        ...(position.npOpacity !== undefined ? { npOpacity: position.npOpacity } : {}),
        ...(position._myZoteroOpacity !== undefined
          ? { _myZoteroOpacity: position._myZoteroOpacity }
          : {}),
      };
    }
  }
  return null;
}

/**
 * Checks whether an ink annotation affects a given PDF page index (either as
 * its primary `pageIndex` or via cross-page `pagePositions`).
 */
export function inkPositionAffectsPage(
  position: InkAnnotationPosition | undefined | null,
  pageIndex: number,
): boolean {
  return getInkPositionForPage(position, pageIndex) !== null;
}

/**
 * Merge multiple ink annotation positions (including cross-page straight lines)
 * while preserving transparent marker metadata when present.
 */
export function mergeInkPositions(
  positions: Array<{ position: InkAnnotationPosition; pageLabel?: string }>,
): InkAnnotationPosition {
  if (positions.length < 2) {
    throw new Error("至少需要两条墨迹标注才能合并");
  }
  const allPages = positions.flatMap((entry) => getInkPagePositions(entry.position));
  const pageIndexes = [...new Set(allPages.map((p) => p.pageIndex))].sort((a, b) => a - b);

  const labelsByPage = new Map<number, string>();
  for (const entry of positions) {
    if (entry.pageLabel) labelsByPage.set(entry.position.pageIndex, entry.pageLabel);
    for (const sub of entry.position.pagePositions || []) {
      if (sub.pageLabel) labelsByPage.set(sub.pageIndex, sub.pageLabel);
    }
  }

  const allSameShape = positions.every((p) => p.position.shape === positions[0].position.shape);
  const shape = allSameShape ? positions[0].position.shape : undefined;

  // Preserve marker opacity if all merged positions are transparent markers
  const markerOpacities = positions.map((entry) => markerOpacity(entry.position));
  const allMarkers = markerOpacities.every((value): value is number => value !== undefined);
  const preservedOpacity = allMarkers ? markerOpacities[0] : undefined;

  const combinedPages: InkPagePosition[] = pageIndexes.map((pageIndex) => {
    const parts = allPages.filter((p) => p.pageIndex === pageIndex);
    const widthWeights = new Map<number, number>();
    for (const part of parts) {
      const w = part.width || 2;
      widthWeights.set(w, (widthWeights.get(w) || 0) + part.paths.flat().length);
    }
    const width = [...widthWeights.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2;
    const merged: InkPagePosition = {
      pageIndex,
      width,
      paths: parts.flatMap((p) => p.paths),
    };
    if (shape) merged.shape = shape;
    if (pageIndex !== pageIndexes[0] && labelsByPage.has(pageIndex)) {
      merged.pageLabel = labelsByPage.get(pageIndex);
    }
    return merged;
  });

  const mergedPosition: InkAnnotationPosition = {
    ...combinedPages[0],
  };
  if (preservedOpacity !== undefined) {
    mergedPosition.npMarker = true;
    mergedPosition.npOpacity = preservedOpacity;
    mergedPosition._myZoteroOpacity = preservedOpacity;
  }
  if (combinedPages.length > 1) {
    mergedPosition.pagePositions = combinedPages.slice(1);
  }
  return mergedPosition;
}
