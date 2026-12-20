/**
 * Pure core parser & helpers for EasyRead (`~/EasyRead/library/<paperId>/`) notes,
 * whole-paper notes, and user AI discussions so they integrate seamlessly into
 * Notes-Plus's Notes Summary dashboard & export pipelines.
 */

import { normalizeHexColor } from "./constants";
import type { SummaryRecord } from "./summary-filter";

export const EASYREAD_DEFAULT_TAG = "EasyRead";

export const EASYREAD_COLOR_MAP: Record<string, string> = {
  yellow: "#ffd400",
  green: "#5fb236",
  blue: "#2ea8e5",
  pink: "#e56eee",
  red: "#ff6666",
  purple: "#a28ae5",
  orange: "#f19837",
  gray: "#aaaaaa",
};

export interface EasyReadPaperMeta {
  title_zh?: string;
  short_zh?: string;
  title_en?: string;
  authors?: string;
  year?: string | number;
  date?: string;
  venue?: string;
  doi?: string;
  source_sha256?: string;
  page_count?: number;
}

export interface EasyReadBlock {
  id?: string;
  type?: string;
  page?: number;
  level?: number;
  num?: string;
  zh?: string;
  en?: string;
}

export interface EasyReadPaperData {
  meta?: EasyReadPaperMeta;
  blocks?: EasyReadBlock[];
}

export interface EasyReadItemMeta {
  added?: string;
  tags?: string[];
  status?: string;
  starred?: boolean;
  updated?: string;
}

export interface EasyReadNoteEntry {
  id?: string;
  anchor?: string;
  quote?: string;
  body?: string;
  kind?: "highlight" | "note" | "question" | string;
  color?: string;
  created?: string;
  updated?: string;
  deleted?: boolean;
}

export interface EasyReadPaperNote {
  body?: string;
  at?: string;
}

export interface EasyReadReaderData {
  notes?: Record<string, EasyReadNoteEntry> | EasyReadNoteEntry[];
  paper_note?: EasyReadPaperNote | null;
}

export interface EasyReadDiscussionEntry {
  id?: string;
  anchor?: string;
  quote?: string;
  kind?: "explain" | "qa" | "insight" | "reply" | "check" | string;
  title?: string;
  q?: string;
  body?: string;
  reply_to?: string;
  by?: string;
  at?: string;
}

export interface EasyReadDiscussionData {
  entries?: EasyReadDiscussionEntry[];
}

export interface MatchedZoteroParent {
  itemID: number;
  title?: string;
  authors?: string[];
  authorDisplay?: string;
  year?: string;
  attachmentID?: number;
  attachmentKey?: string;
  collectionKeys?: string[];
}

export interface ParseEasyReadPaperInput {
  paperId: string;
  libraryID?: number;
  paperJson?: string | EasyReadPaperData | null;
  readerJson?: string | EasyReadReaderData | null;
  discussionJson?: string | EasyReadDiscussionData | null;
  itemJson?: string | EasyReadItemMeta | null;
  includeDiscussions?: boolean;
  includeTranslatorChecks?: boolean;
  matchedParent?: MatchedZoteroParent | null;
}

/**
 * Cleans EasyRead sentence alignment markers (`‖`) and extra spacing.
 */
export function cleanEasyReadText(raw?: string | null): string {
  if (!raw) return "";
  return String(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/\s*‖\s*/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildEasyReadDeepLink(paperId: string, blockId?: string): string {
  const cleanId = String(paperId || "").trim();
  if (!cleanId) return "";
  const cleanBlock = String(blockId || "").trim();
  const blockParam = cleanBlock ? `&block=${encodeURIComponent(cleanBlock)}` : "";
  return `easyread://open?id=${encodeURIComponent(cleanId)}${blockParam}`;
}

export function buildEasyReadWebReaderUrl(
  baseUrl: string,
  paperId: string,
  blockId?: string,
): string {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  const cleanId = String(paperId || "").trim();
  if (!cleanBase || !cleanId) return "";
  const cleanBlock = String(blockId || "").trim();
  const hash = cleanBlock ? `#${encodeURIComponent(cleanBlock)}` : "";
  return `${cleanBase}/read/${encodeURIComponent(cleanId)}${hash}`;
}

export function mapEasyReadColor(
  color?: string | null,
  fallbackKind?: string,
): string {
  const key = String(color ?? "").trim().toLowerCase();
  if (key && EASYREAD_COLOR_MAP[key]) {
    return EASYREAD_COLOR_MAP[key];
  }
  if (key && /^#[0-9a-f]{6}$/.test(key)) {
    return normalizeHexColor(key);
  }
  if (fallbackKind === "question") return "#2ea8e5";
  if (fallbackKind === "note") return "#5fb236";
  if (fallbackKind === "paper-note") return "#a28ae5";
  if (fallbackKind === "discussion") return "#2ea8e5";
  return "#ffd400";
}

export function normalizeMatchDoi(raw?: string | null): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/\s+/g, "");
}

export function normalizeMatchTitle(raw?: string | null): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeParseJson<T>(input?: string | T | null): T | null {
  if (!input) return null;
  if (typeof input === "object") return input as T;
  if (typeof input !== "string") return null;
  try {
    return JSON.parse(input) as T;
  } catch {
    return null;
  }
}

function parseIsoTimestamp(raw?: string | null): number {
  if (!raw) return 0;
  const ts = Date.parse(String(raw));
  return Number.isFinite(ts) ? ts : 0;
}

function parseAuthorsString(raw?: string | null): { authors: string[]; display: string } {
  const clean = String(raw ?? "").trim();
  if (!clean) return { authors: [], display: "" };
  const parts = clean
    .split(/\s*(?:;|、|\band\b|&)\s*|(?<!\b[A-Z]),\s+/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const unique = [...new Set(parts)];
  if (!unique.length) return { authors: [], display: clean };
  const display =
    unique.length <= 2 ? unique.join(", ") : `${unique[0]} 等`;
  return { authors: unique, display };
}

function extractYearFromMeta(meta?: EasyReadPaperMeta): string {
  const raw = String(meta?.year ?? meta?.date ?? "").trim();
  const match = raw.match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return match ? match[1] : "";
}

function dedupeTags(tags: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tags) {
    const clean = String(t ?? "").trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function inferPageFromAnchor(anchor?: string): number | null {
  if (!anchor) return null;
  const m = String(anchor).match(/^p(\d+)(?:[-_]|$)/i);
  if (!m) return null;
  const num = Number(m[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

interface BlockLookupInfo {
  page: number | null;
  order: number;
  sectionHeading: string;
}

function buildBlockIndex(blocks?: EasyReadBlock[]): Map<string, BlockLookupInfo> {
  const map = new Map<string, BlockLookupInfo>();
  if (!Array.isArray(blocks)) return map;
  let currentHeading = "";
  blocks.forEach((b, idx) => {
    const id = String(b?.id ?? "").trim();
    const type = String(b?.type ?? "").trim().toLowerCase();
    if (type === "heading" || (typeof b?.level === "number" && b.level > 0)) {
      const h = cleanEasyReadText(b?.zh || b?.en || "");
      if (h) currentHeading = h.slice(0, 80);
    }
    if (!id) return;
    const page =
      typeof b?.page === "number" && Number.isFinite(b.page) && b.page > 0
        ? b.page
        : inferPageFromAnchor(id);
    map.set(id, {
      page,
      order: idx + 1,
      sectionHeading: currentHeading,
    });
  });
  return map;
}

function pad5(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(5, "0");
}

function isTranslatorCheckEntry(entry: EasyReadDiscussionEntry): boolean {
  const kind = String(entry?.kind ?? "").trim().toLowerCase();
  const by = String(entry?.by ?? "").trim().toLowerCase();
  return kind === "check" || by === "translator";
}

function formatDiscussionComment(entry: EasyReadDiscussionEntry): string {
  const parts: string[] = [];
  const title = cleanEasyReadText(entry.title);
  const q = cleanEasyReadText(entry.q);
  const body = cleanEasyReadText(entry.body);

  if (title && title !== q && title !== body) {
    parts.push(`**${title}**`);
  }
  if (q) {
    parts.push(`**问：** ${q}`);
  }
  if (body) {
    parts.push(body);
  }
  return parts.join("\n\n").trim();
}

function normalizeNotesList(
  rawNotes?: Record<string, EasyReadNoteEntry> | EasyReadNoteEntry[] | null,
): Array<{ id: string; entry: EasyReadNoteEntry }> {
  if (!rawNotes) return [];
  if (Array.isArray(rawNotes)) {
    return rawNotes
      .filter((n): n is EasyReadNoteEntry => Boolean(n && typeof n === "object"))
      .map((entry, idx) => ({
        id: String(entry.id || `note-${idx + 1}`),
        entry,
      }));
  }
  return Object.entries(rawNotes)
    .filter(([, entry]) => Boolean(entry && typeof entry === "object"))
    .map(([key, entry]) => ({
      id: String(entry.id || key),
      entry,
    }));
}

/**
 * Extracts paper title/DOI hints from parsed `paper.json` for matching against Zotero items.
 */
export function extractEasyReadPaperMatchHints(
  paperJson?: string | EasyReadPaperData | null,
): { doi: string; titles: string[]; sha256: string } {
  const paper = safeParseJson<EasyReadPaperData>(paperJson);
  const meta = paper?.meta;
  const doi = normalizeMatchDoi(meta?.doi);
  const titles = [meta?.title_en, meta?.title_zh, meta?.short_zh]
    .map((t) => normalizeMatchTitle(t))
    .filter((t) => t.length >= 4);
  const sha256 = String(meta?.source_sha256 ?? "").trim().toLowerCase();
  return { doi, titles: [...new Set(titles)], sha256 };
}

/**
 * Parses a single EasyRead paper directory (`paper.json`, `reader.json`, `discussion.json`, `item.json`)
 * into standard `SummaryRecord[]` items ready for Notes-Plus Notes Summary and all export targets.
 */
export function parseEasyReadPaperToSummaryRecords(
  input: ParseEasyReadPaperInput,
): SummaryRecord[] {
  const paperId = String(input.paperId || "").trim();
  if (!paperId) return [];

  const libraryID = Number(input.libraryID ?? 1) || 1;
  const includeDiscussions = input.includeDiscussions !== false;
  const includeTranslatorChecks = input.includeTranslatorChecks === true;

  const paper = safeParseJson<EasyReadPaperData>(input.paperJson);
  const reader = safeParseJson<EasyReadReaderData>(input.readerJson);
  const discussion = safeParseJson<EasyReadDiscussionData>(input.discussionJson);
  const itemMeta = safeParseJson<EasyReadItemMeta>(input.itemJson);

  const meta = paper?.meta;
  const matched = input.matchedParent ?? null;

  const titleFromPaper =
    cleanEasyReadText(meta?.title_zh) ||
    cleanEasyReadText(meta?.title_en) ||
    cleanEasyReadText(meta?.short_zh) ||
    `EasyRead 文献 (${paperId})`;

  const parentTitle = (matched?.title && matched.title.trim()) || titleFromPaper;
  const parsedAuthors = parseAuthorsString(meta?.authors);
  const authors =
    matched?.authors && matched.authors.length ? matched.authors : parsedAuthors.authors;
  const authorDisplay =
    (matched?.authorDisplay && matched.authorDisplay.trim()) || parsedAuthors.display;
  const year = (matched?.year && matched.year.trim()) || extractYearFromMeta(meta);
  const collectionKeys = matched?.collectionKeys ? [...matched.collectionKeys] : [];
  const itemTags = Array.isArray(itemMeta?.tags) ? itemMeta.tags : [];
  const fallbackTs =
    parseIsoTimestamp(itemMeta?.updated) || parseIsoTimestamp(itemMeta?.added);

  const blockIndex = buildBlockIndex(paper?.blocks);
  const resolveAnchorMeta = (anchor?: string) => {
    const cleanAnchor = String(anchor ?? "").trim();
    const info = cleanAnchor ? blockIndex.get(cleanAnchor) : undefined;
    const page = info?.page ?? inferPageFromAnchor(cleanAnchor);
    const order = info?.order ?? 0;
    return {
      anchor: cleanAnchor,
      pageLabel: page ? String(page) : "",
      sortIndex: `${pad5(page ?? 99999)}|${pad5(order)}|00000`,
      sectionHeading: info?.sectionHeading ?? "",
    };
  };

  // Index discussion replies keyed by `reply_to` (excluding automated translator checks unless requested)
  const rawDiscussions = Array.isArray(discussion?.entries) ? discussion.entries : [];
  const eligibleDiscussions = rawDiscussions.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    if (!includeTranslatorChecks && isTranslatorCheckEntry(entry)) return false;
    const hasContent = Boolean(
      cleanEasyReadText(entry.body) ||
        cleanEasyReadText(entry.q) ||
        cleanEasyReadText(entry.quote),
    );
    return hasContent;
  });

  const repliesByNoteId = new Map<string, EasyReadDiscussionEntry[]>();
  const consumedDiscussionIds = new Set<string>();
  for (const entry of eligibleDiscussions) {
    const replyTo = String(entry.reply_to ?? "").trim();
    if (!replyTo) continue;
    const list = repliesByNoteId.get(replyTo) || [];
    list.push(entry);
    repliesByNoteId.set(replyTo, list);
  }

  const records: SummaryRecord[] = [];

  // 1. Reader highlights, margin notes, and questions
  const noteEntries = normalizeNotesList(reader?.notes);
  for (const { id: noteId, entry } of noteEntries) {
    if (entry.deleted) continue;
    const quote = cleanEasyReadText(entry.quote);
    const body = cleanEasyReadText(entry.body);

    const replies = repliesByNoteId.get(noteId) || [];
    for (const r of replies) {
      if (r.id) consumedDiscussionIds.add(String(r.id));
    }

    if (!quote && !body && !replies.length) continue;

    const kind = String(entry.kind ?? "highlight").trim().toLowerCase();
    const annotationType: SummaryRecord["annotationType"] =
      kind === "highlight" ? "highlight" : "note";
    const { anchor, pageLabel, sortIndex } = resolveAnchorMeta(entry.anchor);

    const commentParts: string[] = [];
    if (body) commentParts.push(body);
    if (replies.length) {
      for (const reply of replies) {
        const formattedReply = formatDiscussionComment(reply);
        if (formattedReply) {
          commentParts.push(`**AI 回复**\n\n${formattedReply}`);
        }
      }
    }

    const createdTs = parseIsoTimestamp(entry.created) || fallbackTs;
    const replyMaxTs = replies.reduce(
      (max, r) => Math.max(max, parseIsoTimestamp(r.at)),
      0,
    );
    const updatedTs = Math.max(
      parseIsoTimestamp(entry.updated),
      createdTs,
      replyMaxTs,
    );

    const extraKindTag =
      kind === "question" ? "待答问题" : kind === "note" ? "批注" : undefined;

    records.push({
      uid: `easyread:${paperId}:note:${noteId}`,
      itemID: 0,
      key: `er-${paperId}-${noteId}`,
      libraryID,
      parentItemID: matched?.itemID,
      attachmentID: matched?.attachmentID,
      attachmentKey: matched?.attachmentKey,
      parentTitle,
      authors,
      authorDisplay,
      year,
      collectionKeys,
      format: "EASYREAD",
      annotationType,
      color: mapEasyReadColor(entry.color, kind),
      text: quote,
      comment: commentParts.join("\n\n").trim(),
      tags: dedupeTags([EASYREAD_DEFAULT_TAG, extraKindTag, ...itemTags]),
      pageLabel,
      sortIndex,
      easyreadUrl: buildEasyReadDeepLink(paperId, anchor || undefined),
      easyreadPaperId: paperId,
      easyreadBlockId: anchor || undefined,
      dateAdded: createdTs,
      dateModified: updatedTs,
      readOnly: true,
    });
  }

  // 2. Whole-paper note (`reader.paper_note`)
  const paperNoteBody = cleanEasyReadText(reader?.paper_note?.body);
  if (paperNoteBody) {
    const paperNoteTs = parseIsoTimestamp(reader?.paper_note?.at) || fallbackTs;
    records.push({
      uid: `easyread:${paperId}:paper-note`,
      itemID: 0,
      key: `er-${paperId}-paper-note`,
      libraryID,
      parentItemID: matched?.itemID,
      attachmentID: matched?.attachmentID,
      attachmentKey: matched?.attachmentKey,
      parentTitle,
      authors,
      authorDisplay,
      year,
      collectionKeys,
      format: "EASYREAD",
      annotationType: "zotero-note",
      color: mapEasyReadColor(undefined, "paper-note"),
      text: "",
      comment: paperNoteBody,
      tags: dedupeTags([EASYREAD_DEFAULT_TAG, "整篇笔记", ...itemTags]),
      pageLabel: "",
      sortIndex: "00000|00000|00000",
      easyreadUrl: buildEasyReadDeepLink(paperId),
      easyreadPaperId: paperId,
      dateAdded: paperNoteTs,
      dateModified: paperNoteTs,
      readOnly: true,
    });
  }

  // 3. Standalone user AI discussions (`discussion.entries`, excluding translator checks)
  if (includeDiscussions) {
    eligibleDiscussions.forEach((entry, idx) => {
      const discId = String(entry.id || `disc-${idx + 1}`);
      if (consumedDiscussionIds.has(discId)) return;
      const quote = cleanEasyReadText(entry.quote);
      const comment = formatDiscussionComment(entry);
      if (!quote && !comment) return;

      const { anchor, pageLabel, sortIndex } = resolveAnchorMeta(entry.anchor);
      const ts = parseIsoTimestamp(entry.at) || fallbackTs;
      const kind = String(entry.kind ?? "").trim().toLowerCase();
      const extraTag =
        kind === "insight"
          ? "AI洞察"
          : kind === "explain"
            ? "AI解释"
            : kind === "check"
              ? "译文核对"
              : "AI讨论";

      records.push({
        uid: `easyread:${paperId}:disc:${discId}`,
        itemID: 0,
        key: `er-${paperId}-disc-${discId}`,
        libraryID,
        parentItemID: matched?.itemID,
        attachmentID: matched?.attachmentID,
        attachmentKey: matched?.attachmentKey,
        parentTitle,
        authors,
        authorDisplay,
        year,
        collectionKeys,
        format: "EASYREAD",
        annotationType: "note",
        color: mapEasyReadColor(undefined, "discussion"),
        text: quote,
        comment,
        tags: dedupeTags([EASYREAD_DEFAULT_TAG, extraTag, ...itemTags]),
        pageLabel,
        sortIndex,
        easyreadUrl: buildEasyReadDeepLink(paperId, anchor || undefined),
        easyreadPaperId: paperId,
        easyreadBlockId: anchor || undefined,
        dateAdded: ts,
        dateModified: ts,
        readOnly: true,
      });
    });
  }

  return records;
}
