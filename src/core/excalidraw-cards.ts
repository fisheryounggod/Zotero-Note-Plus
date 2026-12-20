/**
 * Pure generator converting Zotero / EasyRead SummaryRecords (and Zotero literature items)
 * into clean, color-coded, non-overlapping Excalidraw note cards with clickable backlinks
 * and optional embedded screenshot images.
 */

import { normalizeHexColor } from "./constants";
import { buildZoteroBacklink, formatRecordDate } from "./export";
import type { SummaryRecord } from "./summary-filter";

export type ExcalidrawCardContentMode = "excerpt" | "excerpt+comment";

export function normalizeExcalidrawCardContentMode(raw?: unknown): ExcalidrawCardContentMode {
  return String(raw ?? "").trim() === "excerpt+comment" ? "excerpt+comment" : "excerpt";
}

export interface ExcalidrawNoteCardInput {
  idHint?: string;
  title: string;
  text?: string;
  comment?: string;
  tags?: string[];
  color?: string;
  link?: string;
  meta?: string;
  /** Optional embedded image (e.g. area screenshot) */
  imageDataUrl?: string;
  imageMimeType?: string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface ExcalidrawAppendResult {
  newElements: any[];
  newFiles: Record<string, any>;
}

interface CardPalette {
  stroke: string;
  background: string;
  text: string;
}

const COLOR_PALETTE_MAP: Record<string, CardPalette> = {
  "#ffd400": { stroke: "#1e1e1e", background: "#ffdf6b", text: "#1e1e1e" },
  "#ff6666": { stroke: "#1e1e1e", background: "#fecaca", text: "#1e1e1e" },
  "#5fb236": { stroke: "#1e1e1e", background: "#bbf7d0", text: "#1e1e1e" },
  "#2ea8e5": { stroke: "#1e1e1e", background: "#bae6fd", text: "#1e1e1e" },
  "#a28ae5": { stroke: "#1e1e1e", background: "#ddd6fe", text: "#1e1e1e" },
  "#e56eee": { stroke: "#1e1e1e", background: "#f5d0fe", text: "#1e1e1e" },
  "#f19837": { stroke: "#1e1e1e", background: "#fed7aa", text: "#1e1e1e" },
  "#aaaaaa": { stroke: "#1e1e1e", background: "#e5e7eb", text: "#1e1e1e" },
};

export function resolveCardPalette(color?: string | null): CardPalette {
  const hex = normalizeHexColor(color);
  return COLOR_PALETTE_MAP[hex] || COLOR_PALETTE_MAP["#ffd400"];
}

let seqCounter = 0;

function nextId(prefix = "np"): string {
  seqCounter = (seqCounter + 1) % 100000;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${seqCounter.toString(36)}_${rand}`;
}

function nextSeed(): number {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

/**
 * Estimates visual line count for CJK + Latin wrapped text inside a card of given pixel width.
 */
export function wrapTextForCard(raw: string, maxUnitsPerLine: number): { text: string; lines: number } {
  const paragraphs = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const outLines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      outLines.push("");
      continue;
    }
    let current = "";
    let units = 0;
    for (const ch of para) {
      const w = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1.85 : 1;
      if (units + w > maxUnitsPerLine && current.length > 0) {
        outLines.push(current.trimEnd());
        current = ch === " " ? "" : ch;
        units = ch === " " ? 0 : w;
      } else {
        current += ch;
        units += w;
      }
    }
    if (current) outLines.push(current);
  }

  return {
    text: outLines.join("\n"),
    lines: Math.max(1, outLines.length),
  };
}

/**
 * Converts a `SummaryRecord` (Zotero PDF/EPUB/EasyRead/Log) into an `ExcalidrawNoteCardInput`.
 */
export function summaryRecordToExcalidrawCard(
  record: SummaryRecord,
  image?: { dataUrl: string; mimeType?: string; width?: number; height?: number } | null,
): ExcalidrawNoteCardInput {
  const pagePart = record.pageLabel ? ` · p.${record.pageLabel}` : "";
  const title = `${record.parentTitle || "未命名文献"}${pagePart}`;
  const metaParts = [
    record.format === "EASYREAD" ? "EasyRead" : "",
    record.authorDisplay,
    formatRecordDate(record.dateModified || record.dateAdded),
  ].filter(Boolean);

  return {
    idHint: record.uid,
    title,
    text: record.text.trim(),
    comment: record.comment.trim(),
    tags: record.tags,
    color: record.color,
    link: buildZoteroBacklink(record),
    meta: metaParts.join(" · "),
    imageDataUrl: image?.dataUrl,
    imageMimeType: image?.mimeType || "image/png",
    imageWidth: image?.width,
    imageHeight: image?.height,
  };
}

/**
 * Computes bounding box of existing non-deleted elements so new cards are placed cleanly
 * without overlapping existing content on the canvas.
 */
export function computeExistingBounds(elements: readonly any[]): {
  hasElements: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let hasElements = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of elements) {
    if (!el || el.isDeleted) continue;
    const x = Number(el.x);
    const y = Number(el.y);
    const w = Math.abs(Number(el.width) || 0);
    const h = Math.abs(Number(el.height) || 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    hasElements = true;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }

  return {
    hasElements,
    minX: hasElements ? minX : 0,
    minY: hasElements ? minY : 0,
    maxX: hasElements ? maxX : 0,
    maxY: hasElements ? maxY : 0,
  };
}

function stripOuterQuotes(raw: string): string {
  const s = String(raw ?? "").trim();
  if (s.length < 2) return s;
  const pairs: ReadonlyArray<[string, string]> = [
    ["“", "”"],
    ['"', '"'],
    ["‘", "’"],
    ["'", "'"],
  ];
  for (const [open, close] of pairs) {
    if (s.startsWith(open) && s.endsWith(close)) {
      const inner = s.slice(open.length, s.length - close.length).trim();
      if (inner) return inner;
    }
  }
  return s;
}

/**
 * Builds clean sticky-note body:
 * - `"excerpt"` (default): for highlight/excerpt records (`card.text` present), keeps ONLY the
 *   excerpt body with outer quotes stripped (removes Zotero `comment` / 注释, source footer, and `#tags`).
 * - `"excerpt+comment"`: keeps excerpt (outer quotes stripped) + annotation `comment` separated by
 *   a blank line (still omitting source footer and `#tags`).
 * - For pure notes without excerpt text (e.g. Zotero standalone/child notes): falls back to
 *   `card.comment`, then `card.title`.
 * Backlinks remain attached via the sticky note's `link` property.
 */
function buildCardBodyText(
  card: ExcalidrawNoteCardInput,
  contentMode: ExcalidrawCardContentMode = "excerpt",
): string {
  const excerpt = stripOuterQuotes(card.text || "");
  const comment = String(card.comment ?? "").trim();

  if (contentMode === "excerpt+comment") {
    const parts: string[] = [];
    if (excerpt) parts.push(excerpt);
    if (comment) parts.push(comment);
    if (parts.length) return parts.join("\n\n");
    return String(card.title ?? "").trim() || "Zotero 笔记";
  }

  if (excerpt) {
    return excerpt;
  }
  if (comment) {
    return comment;
  }
  return String(card.title ?? "").trim() || "Zotero 笔记";
}

/**
 * Generates Obsidian-native Excalidraw `stickynote` + bound `text` (and optional image) elements
 * for one or more notes, laid out in a clean non-overlapping multi-column grid below existing
 * canvas elements.
 */
export function buildExcalidrawElementsForCards(
  cards: readonly ExcalidrawNoteCardInput[],
  existingElements: readonly any[] = [],
  options: {
    cardWidth?: number;
    columns?: number;
    gapX?: number;
    gapY?: number;
    fontSize?: number;
    fontFamily?: number;
    contentMode?: ExcalidrawCardContentMode;
  } = {},
): ExcalidrawAppendResult {
  if (!cards.length) {
    return { newElements: [], newFiles: {} };
  }

  const contentMode = normalizeExcalidrawCardContentMode(options.contentMode);
  const cardWidth = options.cardWidth ?? (contentMode === "excerpt+comment" ? 300 : 260);
  const columns = Math.max(1, Math.min(options.columns ?? 3, cards.length));
  const gapX = options.gapX ?? 24;
  const gapY = options.gapY ?? 24;
  const fontSize = options.fontSize ?? 16;
  const fontFamily = options.fontFamily ?? 2; // Clean sans for CJK + academic text
  const lineHeight = 1.3;
  const padX = 18;
  const padY = 16;
  const approxUnitsPerLine = Math.max(16, Math.floor((cardWidth - padX * 2) / (fontSize * 0.58)));

  const bounds = computeExistingBounds(existingElements);
  const originX = bounds.hasElements ? bounds.minX : 80;
  const originY = bounds.hasElements ? bounds.maxY + 64 : 80;

  const colHeights = new Array<number>(columns).fill(originY);
  const newElements: any[] = [];
  const newFiles: Record<string, any> = {};
  const now = Date.now();

  for (const card of cards) {
    // Pick the shortest column for balanced masonry-style layout
    let colIdx = 0;
    for (let c = 1; c < columns; c += 1) {
      if (colHeights[c] < colHeights[colIdx]) colIdx = c;
    }

    const x = originX + colIdx * (cardWidth + gapX);
    let y = colHeights[colIdx];
    const palette = resolveCardPalette(card.color);
    const groupId = nextId("grp");
    const link = card.link?.trim() || null;

    // Optional embedded screenshot image placed right above the sticky note
    if (card.imageDataUrl) {
      const fileId = nextId("file");
      const imgId = nextId("img");
      const rawW = card.imageWidth && card.imageWidth > 0 ? card.imageWidth : cardWidth;
      const rawH = card.imageHeight && card.imageHeight > 0 ? card.imageHeight : 200;
      const scale = Math.min(1, cardWidth / rawW);
      const imgW = Math.round(rawW * scale);
      const imgH = Math.max(80, Math.min(340, Math.round(rawH * scale)));

      newFiles[fileId] = {
        mimeType: card.imageMimeType || "image/png",
        id: fileId,
        dataURL: card.imageDataUrl,
        created: now,
        lastRetrieved: now,
      };

      newElements.push({
        id: imgId,
        type: "image",
        x,
        y,
        width: imgW,
        height: imgH,
        angle: 0,
        strokeColor: "transparent",
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: 1,
        strokeStyle: "solid",
        roughness: 0,
        opacity: 100,
        groupIds: [groupId],
        frameId: null,
        roundness: { type: 3 },
        seed: nextSeed(),
        version: 1,
        versionNonce: nextSeed(),
        isDeleted: false,
        boundElements: null,
        updated: now,
        created: now,
        link,
        locked: false,
        status: "saved",
        fileId,
        scale: [1, 1],
      });

      y += imgH + 10;
    }

    const rawBody = buildCardBodyText(card, contentMode);
    const wrapped = wrapTextForCard(rawBody, approxUnitsPerLine);
    const textHeight = Math.ceil(wrapped.lines * fontSize * lineHeight);
    const stickyHeight = Math.max(110, textHeight + padY * 2);
    const isCompact = wrapped.lines <= 3;

    const stickyId = nextId("sticky");
    const textId = nextId("txt");

    newElements.push({
      id: stickyId,
      type: "stickynote",
      x,
      y,
      width: cardWidth,
      height: stickyHeight,
      baseHeight: stickyHeight,
      angle: 0,
      strokeColor: palette.stroke,
      backgroundColor: palette.background,
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: card.imageDataUrl ? [groupId] : [],
      frameId: null,
      roundness: { type: 2 },
      seed: nextSeed(),
      version: 1,
      versionNonce: nextSeed(),
      isDeleted: false,
      boundElements: [{ id: textId, type: "text" }],
      updated: now,
      created: now,
      link,
      locked: false,
    });

    newElements.push({
      id: textId,
      type: "text",
      x: x + padX,
      y: y + padY,
      width: cardWidth - padX * 2,
      height: textHeight,
      angle: 0,
      strokeColor: palette.text,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 1,
      strokeStyle: "solid",
      roughness: 0,
      opacity: 100,
      groupIds: card.imageDataUrl ? [groupId] : [],
      frameId: null,
      roundness: null,
      seed: nextSeed(),
      version: 1,
      versionNonce: nextSeed(),
      isDeleted: false,
      boundElements: null,
      updated: now,
      created: now,
      link: null,
      locked: false,
      text: wrapped.text,
      originalText: rawBody,
      rawText: rawBody,
      fontSize,
      baseFontSize: fontSize + 2,
      fontFamily,
      textAlign: isCompact ? "center" : "left",
      verticalAlign: isCompact ? "middle" : "top",
      containerId: stickyId,
      lineHeight,
      autoResize: true,
      hasTextLink: false,
      labelPosition: null,
    });

    colHeights[colIdx] = y + stickyHeight + gapY;
  }

  return { newElements, newFiles };
}
