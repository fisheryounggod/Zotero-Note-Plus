/**
 * Pure annotation merging helpers for Notes-Plus:
 * - Straight-line / ink merging (same-page & cross-page, modeled after Obsidian My Zotero)
 * - Highlight / underline merging (same-page & adjacent-page `nextPageRects`)
 * - Adjacent (previous / next) annotation merging for text, comments, and tags
 */

import { AnnotationKind } from "./constants";
import {
  getInkPagePositions,
  InkAnnotationPosition,
  mergeInkPositions,
} from "./ink-utils";

export interface MergeableAnnotationInput {
  itemID: number;
  key: string;
  attachmentID?: number;
  type: AnnotationKind;
  color: string;
  text: string;
  comment: string;
  tags: string[];
  pageLabel: string;
  sortIndex: string;
  position?: Record<string, any>;
}

export interface MergedAnnotationResult {
  primaryItemID: number;
  absorbedItemIDs: number[];
  text: string;
  comment: string;
  tags: string[];
  pageLabel: string;
  sortIndex: string;
  position?: Record<string, any>;
}

function compareSortOrder(a: MergeableAnnotationInput, b: MergeableAnnotationInput): number {
  const sa = String(a.sortIndex || "");
  const sb = String(b.sortIndex || "");
  if (sa && sb && sa !== sb) return sa.localeCompare(sb);
  const pa = Number(a.position?.pageIndex ?? 0);
  const pb = Number(b.position?.pageIndex ?? 0);
  if (pa !== pb) return pa - pb;
  return a.itemID - b.itemID;
}

function dedupeJoin(values: string[], separator: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = String(raw ?? "").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.join(separator);
}

/**
 * Merges two or more annotations belonging to the same attachment into a single
 * primary annotation payload + list of secondary itemIDs to trash.
 */
export function buildMergedAnnotationPayload(
  inputs: MergeableAnnotationInput[],
  options: { overrideText?: string } = {},
): MergedAnnotationResult {
  if (inputs.length < 2) {
    throw new Error("请至少选择两条标注进行合并");
  }

  const attachmentIDs = new Set(inputs.map((i) => i.attachmentID).filter((id) => id !== undefined));
  if (attachmentIDs.size > 1) {
    throw new Error("只能合并同一篇文献附件下的标注");
  }

  const ordered = [...inputs].sort(compareSortOrder);
  const primary = ordered[0];
  const absorbedItemIDs = ordered.slice(1).map((i) => i.itemID);

  const mergedText =
    options.overrideText?.trim() ||
    dedupeJoin(
      ordered.map((i) => i.text),
      "\n",
    );
  const mergedComment = dedupeJoin(
    ordered.map((i) => i.comment),
    "\n\n",
  );
  const mergedTags = [
    ...new Set(ordered.flatMap((i) => i.tags).map((t) => t.trim()).filter(Boolean)),
  ];

  // Combine page labels (e.g., "3" or "3, 4")
  const pageLabels: string[] = [];
  for (const item of ordered) {
    if (item.pageLabel?.trim()) {
      for (const part of item.pageLabel.split(/[,，]/)) {
        const clean = part.trim();
        if (clean && !pageLabels.includes(clean)) pageLabels.push(clean);
      }
    }
    const extraPages = item.position?.pagePositions;
    if (Array.isArray(extraPages)) {
      for (const p of extraPages) {
        const lbl = String(p?.pageLabel || "").trim();
        if (lbl && !pageLabels.includes(lbl)) pageLabels.push(lbl);
      }
    }
  }
  const mergedPageLabel = pageLabels.join(", ") || primary.pageLabel || "";

  let mergedPosition: Record<string, any> | undefined = primary.position
    ? { ...primary.position }
    : undefined;

  // 1. All ink annotations: use My Zotero's multi-stroke / cross-page straight-line position merge
  if (ordered.every((i) => i.type === "ink" && Array.isArray(i.position?.paths))) {
    const pageIndices = new Set(
      ordered.flatMap((i) =>
        getInkPagePositions(i.position as InkAnnotationPosition).map((p) => p.pageIndex),
      ),
    );
    const inkItems = ordered.map((i) => ({
      position: {
        ...(i.position as InkAnnotationPosition),
        // Allow cross-page ink merge cleanly by marking multi-page segments as lines when compatible
        ...(pageIndices.size > 1 && !i.position?.shape ? { shape: "line" as const } : {}),
      },
      pageLabel: i.pageLabel,
    }));
    mergedPosition = mergeInkPositions(inkItems);
  }
  // 2. Highlight / Underline annotations: merge rects on same page or adjacent page (nextPageRects)
  else if (
    ordered.every(
      (i) => (i.type === "highlight" || i.type === "underline") && Array.isArray(i.position?.rects),
    )
  ) {
    const rectsByPage = new Map<number, number[][]>();
    for (const item of ordered) {
      const pIdx = Number(item.position?.pageIndex ?? 0);
      const list = rectsByPage.get(pIdx) || [];
      for (const r of item.position?.rects || []) {
        if (Array.isArray(r) && r.length >= 4) list.push([...r]);
      }
      rectsByPage.set(pIdx, list);
      if (Array.isArray(item.position?.nextPageRects) && item.position!.nextPageRects.length) {
        const nextList = rectsByPage.get(pIdx + 1) || [];
        for (const r of item.position!.nextPageRects) {
          if (Array.isArray(r) && r.length >= 4) nextList.push([...r]);
        }
        rectsByPage.set(pIdx + 1, nextList);
      }
    }
    const sortedPages = [...rectsByPage.keys()].sort((a, b) => a - b);
    const firstPage = sortedPages[0];
    const nextPosition: Record<string, any> = {
      ...(primary.position || {}),
      pageIndex: firstPage,
      rects: rectsByPage.get(firstPage) || [],
    };
    delete nextPosition.nextPageRects;
    if (sortedPages.length >= 2 && sortedPages[1] === firstPage + 1) {
      nextPosition.nextPageRects = rectsByPage.get(firstPage + 1) || [];
    }
    mergedPosition = nextPosition;
  }

  return {
    primaryItemID: primary.itemID,
    absorbedItemIDs,
    text: mergedText,
    comment: mergedComment,
    tags: mergedTags,
    pageLabel: mergedPageLabel,
    sortIndex: primary.sortIndex || ordered.find((i) => i.sortIndex)?.sortIndex || "",
    position: mergedPosition,
  };
}

/**
 * Generates a lightweight inline SVG preview from ink paths when no cached PNG screenshot exists.
 */
export function renderInkPathsToSvg(
  paths: number[][],
  color = "#4f46e5",
): string | null {
  const valid = (paths || []).filter((p) => Array.isArray(p) && p.length >= 4);
  if (!valid.length) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of valid) {
    for (let i = 0; i < path.length - 1; i += 2) {
      const x = Number(path[i]);
      const y = Number(path[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const pad = 8;
  const rawW = Math.max(24, maxX - minX);
  const rawH = Math.max(12, maxY - minY);
  const vbW = rawW + pad * 2;
  const vbH = rawH + pad * 2;
  const safeColor = /^#[0-9a-f]{3,8}$/i.test(color) ? color : "#4f46e5";

  // Flip Y because PDF coordinates grow upward while SVG grows downward
  const dParts: string[] = [];
  for (const path of valid) {
    const pts: string[] = [];
    for (let i = 0; i < path.length - 1; i += 2) {
      const x = (path[i] - minX + pad).toFixed(1);
      const y = (maxY - path[i + 1] + pad).toFixed(1);
      pts.push(`${pts.length === 0 ? "M" : "L"}${x} ${y}`);
    }
    if (pts.length >= 2) dParts.push(pts.join(" "));
  }
  if (!dParts.length) return null;

  return (
    `<svg class="np-ink-fallback-svg" xmlns="http://www.w3.org/2000/svg" ` +
    `viewBox="0 0 ${vbW.toFixed(1)} ${vbH.toFixed(1)}" preserveAspectRatio="xMidYMid meet">` +
    `<path d="${dParts.join(" ")}" fill="none" stroke="${safeColor}" stroke-width="${Math.max(1.8, vbH * 0.04).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `</svg>`
  );
}
