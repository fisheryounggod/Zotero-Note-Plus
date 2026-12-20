/**
 * Export & formatting helpers for single/batch annotations and notes
 * (Markdown, HTML, Zotero child note HTML, and zotero://open-pdf links).
 */

import { ANNOTATION_TYPE_LABELS, getColorLabel, normalizeHexColor } from "./constants";
import { escapeHtml, renderMarkdownToHtml } from "./markdown";
import type { SummaryRecord } from "./summary-filter";

/**
 * Converts a Zotero hex annotation color to a soft translucent RGBA highlight
 * background that stays legible in both light and dark themes (SideMark & Obsidian).
 */
export function hexToSoftHighlightRgba(hex?: string | null): string {
  const normalized = normalizeHexColor(hex);
  const r = parseInt(normalized.slice(1, 3), 16);
  const g = parseInt(normalized.slice(3, 5), 16);
  const b = parseInt(normalized.slice(5, 7), 16);
  const alpha = normalized === "#ffd400" ? 0.36 : 0.26;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Returns a legible foreground/underline accent color for a Zotero annotation color.
 * Slightly deepens bright yellow so underlines and text stay crisp on light themes.
 */
export function getReadableAccentColor(hex?: string | null): string {
  const normalized = normalizeHexColor(hex);
  if (normalized === "#ffd400") return "#c49a00";
  if (normalized === "#aaaaaa") return "#6b7280";
  return normalized;
}

/**
 * Applies Zotero annotation color & format (highlight background, colored underline,
 * or colored text) directly onto each non-empty line using Obsidian-compatible inline HTML.
 */
export function applyAnnotationStyleToLines(
  rawText: string,
  annotationType?: string | null,
  color?: string | null,
): string[] {
  const lines = String(rawText ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n");
  if (!lines.length || (lines.length === 1 && !lines[0])) return [];

  const kind = String(annotationType ?? "").trim().toLowerCase();
  const hasExplicitColor = Boolean(color && String(color).trim());
  if (!hasExplicitColor && !kind) {
    return lines;
  }

  const hex = normalizeHexColor(color);
  const accent = getReadableAccentColor(hex);
  const highlightBg = hexToSoftHighlightRgba(hex);

  return lines.map((line) => {
    if (!line.trim()) return line;
    if (kind === "underline") {
      return `<u style="text-decoration-color: ${accent}; text-decoration-thickness: 2px;">${line}</u>`;
    }
    if (kind === "note" || kind === "text") {
      return `<span style="color: ${accent};">${line}</span>`;
    }
    // highlight (and fallback when color is present on image/ink/etc.)
    return `<mark style="background: ${highlightBg};">${line}</mark>`;
  });
}

/**
 * Formats a single SummaryRecord for direct insertion into SideMark / Obsidian `.md` notes:
 * - Directly applies the annotation's color and format (`highlight` -> colored `<mark>`,
 *   `underline` -> colored `<u>`, `note`/`text` -> colored `<span>`)
 * - Inserts clear blank-line separation between excerpt, comment, source link, and tags.
 */
export function formatRecordForSideMark(
  record: SummaryRecord,
  imageMarkdown?: string,
): string {
  const sections: string[] = [];
  const link = buildZoteroBacklink(record);
  const pagePart = record.pageLabel ? ` p.${record.pageLabel}` : "";

  if (imageMarkdown?.trim()) {
    sections.push(imageMarkdown.trim());
  }

  if (record.text.trim()) {
    const styledLines = applyAnnotationStyleToLines(
      record.text,
      record.annotationType,
      record.color,
    );
    sections.push(styledLines.map((l) => (l.trim() ? `> ${l}` : ">")).join("\n"));
  }

  if (record.comment.trim()) {
    if (!record.text.trim() && (record.annotationType === "note" || record.annotationType === "text")) {
      const styledComment = applyAnnotationStyleToLines(
        record.comment,
        record.annotationType,
        record.color,
      );
      sections.push(styledComment.join("\n"));
    } else {
      sections.push(record.comment.trim());
    }
  }

  const metaParts: string[] = [
    link ? `[${record.parentTitle}${pagePart}](${link})` : `${record.parentTitle}${pagePart}`,
    record.authorDisplay,
    formatRecordDate(record.dateModified || record.dateAdded),
  ].filter(Boolean);

  if (metaParts.length) {
    sections.push(`— ${metaParts.join(" · ")}`);
  }

  if (record.tags.length) {
    sections.push(record.tags.map((t) => `#${t}`).join(" "));
  }

  return sections.join("\n\n").trim();
}

export interface SideMarkSelectionInput {
  text: string;
  comment?: string;
  title: string;
  pageLabel?: string;
  link: string;
  annotationType?: string;
  color?: string;
  dateTs?: number;
}

/**
 * Formats a PDF reader text selection or active annotation popup for direct SideMark insertion,
 * preserving color & format when an annotation style is available.
 */
export function formatSelectionForSideMark(input: SideMarkSelectionInput): string {
  const sections: string[] = [];
  const pagePart = input.pageLabel ? ` p.${input.pageLabel}` : "";

  if (input.text.trim()) {
    const styledLines = applyAnnotationStyleToLines(
      input.text,
      input.annotationType,
      input.color,
    );
    sections.push(styledLines.map((l) => (l.trim() ? `> ${l}` : ">")).join("\n"));
  }

  if (input.comment?.trim()) {
    sections.push(input.comment.trim());
  }

  const sourcePart = input.link
    ? `[${input.title}${pagePart}](${input.link})`
    : `${input.title}${pagePart}`;
  const datePart = input.dateTs ? formatRecordDate(input.dateTs) : "";
  const metaParts = [sourcePart, datePart].filter(Boolean);
  sections.push(`— ${metaParts.join(" · ")}`);

  return sections.join("\n\n").trim();
}

export function buildZoteroBacklink(record: SummaryRecord): string {
  if (record.easyreadUrl) {
    return record.easyreadUrl;
  }
  if (record.annotationType === "log") {
    if (record.obsidianLogPath) {
      return `obsidian://open?path=${encodeURIComponent(record.obsidianLogPath)}`;
    }
    return record.attachmentKey
      ? `zotero://select/library/items/${record.attachmentKey}`
      : "";
  }
  if (record.annotationType === "zotero-note") {
    return `zotero://select/library/items/${record.key}`;
  }
  if (record.attachmentKey) {
    const params = new URLSearchParams();
    if (record.pageLabel) params.set("page", record.pageLabel);
    if (record.key) params.set("annotation", record.key);
    const qs = params.toString();
    return `zotero://open-pdf/library/items/${record.attachmentKey}${qs ? `?${qs}` : ""}`;
  }
  return `zotero://select/library/items/${record.key}`;
}

export function formatRecordDate(ts: number): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleDateString("zh-CN");
  } catch {
    return "";
  }
}

export function formatSingleRecordMarkdown(record: SummaryRecord): string {
  const lines: string[] = [];
  const link = buildZoteroBacklink(record);
  const pagePart = record.pageLabel ? ` p.${record.pageLabel}` : "";
  const typeLabel = ANNOTATION_TYPE_LABELS[record.annotationType] || record.annotationType;

  if (record.text.trim()) {
    const quoted = record.text
      .trim()
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
    lines.push(quoted);
  }
  if (record.comment.trim()) {
    lines.push("");
    lines.push(record.comment.trim());
  }

  const metaParts: string[] = [
    `[${record.parentTitle}${pagePart}](${link})`,
    record.authorDisplay,
    typeLabel,
    getColorLabel(record.color),
    formatRecordDate(record.dateModified || record.dateAdded),
  ].filter(Boolean);

  lines.push("");
  lines.push(`— ${metaParts.join(" · ")}`);

  if (record.tags.length) {
    lines.push(record.tags.map((t) => `#${t}`).join(" "));
  }
  return lines.join("\n").trim();
}

export interface LocalMdRecordEntry {
  record: SummaryRecord;
  imageMarkdown?: string;
}

/**
 * Formats summary records for appending into or creating a specified local `.md` note,
 * grouping records by source item and separating sections with level-2 headings (`## <title>`).
 */
export function formatGroupedRecordsForLocalMd(entries: readonly LocalMdRecordEntry[]): string {
  const grouped = new Map<string, string[]>();
  for (const { record, imageMarkdown } of entries) {
    const heading =
      (record.parentTitle || "未命名文献").replace(/[\r\n]+/g, " ").trim() || "未命名文献";
    const blocks: string[] = [];
    if (imageMarkdown) blocks.push(imageMarkdown);
    blocks.push(formatSingleRecordMarkdown(record));
    const list = grouped.get(heading) || [];
    list.push(blocks.join("\n\n"));
    grouped.set(heading, list);
  }

  const sections: string[] = [];
  for (const [bookTitle, items] of grouped) {
    sections.push(`## ${bookTitle}\n\n${items.join("\n\n---\n\n")}`);
  }
  return sections.join("\n\n");
}

export function exportRecordsToMarkdown(
  records: SummaryRecord[],
  title = "Notes-Plus 笔记汇总",
): string {
  const grouped = new Map<string, SummaryRecord[]>();
  for (const r of records) {
    const list = grouped.get(r.parentTitle) || [];
    list.push(r);
    grouped.set(r.parentTitle, list);
  }

  const sections: string[] = [
    `# ${title}`,
    "",
    `> 导出时间：${new Date().toLocaleString("zh-CN")} · 共 ${records.length} 条`,
    "",
  ];

  for (const [bookTitle, items] of grouped) {
    sections.push(`## ${bookTitle}`);
    sections.push("");
    for (const item of items) {
      sections.push(formatSingleRecordMarkdown(item));
      sections.push("");
      sections.push("---");
      sections.push("");
    }
  }

  return sections.join("\n").trim() + "\n";
}

export function exportRecordsToHtml(
  records: SummaryRecord[],
  options: { title?: string; fontStack?: string; fontSize?: number } = {},
): string {
  const title = options.title || "Notes-Plus 笔记汇总";
  const fontStack = options.fontStack || 'system-ui, -apple-system, "PingFang SC", sans-serif';
  const fontSize = options.fontSize || 14;

  const grouped = new Map<string, SummaryRecord[]>();
  for (const r of records) {
    const list = grouped.get(r.parentTitle) || [];
    list.push(r);
    grouped.set(r.parentTitle, list);
  }

  const bodyParts: string[] = [];
  for (const [bookTitle, items] of grouped) {
    bodyParts.push(`<section class="book-group"><h2>${escapeHtml(bookTitle)}</h2>`);
    for (const item of items) {
      const link = buildZoteroBacklink(item);
      const pagePart = item.pageLabel ? ` · p.${escapeHtml(item.pageLabel)}` : "";
      const tagsHtml = item.tags.length
        ? `<div class="tags">${item.tags.map((t) => `<span>#${escapeHtml(t)}</span>`).join(" ")}</div>`
        : "";
      bodyParts.push(`<article class="entry" style="border-left-color:${escapeHtml(item.color)}">`);
      if (item.text.trim()) {
        bodyParts.push(`<blockquote class="excerpt">${escapeHtml(item.text).replace(/\n/g, "<br>")}</blockquote>`);
      }
      if (item.comment.trim()) {
        bodyParts.push(`<div class="comment">${renderMarkdownToHtml(item.comment)}</div>`);
      }
      bodyParts.push(tagsHtml);
      bodyParts.push(
        `<footer class="meta"><a href="${escapeHtml(link)}">${escapeHtml(item.parentTitle)}${pagePart}</a>` +
          `${item.authorDisplay ? ` · ${escapeHtml(item.authorDisplay)}` : ""}` +
          ` · ${escapeHtml(formatRecordDate(item.dateModified || item.dateAdded))}</footer>`,
      );
      bodyParts.push(`</article>`);
    }
    bodyParts.push(`</section>`);
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { max-width: 820px; margin: 32px auto; padding: 0 20px; font-family: ${fontStack}; font-size: ${fontSize}px; line-height: 1.65; color: #1f2937; background: #fff; }
  h1 { font-size: 1.6em; margin-bottom: 6px; }
  .subtitle { color: #6b7280; font-size: 0.9em; margin-bottom: 24px; }
  h2 { font-size: 1.25em; margin-top: 28px; padding-bottom: 6px; border-bottom: 1px solid #e5e7eb; }
  .entry { margin: 16px 0; padding: 10px 14px; border-left: 4px solid #ffd400; background: #fafafa; border-radius: 4px; break-inside: avoid; }
  .excerpt { margin: 0 0 8px; font-weight: 500; }
  .comment { margin: 6px 0; color: #111827; }
  .tags { margin: 6px 0; }
  .tags span { display: inline-block; margin-right: 6px; padding: 1px 6px; border-radius: 4px; background: #eef2ff; color: #3730a3; font-size: 0.85em; }
  .meta { margin-top: 8px; font-size: 0.82em; color: #6b7280; }
  .meta a { color: #4f46e5; text-decoration: none; }
  mark.np-hl { padding: 0 0.18em; border-radius: 3px; background: #fef08a; color: #111; }
  .np-code-wrap { margin: 8px 0; border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
  .np-code-header { display: flex; justify-content: space-between; padding: 3px 10px; background: #f3f4f6; font-size: 0.78em; color: #6b7280; }
  .np-code-copy { display: none; }
  .np-code-pre { margin: 0; padding: 10px 12px; background: #f9fafb; overflow-x: auto; font-size: 0.88em; }
  .np-tok-kw { color: #7c3aed; font-weight: 600; }
  .np-tok-str { color: #059669; }
  .np-tok-num { color: #d97706; }
  .np-tok-com { color: #9ca3af; font-style: italic; }
  .np-tok-fn { color: #2563eb; }
  .np-tok-attr { color: #0284c7; }
  .np-math-block { margin: 8px 0; overflow-x: auto; text-align: center; }
  .np-mermaid-wrap { margin: 8px 0; padding: 10px; border: 1px solid #e5e7eb; border-radius: 6px; background: #fff; text-align: center; }
  .np-mermaid-toolbar { display: none; }
  .np-mermaid-svg { max-width: 100%; height: auto; }
  img.np-md-img { display: block; max-width: 100%; height: auto; border-radius: 6px; margin: 6px 0; }
  .np-table-wrap { overflow-x: auto; margin: 8px 0; }
  table { border-collapse: collapse; width: 100%; font-size: 0.92em; }
  th, td { border: 1px solid #d1d5db; padding: 5px 8px; }
  th { background: #f3f4f6; font-weight: 600; }
  .np-callout { margin: 8px 0; padding: 8px 12px; border-left: 3px solid #4f46e5; background: #eef2ff; border-radius: 4px; }
  .np-callout-title { font-weight: 650; margin-bottom: 4px; }
  @media print { body { margin: 0; max-width: none; } .entry { background: #fff; border: 1px solid #e5e7eb; border-left-width: 4px; } }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="subtitle">导出时间：${escapeHtml(new Date().toLocaleString("zh-CN"))} · 共 ${records.length} 条</div>
  ${bodyParts.join("\n")}
</body>
</html>`;
}

export function wrapZoteroNoteHtml(innerHtml: string): string {
  return `<div data-schema-version="9">${innerHtml}</div>`;
}

function renderRecordBlockForZoteroNote(item: SummaryRecord, includeSourceFooter: boolean): string {
  const parts: string[] = [];
  const link = buildZoteroBacklink(item);
  const pagePart = item.pageLabel ? ` (p.${escapeHtml(item.pageLabel)})` : "";

  // Area screenshot / ink preview image placeholder (resolved to Zotero embedded image on save)
  if (item.imagePath) {
    const alt = item.annotationType === "ink" ? "墨迹标注截图" : "区域截图";
    parts.push(
      `<p><img data-np-image-path="${escapeHtml(item.imagePath)}" alt="${alt}"/></p>`,
    );
  }

  if (item.text.trim()) {
    parts.push(
      `<blockquote><p>${escapeHtml(item.text).replace(/\n/g, "<br>")} ` +
        `<a href="${escapeHtml(link)}">[跳转${pagePart}]</a></p></blockquote>`,
    );
  } else if (item.imagePath || item.annotationType === "image" || item.annotationType === "ink") {
    const jumpLabel = item.annotationType === "image" ? "跳转至原文截图" : "跳转至原文位置";
    parts.push(
      `<p><a href="${escapeHtml(link)}">[${jumpLabel}${pagePart}]</a></p>`,
    );
  }

  if (item.comment.trim()) {
    parts.push(renderMarkdownToHtml(item.comment));
  }

  if (includeSourceFooter) {
    const tagsPart = item.tags.length
      ? ` · ${item.tags.map((t) => `#${escapeHtml(t)}`).join(" ")}`
      : "";
    parts.push(
      `<p>— <a href="${escapeHtml(link)}">${escapeHtml(item.parentTitle)}${pagePart}</a>${tagsPart}</p>`,
    );
  } else if (item.tags.length) {
    parts.push(`<p>${item.tags.map((t) => `#${escapeHtml(t)}`).join(" ")}</p>`);
  }

  return parts.join("\n");
}

export function buildZoteroMergedNoteHtml(
  records: SummaryRecord[],
  title = "合并笔记汇总",
): string {
  const cleanTitle = title.trim() || "笔记汇总";
  const parts: string[] = [`<h1>${escapeHtml(cleanTitle)}</h1>`];
  const grouped = new Map<string, SummaryRecord[]>();
  for (const r of records) {
    const list = grouped.get(r.parentTitle) || [];
    list.push(r);
    grouped.set(r.parentTitle, list);
  }
  for (const [bookTitle, items] of grouped) {
    if (bookTitle.trim() !== cleanTitle) {
      parts.push(`<h2>${escapeHtml(bookTitle)}</h2>`);
    }
    for (const item of items) {
      parts.push(renderRecordBlockForZoteroNote(item, false));
    }
  }
  return wrapZoteroNoteHtml(parts.join("\n"));
}

/**
 * Builds an HTML fragment suitable for appending one or more records
 * into an existing Zotero standalone note item. Groups by paper title when
 * multiple records are exported together.
 */
export function buildZoteroAppendEntryHtml(records: SummaryRecord[]): string {
  const grouped = new Map<string, SummaryRecord[]>();
  for (const r of records) {
    const list = grouped.get(r.parentTitle) || [];
    list.push(r);
    grouped.set(r.parentTitle, list);
  }

  const sections: string[] = [];
  const multipleBooks = grouped.size > 1 || records.length > 1;
  for (const [bookTitle, items] of grouped) {
    const parts: string[] = [];
    if (multipleBooks) {
      parts.push(`<h2>${escapeHtml(bookTitle)}</h2>`);
    }
    for (const item of items) {
      parts.push(renderRecordBlockForZoteroNote(item, true));
    }
    sections.push(parts.join("\n"));
  }
  return `<hr/>\n${sections.join("\n<hr/>\n")}`;
}

/**
 * Inserts an HTML fragment cleanly inside Zotero's ProseMirror note root wrapper
 * (e.g. `<div class="zotero-note znv1"><div data-schema-version="9">...</div></div>`)
 * rather than after the closing `</div>` tags.
 */
export function insertHtmlIntoZoteroNote(existingHtml: string, fragment: string): string {
  const trimmed = String(existingHtml ?? "").trim();
  if (!trimmed) {
    return wrapZoteroNoteHtml(fragment);
  }
  // Match trailing closing </div> tags belonging to Zotero's note wrapper(s)
  const wrapperCloseMatch = trimmed.match(/((?:\s*<\/div>)+)\s*$/i);
  if (
    wrapperCloseMatch &&
    (/^<div\b[^>]*(?:data-schema-version|class=["'][^"']*zotero-note)/i.test(trimmed))
  ) {
    const insertAt = trimmed.length - wrapperCloseMatch[0].length;
    return `${trimmed.slice(0, insertAt)}\n${fragment}\n${wrapperCloseMatch[1].trim()}`;
  }
  return `${trimmed}\n${fragment}`;
}
