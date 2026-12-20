/**
 * Pure filtering, sorting, facet counting, and pagination engine for the
 * Notes Summary dashboard (migrated from My-reader `CrossNotesView`).
 */

import { AnnotationKind, normalizeHexColor } from "./constants";

export type SourceFormat = "PDF" | "EPUB" | "SNAPSHOT" | "NOTE" | "EASYREAD";

export interface SummaryRecord {
  /** Stable unique ID across library: `${libraryID}:${key}` or `easyread:${paperId}:...` */
  uid: string;
  itemID: number;
  key: string;
  libraryID: number;
  /** Parent attachment ID (for annotations) or parent regular item ID (for notes) */
  attachmentID?: number;
  attachmentKey?: string;
  parentItemID?: number;
  parentTitle: string;
  authors: string[];
  authorDisplay: string;
  year: string;
  collectionKeys: string[];
  format: SourceFormat;
  annotationType: AnnotationKind | "zotero-note" | "log";
  color: string;
  text: string;
  comment: string;
  /** True when the stored Zotero annotation comment was PDFDocEncoding mojibake and auto-decoded for display. */
  commentGarbled?: boolean;
  tags: string[];
  pageLabel: string;
  sortIndex: string;
  imagePath?: string;
  inkPaths?: number[][];
  /** Optional Obsidian log file path for timeline log entries */
  obsidianLogPath?: string;
  /** Optional EasyRead deep link (e.g. easyread://open?id=...&block=...) */
  easyreadUrl?: string;
  /** Optional EasyRead paper SHA-256 prefix (12 hex chars) */
  easyreadPaperId?: string;
  /** Optional EasyRead block anchor ID (e.g. p3-12) */
  easyreadBlockId?: string;
  dateAdded: number;
  dateModified: number;
  readOnly: boolean;
}

export type DateFilterMode = "" | "today" | "week" | "month" | "custom";
export type SortMode = "modified-desc" | "added-desc" | "book-page-asc";

export interface SummaryFilterState {
  query: string;
  format: "" | SourceFormat;
  annotationType: "" | AnnotationKind | "zotero-note" | "log";
  onlyWithComment: boolean;
  color: string; // "all" or normalized hex
  tag: string;
  parentItemKey: string; // "" or String(parentItemID || attachmentID || itemID)
  collectionKey: string;
  author: string; // "" or "__unknown__" or author name
  dateMode: DateFilterMode;
  dateFrom: string; // YYYY-MM-DD
  dateTo: string;   // YYYY-MM-DD
  sortMode: SortMode;
  groupByDate: boolean;
}

export function createDefaultFilterState(): SummaryFilterState {
  return {
    query: "",
    format: "",
    annotationType: "",
    onlyWithComment: false,
    color: "all",
    tag: "",
    parentItemKey: "",
    collectionKey: "",
    author: "",
    dateMode: "",
    dateFrom: "",
    dateTo: "",
    sortMode: "modified-desc",
    groupByDate: true,
  };
}

export function getRecordDisplayTimestamp(record: SummaryRecord, sortMode: SortMode): number {
  if (sortMode === "added-desc") {
    return record.dateAdded || record.dateModified || 0;
  }
  return record.dateModified || record.dateAdded || 0;
}

export function formatTimeHHmm(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "--:--";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "--:--";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatDateGroupKey(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "unknown";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "unknown";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function formatDateGroupLabel(dateKey: string, now: Date = new Date()): string {
  if (dateKey === "__pinned__") return "📌 置顶";
  if (!dateKey || dateKey === "unknown") return "未知日期";
  const parts = dateKey.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateKey;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const todayKey = formatDateGroupKey(now.getTime());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = formatDateGroupKey(yesterday.getTime());
  const weekday = WEEKDAYS_ZH[d.getDay()] || "";
  if (dateKey === todayKey) return `${dateKey} · 今天 · ${weekday}`;
  if (dateKey === yesterdayKey) return `${dateKey} · 昨天 · ${weekday}`;
  return `${dateKey} · ${weekday}`;
}

export interface DateGroupedRecords {
  key: string;
  label: string;
  records: SummaryRecord[];
}

/**
 * Groups already-sorted records into pinned + reverse-chronological calendar-day buckets.
 */
export function groupRecordsByDate(
  records: SummaryRecord[],
  pinnedKeys: Set<string>,
  sortMode: SortMode,
  now: Date = new Date(),
): DateGroupedRecords[] {
  const pinned: SummaryRecord[] = [];
  const byDate = new Map<string, SummaryRecord[]>();

  for (const r of records) {
    if (pinnedKeys.has(r.uid)) {
      pinned.push(r);
      continue;
    }
    const key = formatDateGroupKey(getRecordDisplayTimestamp(r, sortMode));
    const list = byDate.get(key) || [];
    list.push(r);
    byDate.set(key, list);
  }

  const groups: DateGroupedRecords[] = [];
  if (pinned.length) {
    groups.push({
      key: "__pinned__",
      label: formatDateGroupLabel("__pinned__", now),
      records: pinned,
    });
  }

  const sortedDateKeys = [...byDate.keys()].sort((a, b) => {
    if (a === "unknown") return 1;
    if (b === "unknown") return -1;
    return b.localeCompare(a); // descending date order (newest day first)
  });

  for (const key of sortedDateKeys) {
    const items = byDate.get(key) || [];
    if (!items.length) continue;
    groups.push({
      key,
      label: formatDateGroupLabel(key, now),
      records: items,
    });
  }

  return groups;
}

export function recordBookKey(record: SummaryRecord): string {
  if (record.parentItemID) return String(record.parentItemID);
  if (record.attachmentID) return String(record.attachmentID);
  if (record.easyreadPaperId) return `easyread:${record.easyreadPaperId}`;
  return String(record.itemID || record.key);
}

function parseDateStartMs(ymd: string): number {
  if (!ymd) return 0;
  const parts = ymd.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
}

export function filterAndSortRecords(
  records: SummaryRecord[],
  filter: SummaryFilterState,
  pinnedKeys: Set<string>,
  nowMs: number = Date.now(),
): SummaryRecord[] {
  const query = filter.query.trim().toLocaleLowerCase();
  const normalizedColor = filter.color === "all" ? "all" : normalizeHexColor(filter.color);

  let cutoff = 0;
  if (filter.dateMode === "today") {
    const d = new Date(nowMs);
    cutoff = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  } else if (filter.dateMode === "week") {
    cutoff = nowMs - 7 * 86_400_000;
  } else if (filter.dateMode === "month") {
    cutoff = nowMs - 30 * 86_400_000;
  }

  const fromMs = filter.dateMode === "custom" ? parseDateStartMs(filter.dateFrom) : 0;
  const toEndMs = filter.dateMode === "custom" && filter.dateTo
    ? parseDateStartMs(filter.dateTo) + 86_400_000
    : 0;

  const matched = records.filter((record) => {
    if (query) {
      const haystack = [
        record.text,
        record.comment,
        record.parentTitle,
        record.authorDisplay,
        record.pageLabel,
        ...record.tags,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      if (!haystack.includes(query)) return false;
    }

    if (filter.format && record.format !== filter.format) return false;
    if (filter.annotationType && record.annotationType !== filter.annotationType) return false;
    if (filter.onlyWithComment && !record.comment.trim()) return false;
    if (normalizedColor !== "all" && normalizeHexColor(record.color) !== normalizedColor) return false;
    if (filter.tag && !record.tags.includes(filter.tag)) return false;
    if (filter.parentItemKey && recordBookKey(record) !== filter.parentItemKey) return false;
    if (filter.collectionKey && !record.collectionKeys.includes(filter.collectionKey)) return false;

    if (filter.author) {
      if (filter.author === "__unknown__") {
        if (record.authors.length > 0) return false;
      } else if (!record.authors.includes(filter.author)) {
        return false;
      }
    }

    const ts = record.dateModified || record.dateAdded || 0;
    if (cutoff && (!ts || ts < cutoff)) return false;
    if (fromMs && (!ts || ts < fromMs)) return false;
    if (toEndMs && (!ts || ts >= toEndMs)) return false;

    return true;
  });

  matched.sort((a, b) => {
    const aPinned = pinnedKeys.has(a.uid);
    const bPinned = pinnedKeys.has(b.uid);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;

    if (filter.sortMode === "added-desc") {
      return (b.dateAdded - a.dateAdded) || a.parentTitle.localeCompare(b.parentTitle) || a.uid.localeCompare(b.uid);
    }
    if (filter.sortMode === "book-page-asc") {
      return (
        a.parentTitle.localeCompare(b.parentTitle) ||
        a.sortIndex.localeCompare(b.sortIndex) ||
        a.dateAdded - b.dateAdded
      );
    }
    // default: modified-desc
    const aDate = a.dateModified || a.dateAdded || 0;
    const bDate = b.dateModified || b.dateAdded || 0;
    return (bDate - aDate) || a.parentTitle.localeCompare(b.parentTitle) || a.uid.localeCompare(b.uid);
  });

  return matched;
}

export interface SummaryFacets {
  formatCounts: Map<SourceFormat, number>;
  colors: string[];
  tags: string[];
  books: Array<{ key: string; title: string; count: number }>;
  authors: string[];
  hasUnknownAuthor: boolean;
}

export function computeFacets(records: SummaryRecord[]): SummaryFacets {
  const formatCounts = new Map<SourceFormat, number>();
  const colorSet = new Set<string>();
  const tagSet = new Set<string>();
  const bookMap = new Map<string, { key: string; title: string; count: number }>();
  const authorSet = new Set<string>();
  let hasUnknownAuthor = false;

  for (const r of records) {
    formatCounts.set(r.format, (formatCounts.get(r.format) || 0) + 1);
    colorSet.add(normalizeHexColor(r.color));
    for (const tag of r.tags) tagSet.add(tag);

    const bKey = recordBookKey(r);
    const existing = bookMap.get(bKey);
    if (existing) existing.count += 1;
    else bookMap.set(bKey, { key: bKey, title: r.parentTitle, count: 1 });

    if (r.authors.length === 0) {
      hasUnknownAuthor = true;
    } else {
      for (const author of r.authors) authorSet.add(author);
    }
  }

  return {
    formatCounts,
    colors: [...colorSet],
    tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
    books: [...bookMap.values()].sort((a, b) => a.title.localeCompare(b.title)),
    authors: [...authorSet].sort((a, b) => a.localeCompare(b)),
    hasUnknownAuthor,
  };
}

export function paginate<T>(
  items: T[],
  page: number,
  pageSize: number,
): { slice: T[]; page: number; totalPages: number } {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const start = (safePage - 1) * safeSize;
  return {
    slice: items.slice(start, start + safeSize),
    page: safePage,
    totalPages,
  };
}
