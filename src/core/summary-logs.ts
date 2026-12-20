/**
 * Pure core helpers for Notes Summary timeline logs:
 * - Always tagged with `#Log` (plus optional user tags)
 * - Dual-write formatting for designated Zotero standalone Log Note (HTML)
 *   and designated Obsidian Log `.md` file (Markdown grouped by `## YYYY-MM-DD`).
 */

import { normalizeHexColor } from "./constants";
import { escapeHtml, renderMarkdownToHtml } from "./markdown";
import { parseTagList } from "./prefs";
import { formatDateGroupKey, formatTimeHHmm, SummaryRecord } from "./summary-filter";

export const LOG_DEFAULT_TAG = "Log";
export const LOG_OBSIDIAN_TAG = "zotero-log";
export const LOG_DEFAULT_COLOR = "#5fb236";

export interface SummaryLogEntry {
  id: string;
  text: string;
  comment: string;
  tags: string[];
  color: string;
  createdAt: number;
  updatedAt: number;
  zoteroNoteID?: number;
  zoteroNoteKey?: string;
  obsidianPath?: string;
}

/**
 * Normalizes a tag list and guarantees `#Log` is included at the front without duplicates.
 */
export function ensureLogTag(input: string | readonly string[] | null | undefined): string[] {
  const normalized: string | string[] | null | undefined = Array.isArray(input)
    ? [...input]
    : (input as string | null | undefined);
  const parsed = parseTagList(normalized);
  const rest = parsed.filter((t) => t.toLowerCase() !== LOG_DEFAULT_TAG.toLowerCase());
  return [LOG_DEFAULT_TAG, ...rest];
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Resolves the configured Obsidian log `.md` path.
 * Supports:
 * - Empty value -> `<fallbackRootDir>/Log.md`
 * - Absolute path (with or without date variables `{{date}}`, `{{year}}`, `{{month}}`, `{{day}}`)
 * - Relative path (resolved under `fallbackRootDir`)
 * Automatically ensures a `.md` extension.
 */
export function resolveObsidianLogPath(
  rawTemplate: string | null | undefined,
  fallbackRootDir: string,
  now: Date = new Date(),
): string {
  const year = String(now.getFullYear());
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const dateStr = `${year}-${month}-${day}`;
  const compactDateStr = `${year}${month}${day}`;

  const vars: Record<string, string> = {
    date: dateStr,
    dateCompact: compactDateStr,
    datecompact: compactDateStr,
    YYYYMMDD: compactDateStr,
    yyyymmdd: compactDateStr,
    year,
    month,
    day,
    YYYY: year,
    MM: month,
    DD: day,
  };

  let template = String(rawTemplate ?? "").trim();
  if (!template) {
    const cleanRoot = String(fallbackRootDir ?? "").replace(/[\\/]+$/, "");
    return cleanRoot ? `${cleanRoot}/Log.md` : "Log.md";
  }

  template = template.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (_m, key: string) => {
    return vars[key] ?? vars[key.toLowerCase()] ?? "";
  });

  if (!/\.(?:md|markdown)$/i.test(template)) {
    template = `${template}.md`;
  }

  const isAbsolute = template.startsWith("/") || /^[A-Za-z]:[\\/]/.test(template);
  if (isAbsolute) return template;

  const cleanRoot = String(fallbackRootDir ?? "").replace(/[\\/]+$/, "");
  const cleanRel = template.replace(/^[\\/]+/, "");
  return cleanRoot ? `${cleanRoot}/${cleanRel}` : cleanRel;
}

/**
 * Given a resolved path containing `YYYY-MM-DD` (e.g. `.../logs/2026-11-27.md`),
 * returns the sibling compact-date path `.../logs/20261127.md` so daily notes using
 * `YYYYMMDD.md` naming can be auto-detected seamlessly.
 */
export function getCompactDateSiblingPath(
  resolvedPath: string,
  now: Date = new Date(),
): string | null {
  const year = String(now.getFullYear());
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const hyphenDate = `${year}-${month}-${day}`;
  const compactDate = `${year}${month}${day}`;
  if (!resolvedPath.includes(hyphenDate)) return null;
  const sibling = resolvedPath.replace(hyphenDate, compactDate);
  return sibling !== resolvedPath ? sibling : null;
}

/**
 * Builds a single Obsidian bullet log entry in the format:
 * `- HH:mm #zotero-log [#extraTag ...] XXX`
 * Multi-line bodies and comments are indented by 2 spaces so they stay cleanly inside the list item.
 */
export function buildObsidianLogBullet(entry: SummaryLogEntry): string {
  const ts = entry.createdAt || Date.now();
  const timeStr = formatTimeHHmm(ts);

  const extraTags = (entry.tags || [])
    .map((t) => String(t).replace(/^#+/, "").trim())
    .filter(
      (t) =>
        Boolean(t) &&
        t.toLowerCase() !== LOG_DEFAULT_TAG.toLowerCase() &&
        t.toLowerCase() !== LOG_OBSIDIAN_TAG.toLowerCase(),
    );
  const tagPrefix = [`#${LOG_OBSIDIAN_TAG}`, ...extraTags.map((t) => `#${t}`)].join(" ");

  const textLines = String(entry.text ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n");
  const commentLines = String(entry.comment ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .filter((l, idx, arr) => !(arr.length === 1 && idx === 0 && !l));

  const firstLine = (textLines[0] || "").trim();
  const restLines = textLines.slice(1);

  const outputLines: string[] = [
    firstLine ? `- ${timeStr} ${tagPrefix} ${firstLine}` : `- ${timeStr} ${tagPrefix}`,
  ];
  for (const line of restLines) {
    outputLines.push(line.trim() ? `  ${line}` : "  ");
  }
  for (const line of commentLines) {
    outputLines.push(line.trim() ? `  ${line}` : "  ");
  }
  return outputLines.join("\n");
}

/**
 * Appends a log entry into an Obsidian Markdown log file in `- HH:mm #zotero-log XXX` format:
 * - If the file already has a `## 日志` section (typical daily-note template),
 *   inserts cleanly at the end of that `## 日志` section.
 * - Otherwise groups entries under `## YYYY-MM-DD` headings.
 */
export function formatLogEntryForObsidian(
  entry: SummaryLogEntry,
  existingContent: string,
): string {
  const ts = entry.createdAt || Date.now();
  const dateKey = formatDateGroupKey(ts);
  const entryBlock = buildObsidianLogBullet(entry);
  const normalizedExisting = String(existingContent ?? "").replace(/\r\n?/g, "\n");
  const trimmedExisting = normalizedExisting.replace(/\s+$/, "");

  if (!trimmedExisting) {
    return [
      "---",
      'title: "Notes-Plus 日志"',
      `created: ${dateKey}`,
      `tags: [${LOG_OBSIDIAN_TAG}]`,
      "---",
      "",
      "# Notes-Plus 日志",
      "",
      `## ${dateKey}`,
      entryBlock,
      "",
    ].join("\n");
  }

  const joinUnderSection = (sectionText: string): string => {
    const lastLine = sectionText.split("\n").pop() || "";
    if (/^##\s+/.test(lastLine) || /^\s*[-*+]\s+/.test(lastLine) || /^\s{2,}/.test(lastLine)) {
      return `${sectionText}\n${entryBlock}`;
    }
    return `${sectionText}\n\n${entryBlock}`;
  };

  // If this daily note already has an explicit `## 日志` heading, insert cleanly inside that section.
  const logSectionMatch = /^##\s+日志\s*$/m.exec(trimmedExisting);
  if (logSectionMatch && typeof logSectionMatch.index === "number") {
    const afterHeadingIdx = logSectionMatch.index + logSectionMatch[0].length;
    const rest = trimmedExisting.slice(afterHeadingIdx);
    const nextH2Match = /\n##\s+/.exec(rest);
    if (nextH2Match && typeof nextH2Match.index === "number") {
      const splitIdx = afterHeadingIdx + nextH2Match.index;
      const before = trimmedExisting.slice(0, splitIdx).replace(/\s+$/, "");
      const after = trimmedExisting.slice(splitIdx).replace(/^\n+/, "");
      return `${joinUnderSection(before)}\n\n${after}\n`;
    }
    return `${joinUnderSection(trimmedExisting)}\n`;
  }

  // Check if the last H2 heading in the file is already today's date (`## YYYY-MM-DD`)
  const h2Matches = [...trimmedExisting.matchAll(/^##\s+(.+?)\s*$/gm)];
  const lastH2 = h2Matches.length ? h2Matches[h2Matches.length - 1][1].trim() : "";

  if (lastH2 === dateKey) {
    return `${joinUnderSection(trimmedExisting)}\n`;
  }
  return `${trimmedExisting}\n\n## ${dateKey}\n${entryBlock}\n`;
}

/**
 * Formats a log entry as clean HTML suitable for appending inside a Zotero standalone note.
 */
export function formatLogEntryForZoteroNoteHtml(entry: SummaryLogEntry): string {
  const ts = entry.createdAt || Date.now();
  const dateKey = formatDateGroupKey(ts);
  const timeStr = formatTimeHHmm(ts);
  const tagsText = (entry.tags.length ? entry.tags : [LOG_DEFAULT_TAG])
    .map((t) => `#${t}`)
    .join(" ");

  const parts: string[] = [
    "<hr/>",
    `<p><strong>${escapeHtml(`${dateKey} ${timeStr}`)}</strong> · <span>${escapeHtml(tagsText)}</span></p>`,
  ];

  if (entry.text.trim()) {
    parts.push(renderMarkdownToHtml(entry.text.trim()));
  }
  if (entry.comment.trim()) {
    parts.push(renderMarkdownToHtml(entry.comment.trim()));
  }

  return parts.join("\n");
}

/**
 * Converts a stored SummaryLogEntry into a standard SummaryRecord so it participates
 * identically in timeline date-grouping, filtering, sorting, pinning, editing,
 * batch actions, export, and AI chat sending.
 */
export function logEntryToSummaryRecord(
  entry: SummaryLogEntry,
  libraryID = 1,
): SummaryRecord {
  const tags = entry.tags.length ? [...entry.tags] : [LOG_DEFAULT_TAG];
  return {
    uid: `log:${entry.id}`,
    itemID: -1,
    key: entry.id,
    libraryID,
    attachmentID: undefined,
    attachmentKey: entry.zoteroNoteKey,
    parentItemID: entry.zoteroNoteID,
    parentTitle: "日志",
    authors: [],
    authorDisplay: "",
    year: entry.createdAt ? String(new Date(entry.createdAt).getFullYear()) : "",
    collectionKeys: [],
    format: "NOTE",
    annotationType: "log",
    color: normalizeHexColor(entry.color || LOG_DEFAULT_COLOR),
    text: entry.text,
    comment: entry.comment,
    tags,
    pageLabel: "",
    sortIndex: "",
    obsidianLogPath: entry.obsidianPath,
    dateAdded: entry.createdAt,
    dateModified: entry.updatedAt || entry.createdAt,
    readOnly: false,
  };
}
