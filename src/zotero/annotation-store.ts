import {
  buildMergedAnnotationPayload,
  MergeableAnnotationInput,
} from "../core/annotation-merge";
import {
  isGarbledPdfComment,
  recoverGarbledPdfComment,
} from "../core/annotation-comment-encoding";
import { stripTranslationMarkers } from "../core/text-regex";
import {
  ALL_ANNOTATION_TYPES,
  AnnotationKind,
  normalizeHexColor,
} from "../core/constants";
import {
  buildZoteroAppendEntryHtml,
  buildZoteroMergedNoteHtml,
  insertHtmlIntoZoteroNote,
  wrapZoteroNoteHtml,
} from "../core/export";
import { escapeHtml, stripHtmlToPlainText } from "../core/markdown";
import {
  cleanInkLineText,
  extractInkLineText,
  getInkPagePositions,
  InkAnnotationPosition,
  mergeInkPositions,
} from "../core/ink-utils";
import { parseTagList } from "../core/prefs";
import type { SourceFormat, SummaryRecord } from "../core/summary-filter";

const SUPPORTED_ANNOTATION_TYPES = new Set<string>(ALL_ANNOTATION_TYPES);

export interface MarginAnnotation {
  itemID: number;
  key: string;
  attachmentID: number;
  type: AnnotationKind;
  text: string;
  comment: string;
  color: string;
  tags: string[];
  pageLabel: string;
  sortIndex: string;
  position: {
    pageIndex?: number;
    rects?: number[][];
    nextPageRects?: number[][];
    paths?: number[][];
    width?: number;
    shape?: "line" | "circle";
    pagePositions?: any[];
    // EPUB / Snapshot selector fields
    type?: string;
    value?: string;
    range?: any;
    [key: string]: any;
  };
  readOnly: boolean;
}

export interface CollectionOption {
  key: string;
  name: string;
  depth: number;
}

export function parseAnnotationPosition(raw: unknown): Record<string, any> | undefined {
  let parsed = raw;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  return parsed as Record<string, any>;
}

function getItemTags(item: any): string[] {
  try {
    const raw = item.getTags?.() || [];
    return raw
      .map((t: any) => (typeof t === "string" ? t : t?.tag))
      .filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0);
  } catch {
    return [];
  }
}

function parseTimestamp(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const str = String(value).trim();
  if (!str) return 0;
  // Zotero SQLite dates look like "2026-11-25 14:00:00" (UTC)
  const iso = str.includes("T") ? str : `${str.replace(" ", "T")}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function detectAttachmentFormat(attachment: any): SourceFormat {
  const mime = String(attachment?.attachmentContentType || "").toLowerCase();
  if (mime.includes("epub")) return "EPUB";
  if (mime.includes("html")) return "SNAPSHOT";
  return "PDF";
}

function safeGetField(item: any, field: string): string {
  if (!item || typeof item.getField !== "function") return "";
  try {
    return String(item.getField(field, false, true) || "").trim();
  } catch {
    return "";
  }
}

function safeDisplayTitle(item: any, fallback = "未命名文献"): string {
  if (!item) return fallback;
  try {
    const t = item.getDisplayTitle?.() || safeGetField(item, "title");
    return String(t || "").trim() || fallback;
  } catch {
    return fallback;
  }
}

function extractAuthors(item: any): { authors: string[]; display: string } {
  if (!item || typeof item.getCreators !== "function") {
    return { authors: [], display: "" };
  }
  let creators: any[] = [];
  try {
    creators = item.getCreators() || [];
  } catch {
    return { authors: [], display: "" };
  }
  const names: string[] = [];
  for (const creator of creators) {
    const full =
      [creator.firstName, creator.lastName].filter(Boolean).join(" ").trim() ||
      String(creator.name || "").trim();
    if (full && !names.includes(full)) names.push(full);
  }
  const display =
    names.length <= 2 ? names.join(", ") : `${names[0]}, ${names[1]} 等`;
  return { authors: names, display };
}

export async function getAnnotationImagePathAsync(item: any): Promise<string | undefined> {
  const candidates: string[] = [];
  try {
    if (typeof Zotero?.Annotations?.getCacheImagePath === "function") {
      const p = Zotero.Annotations.getCacheImagePath(item);
      if (p) candidates.push(String(p));
    }
  } catch {
    // ignore
  }

  try {
    const dataDir = String(Zotero?.DataDirectory?.dir || "");
    if (dataDir && item?.key) {
      const lib = Zotero.Libraries?.get?.(item.libraryID);
      const libFolder =
        lib && lib.libraryType === "group" && lib.groupID
          ? `group_${lib.groupID}`
          : "library";
      const fallback = PathUtils.join(dataDir, "cache", libFolder, `${item.key}.png`);
      if (!candidates.includes(fallback)) candidates.push(fallback);
    }
  } catch {
    // ignore
  }

  for (const path of candidates) {
    try {
      if (typeof IOUtils?.exists === "function") {
        if (await IOUtils.exists(path)) return path;
      } else {
        return path;
      }
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

export class AnnotationStore {
  listForAttachment(attachmentID: number): MarginAnnotation[] {
    const attachment = Zotero.Items.get(attachmentID);
    if (!attachment || typeof attachment.getAnnotations !== "function") return [];
    const items = attachment.getAnnotations(false) || [];
    const results: MarginAnnotation[] = [];
    for (const item of items) {
      const mapped = this.toMarginAnnotation(item, attachmentID);
      if (mapped) results.push(mapped);
    }
    return results;
  }

  toMarginAnnotation(item: any, attachmentID?: number): MarginAnnotation | undefined {
    if (!item?.isAnnotation?.() || !SUPPORTED_ANNOTATION_TYPES.has(item.annotationType)) {
      return undefined;
    }
    const position = parseAnnotationPosition(item.annotationPosition);
    if (!position) return undefined;

    return {
      itemID: Number(item.id),
      key: String(item.key),
      attachmentID: Number(attachmentID ?? item.parentID ?? 0),
      type: item.annotationType as AnnotationKind,
      text: String(item.annotationText ?? ""),
      comment: recoverGarbledPdfComment(String(item.annotationComment ?? "")),
      color: normalizeHexColor(item.annotationColor),
      tags: getItemTags(item),
      pageLabel: String(
        item.annotationPageLabel ??
          (Number.isInteger(position.pageIndex) ? position.pageIndex + 1 : ""),
      ),
      sortIndex: String(item.annotationSortIndex ?? ""),
      position,
      readOnly: item.isEditable?.() === false,
    };
  }

  /**
   * Lists ONLY annotation cards (PDF/EPUB/Snapshot highlights, underlines, notes,
   * text, area screenshots, ink strokes). Standalone & child Zotero notes are excluded.
   */
  async listAllSummaryRecords(options: {
    libraryID?: number;
  } = {}): Promise<SummaryRecord[]> {
    const libraryID =
      options.libraryID ?? Zotero.Libraries?.userLibraryID ?? 1;

    let targetIDs: number[] = [];

    if (typeof Zotero.DB?.columnQueryAsync === "function") {
      const sql = `
        SELECT i.itemID
        FROM items i
        JOIN itemTypes it ON i.itemTypeID = it.itemTypeID
        LEFT JOIN deletedItems d ON i.itemID = d.itemID
        WHERE i.libraryID = ?
          AND d.itemID IS NULL
          AND it.typeName = 'annotation'
      `;
      targetIDs = (await Zotero.DB.columnQueryAsync(sql, [libraryID])) || [];
    } else if (typeof Zotero.Items?.getAll === "function") {
      const all = (await Zotero.Items.getAll(libraryID, false, false)) || [];
      targetIDs = all
        .filter((item: any) => !item.deleted && item.isAnnotation?.())
        .map((item: any) => Number(item.id));
    }

    if (!targetIDs.length) return [];

    const allItems: any[] = (await Zotero.Items.getAsync(targetIDs)) || [];

    // Preload parent attachments & top-level items so synchronous lookups succeed
    const parentIDsToLoad = new Set<number>();
    for (const item of allItems) {
      if (item?.parentID) parentIDsToLoad.add(Number(item.parentID));
    }
    if (parentIDsToLoad.size) {
      const parents: any[] = (await Zotero.Items.getAsync([...parentIDsToLoad])) || [];
      const grandParentIDs = new Set<number>();
      for (const p of parents) {
        if (p?.parentID) grandParentIDs.add(Number(p.parentID));
      }
      if (grandParentIDs.size) {
        await Zotero.Items.getAsync([...grandParentIDs]);
      }
    }

    // Build collection ID -> key map
    const collectionKeyMap = new Map<number, string>();
    try {
      const collections = Zotero.Collections.getByLibrary(libraryID, true) || [];
      for (const col of collections) {
        collectionKeyMap.set(Number(col.id), String(col.key));
      }
    } catch {
      // ignore
    }

    const resolveCollectionKeys = (item: any): string[] => {
      if (!item || typeof item.getCollections !== "function") return [];
      try {
        const colIDs: number[] = item.getCollections() || [];
        return colIDs
          .map((id) => collectionKeyMap.get(Number(id)))
          .filter((k): k is string => Boolean(k));
      } catch {
        return [];
      }
    };

    const records: SummaryRecord[] = [];
    for (const item of allItems) {
      if (!item || item.deleted || !item.isAnnotation?.()) continue;

      try {
        if (!SUPPORTED_ANNOTATION_TYPES.has(item.annotationType)) continue;
        const attachment = item.parentID ? Zotero.Items.get(item.parentID) : null;
        if (attachment?.deleted) continue;
        const topItem = attachment?.parentID ? Zotero.Items.get(attachment.parentID) : null;
        if (topItem?.deleted) continue;

        const metadataSource = topItem || attachment;
        const parentTitle = safeDisplayTitle(metadataSource, "未命名文献");
        const { authors, display: authorDisplay } = extractAuthors(topItem);
        const year = safeGetField(topItem, "year");
        const collectionKeys = resolveCollectionKeys(topItem || attachment);
        const position = parseAnnotationPosition(item.annotationPosition);
        const pageLabel = String(
          item.annotationPageLabel ??
            (Number.isInteger(position?.pageIndex) ? position!.pageIndex + 1 : ""),
        );

        const imagePath = await getAnnotationImagePathAsync(item);
        const inkPaths =
          item.annotationType === "ink" && Array.isArray(position?.paths)
            ? (position.paths as number[][])
            : undefined;
        const rawComment = String(item.annotationComment ?? "");
        const comment = recoverGarbledPdfComment(rawComment);

        records.push({
          uid: `${item.libraryID}:${item.key}`,
          itemID: Number(item.id),
          key: String(item.key),
          libraryID: Number(item.libraryID),
          attachmentID: attachment ? Number(attachment.id) : undefined,
          attachmentKey: attachment ? String(attachment.key) : undefined,
          parentItemID: topItem
            ? Number(topItem.id)
            : attachment
              ? Number(attachment.id)
              : undefined,
          parentTitle,
          authors,
          authorDisplay,
          year,
          collectionKeys,
          format: detectAttachmentFormat(attachment),
          annotationType: item.annotationType as AnnotationKind,
          color: normalizeHexColor(item.annotationColor),
          text: String(item.annotationText ?? ""),
          comment,
          commentGarbled: comment !== rawComment,
          tags: getItemTags(item),
          pageLabel,
          sortIndex: String(item.annotationSortIndex ?? ""),
          imagePath,
          inkPaths,
          dateAdded: parseTimestamp(item.dateAdded),
          dateModified: parseTimestamp(item.dateModified),
          readOnly: item.isEditable?.() === false,
        });
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }

    return records;
  }

  listLibraryCollections(libraryID?: number): CollectionOption[] {
    const libID = libraryID ?? Zotero.Libraries?.userLibraryID ?? 1;
    const result: CollectionOption[] = [];
    try {
      const all: any[] = Zotero.Collections.getByLibrary(libID, true) || [];
      const childrenByParent = new Map<number | null, any[]>();
      for (const col of all) {
        if (col.deleted) continue;
        const pid = col.parentID ? Number(col.parentID) : null;
        const list = childrenByParent.get(pid) || [];
        list.push(col);
        childrenByParent.set(pid, list);
      }
      const visit = (parentID: number | null, depth: number) => {
        const list = childrenByParent.get(parentID) || [];
        list.sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
        for (const col of list) {
          result.push({ key: String(col.key), name: String(col.name), depth });
          visit(Number(col.id), depth + 1);
        }
      };
      visit(null, 0);
    } catch (err) {
      Zotero?.logError?.(err);
    }
    return result;
  }

  async saveComment(itemID: number, comment: string): Promise<boolean> {
    const item = Zotero.Items.get(itemID);
    if (!item || item.isEditable?.() === false) return false;
    if (item.isAnnotation?.()) {
      item.annotationComment = comment;
      await item.saveTx();
      return true;
    }
    if (item.isNote?.()) {
      const html = comment
        .split("\n")
        .map((line) => `<p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`)
        .join("");
      item.setNote(html);
      await item.saveTx();
      return true;
    }
    return false;
  }

  /**
   * Finds annotations whose stored comment is PDFDocEncoding mojibake, decodes
   * them, and writes the readable text back to Zotero's database.
   */
  async repairGarbledAnnotationComments(
    options: { libraryID?: number } = {},
  ): Promise<{ fixed: number; failed: number }> {
    const libraryID = options.libraryID ?? Zotero.Libraries?.userLibraryID ?? 1;
    let ids: number[] = [];
    let dbQueryFailed = false;

    try {
      if (typeof Zotero.DB?.columnQueryAsync === "function") {
        const sql = `
          SELECT a.itemID
          FROM itemAnnotations a
          JOIN items i ON i.itemID = a.itemID
          LEFT JOIN deletedItems d ON i.itemID = d.itemID
          WHERE i.libraryID = ?
            AND d.itemID IS NULL
            AND (a.comment LIKE ? OR a.comment LIKE ?)
        `;
        ids =
          (await Zotero.DB.columnQueryAsync(sql, [
            libraryID,
            "\u00fe\u00ff%",
            "\u00ff\u00fe%",
          ])) || [];
      }
    } catch (err) {
      dbQueryFailed = true;
      Zotero?.logError?.(err);
    }

    if (!ids.length && (dbQueryFailed || typeof Zotero.DB?.columnQueryAsync !== "function")) {
      try {
        if (typeof Zotero.Items?.getAll === "function") {
          const all = (await Zotero.Items.getAll(libraryID, false, false)) || [];
          ids = all
            .filter(
              (item: any) =>
                item &&
                !item.deleted &&
                item.isAnnotation?.() &&
                isGarbledPdfComment(String(item.annotationComment ?? "")),
            )
            .map((item: any) => Number(item.id));
        }
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }

    if (!ids.length) return { fixed: 0, failed: 0 };

    const items: any[] = (await Zotero.Items.getAsync(ids)) || [];
    let fixed = 0;
    let failed = 0;
    for (const item of items) {
      if (!item || item.deleted || !item.isAnnotation?.()) continue;
      const raw = String(item.annotationComment ?? "");
      const recovered = stripTranslationMarkers(recoverGarbledPdfComment(raw));
      if (recovered === raw) continue;
      if (item.isEditable?.() === false) {
        failed += 1;
        continue;
      }
      try {
        item.annotationComment = recovered;
        await item.saveTx();
        fixed += 1;
      } catch (err) {
        failed += 1;
        Zotero?.logError?.(err);
      }
    }
    return { fixed, failed };
  }

  async saveText(itemID: number, text: string): Promise<boolean> {
    const item = Zotero.Items.get(itemID);
    if (!item?.isAnnotation?.() || item.isEditable?.() === false) return false;
    item.annotationText = text;
    await item.saveTx();
    return true;
  }

  async saveColor(itemID: number, color: string): Promise<boolean> {
    const item = Zotero.Items.get(itemID);
    if (!item?.isAnnotation?.() || item.isEditable?.() === false) return false;
    item.annotationColor = normalizeHexColor(color);
    await item.saveTx();
    return true;
  }

  async saveTags(itemID: number, tags: string[]): Promise<boolean> {
    const item = Zotero.Items.get(itemID);
    if (!item || item.isEditable?.() === false) return false;
    const normalized = parseTagList(tags);
    item.setTags(normalized.map((tag) => ({ tag })));
    await item.saveTx();
    return true;
  }

  async batchUpdateTags(
    itemIDs: number[],
    mode: "add" | "remove" | "replace" | "clear",
    inputTags: string[],
  ): Promise<{ updated: number; failed: number }> {
    const targetTags = parseTagList(inputTags);
    let updated = 0;
    let failed = 0;
    for (const id of itemIDs) {
      const item = Zotero.Items.get(id);
      if (!item || item.isEditable?.() === false) {
        failed += 1;
        continue;
      }
      const current = getItemTags(item);
      let next: string[];
      if (mode === "clear") next = [];
      else if (mode === "replace") next = targetTags;
      else if (mode === "remove") next = current.filter((t) => !targetTags.includes(t));
      else next = [...new Set([...current, ...targetTags])];

      if (JSON.stringify(current) === JSON.stringify(next)) continue;
      try {
        item.setTags(next.map((tag) => ({ tag })));
        await item.saveTx();
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    return { updated, failed };
  }

  async batchUpdateColor(itemIDs: number[], color: string): Promise<number> {
    const hex = normalizeHexColor(color);
    let updated = 0;
    for (const id of itemIDs) {
      if (await this.saveColor(id, hex)) updated += 1;
    }
    return updated;
  }

  async convertAnnotationType(
    itemIDs: number[],
    targetType: "highlight" | "underline",
  ): Promise<number> {
    let converted = 0;
    for (const id of itemIDs) {
      const item = Zotero.Items.get(id);
      if (!item?.isAnnotation?.() || item.isEditable?.() === false) continue;
      if (!["highlight", "underline"].includes(item.annotationType)) continue;
      if (item.annotationType === targetType) continue;
      item.annotationType = targetType;
      await item.saveTx();
      converted += 1;
    }
    return converted;
  }

  async mergeInkAnnotations(attachmentID: number, keys: string[]): Promise<any | null> {
    const attachment = Zotero.Items.get(attachmentID);
    if (!attachment) return null;
    const annotations = (attachment.getAnnotations?.(false) || []).filter(
      (item: any) => keys.includes(String(item.key)) && item.annotationType === "ink",
    );
    if (annotations.length < 2) {
      throw new Error("请至少选中两条墨迹标注进行合并");
    }
    const colors = new Set(annotations.map((a: any) => normalizeHexColor(a.annotationColor)));
    if (colors.size > 1) {
      throw new Error("只能合并相同颜色的墨迹标注");
    }

    const parsedList = annotations
      .map((item: any) => ({
        item,
        position: parseAnnotationPosition(item.annotationPosition) as InkAnnotationPosition | undefined,
      }))
      .filter((entry: any) => entry.position && Array.isArray(entry.position.paths));

    if (parsedList.length < 2) {
      throw new Error("选中的墨迹标注缺少有效坐标数据");
    }

    const mergedPos = mergeInkPositions(
      parsedList.map((e: any) => ({
        position: e.position,
        pageLabel: String(e.item.annotationPageLabel || ""),
      })),
    );

    const primary = parsedList[0].item;
    const mergedText = [
      ...new Set(parsedList.map((e: any) => String(e.item.annotationText || "").trim()).filter(Boolean)),
    ].join("\n\n");
    const mergedComment = [
      ...new Set(
        parsedList
          .map((e: any) =>
            recoverGarbledPdfComment(String(e.item.annotationComment || "")).trim(),
          )
          .filter(Boolean),
      ),
    ].join("\n\n");
    const mergedTags = [
      ...new Set(parsedList.flatMap((e: any) => getItemTags(e.item))),
    ];

    primary.annotationPosition = JSON.stringify(mergedPos);
    primary.annotationText = mergedText;
    primary.annotationComment = mergedComment;
    primary.setTags(mergedTags.map((tag) => ({ tag })));
    await primary.saveTx();

    const toTrash = parsedList.slice(1).map((e: any) => e.item.id);
    if (toTrash.length) {
      await Zotero.Items.trashTx(toTrash);
    }
    return primary;
  }

  /**
   * General annotation merge for adjacent (上下条) or multi-selected annotations on the same
   * attachment: supports ink (including cross-page straight lines with PDF text extraction),
   * highlights, underlines (including adjacent-page `nextPageRects`), notes, and text.
   */
  async mergeAnnotations(
    itemIDs: number[],
    options: { reader?: any } = {},
  ): Promise<any | null> {
    const uniqueIDs = [...new Set(itemIDs.map(Number).filter((n) => Number.isFinite(n)))];
    if (uniqueIDs.length < 2) {
      throw new Error("请至少选择两条标注进行合并");
    }

    const items = uniqueIDs
      .map((id) => Zotero.Items.get(id))
      .filter((item: any) => item && !item.deleted && item.isAnnotation?.());

    if (items.length < 2) {
      throw new Error("未找到足够的可合并标注");
    }
    if (items.some((i: any) => i.isEditable?.() === false)) {
      throw new Error("所选标注包含只读条目，无法合并");
    }

    const inputs: MergeableAnnotationInput[] = items.map((item: any) => ({
      itemID: Number(item.id),
      key: String(item.key),
      attachmentID: item.parentID ? Number(item.parentID) : undefined,
      type: item.annotationType as AnnotationKind,
      color: normalizeHexColor(item.annotationColor),
      text: String(item.annotationText ?? ""),
      comment: recoverGarbledPdfComment(String(item.annotationComment ?? "")),
      tags: getItemTags(item),
      pageLabel: String(item.annotationPageLabel ?? ""),
      sortIndex: String(item.annotationSortIndex ?? ""),
      position: parseAnnotationPosition(item.annotationPosition),
    }));

    // If merging ink strokes inside an active PDF reader, extract covered PDF text automatically
    let extractedText = "";
    if (options.reader && inputs.every((i) => i.type === "ink" && i.position?.paths)) {
      const pdfPages = options.reader?._internalReader?._primaryView?._pdfPages;
      if (pdfPages) {
        const parts: string[] = [];
        const allPages = inputs
          .flatMap((i) => getInkPagePositions(i.position as InkAnnotationPosition))
          .sort((a, b) => a.pageIndex - b.pageIndex);
        for (const pagePos of allPages) {
          const chars = pdfPages[pagePos.pageIndex]?.chars;
          if (!chars?.length) continue;
          const text = extractInkLineText(chars, pagePos.paths);
          if (text) parts.push(text);
        }
        extractedText = cleanInkLineText(parts.join("\n"));
      }
    }

    const payload = buildMergedAnnotationPayload(inputs, {
      overrideText: extractedText || undefined,
    });

    const primary = items.find((i: any) => Number(i.id) === payload.primaryItemID);
    if (!primary) return null;

    if (payload.position) {
      primary.annotationPosition = JSON.stringify(payload.position);
    }
    primary.annotationText = payload.text;
    primary.annotationComment = payload.comment;
    if (payload.pageLabel) {
      primary.annotationPageLabel = payload.pageLabel;
    }
    if (payload.sortIndex) {
      primary.annotationSortIndex = payload.sortIndex;
    }
    primary.setTags(payload.tags.map((tag) => ({ tag })));
    await primary.saveTx();

    if (payload.absorbedItemIDs.length) {
      await Zotero.Items.trashTx(payload.absorbedItemIDs);
    }
    return primary;
  }

  async extractInkTextFromReader(reader: any, annotationKey: string): Promise<string> {
    const attachment = Zotero.Items.get(reader?.itemID);
    if (!attachment) return "";
    const item = (attachment.getAnnotations?.(false) || []).find(
      (a: any) => String(a.key) === String(annotationKey),
    );
    if (!item || item.annotationType !== "ink") return "";
    const pos = parseAnnotationPosition(item.annotationPosition) as InkAnnotationPosition | undefined;
    if (!pos) return "";

    const primaryView = reader?._internalReader?._primaryView;
    const pdfPages = primaryView?._pdfPages;
    const pagePositions = getInkPagePositions(pos);
    const extractedParts: string[] = [];

    for (const pagePos of pagePositions) {
      const pageObj = pdfPages?.[pagePos.pageIndex];
      const chars = pageObj?.chars;
      if (!chars?.length) continue;
      const text = extractInkLineText(chars, pagePos.paths);
      if (text) extractedParts.push(text);
    }

    const combined = cleanInkLineText(extractedParts.join("\n"));
    if (combined) {
      item.annotationText = combined;
      await item.saveTx();
    }
    return combined;
  }

  /**
   * Always creates a Zotero STANDALONE note (no parentID) containing the summarized records,
   * embedding area screenshots, Markdown images, and Mermaid SVGs natively via
   * Zotero.Attachments.importEmbeddedImage so images always render cleanly in Zotero.
   */
  async createMergedZoteroNote(
    records: SummaryRecord[],
    title = "Notes-Plus 汇总独立笔记",
  ): Promise<any> {
    if (!records.length) throw new Error("未选择任何笔记");
    const cleanTitle = title.trim() || "Notes-Plus 汇总独立笔记";
    const libraryID = records[0].libraryID || Zotero.Libraries.userLibraryID;

    // 1. Create and persist the standalone note first so note.id is available for embedded image attachments
    const note = new Zotero.Item("note");
    note.libraryID = libraryID;
    note.setNote(wrapZoteroNoteHtml(`<h1>${escapeHtml(cleanTitle)}</h1>`));
    const allTags = [...new Set(records.flatMap((r) => r.tags))];
    if (allTags.length) {
      note.setTags(allTags.map((tag) => ({ tag })));
    }
    await note.saveTx();

    // 2. Build full HTML and import all images / Mermaid SVGs as native Zotero embedded images
    const rawHtml = buildZoteroMergedNoteHtml(records, cleanTitle);
    const resolvedHtml = await this.embedImagesInNoteHtml(Number(note.id), rawHtml);
    note.setNote(resolvedHtml);
    await note.saveTx();
    return note;
  }

  /**
   * Archives/syncs records grouped by their matched Zotero `parentItemID` into a child note
   * under each corresponding literature item (reusing/updating an existing Notes-Plus child note
   * if already present so repeated syncs stay idempotent).
   */
  async syncRecordsToParentChildNotes(
    records: SummaryRecord[],
  ): Promise<{ created: number; updated: number; skippedPapers: number; skippedRecords: number }> {
    const grouped = new Map<number, SummaryRecord[]>();
    let skippedRecords = 0;

    for (const r of records) {
      if (!r.parentItemID) {
        skippedRecords += 1;
        continue;
      }
      const list = grouped.get(r.parentItemID) || [];
      list.push(r);
      grouped.set(r.parentItemID, list);
    }

    let created = 0;
    let updated = 0;
    let skippedPapers = 0;

    for (const [parentItemID, group] of grouped.entries()) {
      const parent = Zotero.Items.get(parentItemID);
      if (!parent || parent.deleted || parent.isEditable?.() === false) {
        skippedPapers += 1;
        continue;
      }
      const allEasyRead = group.every((r) => r.format === "EASYREAD");
      const marker = allEasyRead
        ? "data-notes-plus-archive=\"easyread\""
        : "data-notes-plus-archive=\"summary\"";
      const noteTitle = allEasyRead
        ? `EasyRead 笔记汇总 · ${group[0].parentTitle}`
        : `Notes-Plus 笔记汇总 · ${group[0].parentTitle}`;

      // Look for existing archive child note under this parent item
      let existingNote: any = null;
      try {
        const childNoteIDs: number[] = parent.getNotes?.(false) || [];
        for (const nid of childNoteIDs) {
          const cand = Zotero.Items.get(nid);
          if (!cand || cand.deleted || cand.isEditable?.() === false) continue;
          const html = String(cand.getNote?.() || "");
          if (html.includes(marker)) {
            existingNote = cand;
            break;
          }
        }
      } catch {
        existingNote = null;
      }

      const rawHtml = buildZoteroMergedNoteHtml(group, noteTitle).replace(
        "<div data-schema-version=\"9\">",
        `<div data-schema-version="9" ${marker}>`,
      );
      const allTags = [
        ...new Set([
          ...group.flatMap((r) => r.tags),
          allEasyRead ? "EasyRead汇总" : "NotesPlus汇总",
        ]),
      ];

      if (existingNote) {
        const resolvedHtml = await this.embedImagesInNoteHtml(Number(existingNote.id), rawHtml);
        existingNote.setNote(resolvedHtml);
        existingNote.setTags(allTags.map((tag) => ({ tag })));
        await existingNote.saveTx();
        updated += 1;
      } else {
        const note = new Zotero.Item("note");
        note.libraryID = parent.libraryID || Zotero.Libraries.userLibraryID;
        note.parentID = parent.id;
        note.setNote(wrapZoteroNoteHtml(`<h1>${escapeHtml(noteTitle)}</h1>`));
        if (allTags.length) {
          note.setTags(allTags.map((tag) => ({ tag })));
        }
        await note.saveTx();
        const resolvedHtml = await this.embedImagesInNoteHtml(Number(note.id), rawHtml);
        note.setNote(resolvedHtml);
        await note.saveTx();
        created += 1;
      }
    }

    return { created, updated, skippedPapers, skippedRecords };
  }

  /**
   * Lists ONLY writable Zotero STANDALONE notes (`parentItemID IS NULL`),
   * including a snippet preview of each note's existing content and collection names.
   */
  async listStandaloneZoteroNotes(libraryID?: number): Promise<
    Array<{
      itemID: number;
      key: string;
      title: string;
      preview: string;
      collections: string[];
      dateModified: number;
    }>
  > {
    const libID = libraryID ?? Zotero.Libraries?.userLibraryID ?? 1;
    const noteIDSet = new Set<number>();

    if (typeof Zotero.DB?.columnQueryAsync === "function") {
      const sql = `
        SELECT n.itemID
        FROM itemNotes n
        JOIN items i ON n.itemID = i.itemID
        LEFT JOIN deletedItems d ON i.itemID = d.itemID
        WHERE i.libraryID = ?
          AND d.itemID IS NULL
          AND n.parentItemID IS NULL
      `;
      const rows: number[] = (await Zotero.DB.columnQueryAsync(sql, [libID])) || [];
      for (const id of rows) noteIDSet.add(Number(id));
    }

    // Fallback/supplement via Zotero.Items.getAll in case a note was just created in memory
    if (!noteIDSet.size && typeof Zotero.Items?.getAll === "function") {
      try {
        const all = (await Zotero.Items.getAll(libID, true, false)) || [];
        for (const item of all) {
          if (item?.isNote?.() && !item.deleted && !item.parentID) {
            noteIDSet.add(Number(item.id));
          }
        }
      } catch {
        // ignore
      }
    }

    if (!noteIDSet.size) return [];

    // Build collection ID -> name map
    const colNameMap = new Map<number, string>();
    try {
      const cols = Zotero.Collections.getByLibrary(libID, true) || [];
      for (const c of cols) colNameMap.set(Number(c.id), String(c.name));
    } catch {
      // ignore
    }

    const items: any[] = (await Zotero.Items.getAsync([...noteIDSet])) || [];
    const list: Array<{
      itemID: number;
      key: string;
      title: string;
      preview: string;
      collections: string[];
      dateModified: number;
    }> = [];

    for (const item of items) {
      if (!item || item.deleted || item.parentID || item.isEditable?.() === false) continue;
      const rawHtml = String(item.getNote?.() || "");
      const plain = stripHtmlToPlainText(rawHtml);
      const lines = plain
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const title =
        String(item.getNoteTitle?.() || "").trim() ||
        lines[0]?.slice(0, 80) ||
        "未命名独立笔记";
      const bodyLines = lines[0] === title ? lines.slice(1) : lines;
      const preview = bodyLines.join(" · ").slice(0, 120);
      const collections: string[] = [];
      try {
        for (const cid of item.getCollections?.() || []) {
          const name = colNameMap.get(Number(cid));
          if (name) collections.push(name);
        }
      } catch {
        // ignore
      }
      list.push({
        itemID: Number(item.id),
        key: String(item.key),
        title,
        preview,
        collections,
        dateModified: parseTimestamp(item.dateModified),
      });
    }
    list.sort((a, b) => b.dateModified - a.dateModified || a.title.localeCompare(b.title));
    return list;
  }

  /**
   * Appends formatted records cleanly INSIDE a target Zotero standalone note's HTML wrapper,
   * importing all images & Mermaid SVGs as native Zotero embedded images.
   */
  async appendRecordsToZoteroNote(
    noteItemID: number,
    records: SummaryRecord[],
  ): Promise<boolean> {
    if (!records.length) return false;
    const note = Zotero.Items.get(noteItemID);
    if (!note?.isNote?.() || note.parentID || note.isEditable?.() === false) return false;
    const existingHtml = String(note.getNote?.() || "");
    const rawFragment = buildZoteroAppendEntryHtml(records);
    const resolvedFragment = await this.embedImagesInNoteHtml(Number(note.id), rawFragment);
    const nextHtml = insertHtmlIntoZoteroNote(existingHtml, resolvedFragment);
    note.setNote(nextHtml);
    await note.saveTx();
    return true;
  }

  /**
   * Converts area-screenshot paths, Markdown `<img src="...">`, and Mermaid `<svg>` blocks
   * into native Zotero embedded image attachments (`<img data-attachment-key="...">`)
   * so they render reliably inside Zotero's ProseMirror note editor.
   */
  private async embedImagesInNoteHtml(noteItemID: number, html: string): Promise<string> {
    if (typeof Zotero?.Attachments?.importEmbeddedImage !== "function") {
      return html;
    }

    let out = html;

    // 1. Area screenshot annotations: <img data-np-image-path="..." alt="..."/>
    const localImgMatches = [
      ...out.matchAll(/<img\b[^>]*\bdata-np-image-path="([^"]+)"[^>]*>/gi),
    ];
    for (const match of localImgMatches) {
      const fullTag = match[0];
      const rawPath = this.decodeHtmlEntities(match[1]);
      const blob = await this.loadBlobFromSource(rawPath);
      if (!blob) continue;
      try {
        const att = await Zotero.Attachments.importEmbeddedImage({
          blob,
          parentItemID: noteItemID,
        });
        if (att?.key) {
          out = out.replace(
            fullTag,
            `<img data-attachment-key="${att.key}" alt="区域截图"/>`,
          );
        }
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }

    // 2. Markdown images: <img class="np-md-img" src="..." .../>
    const mdImgMatches = [
      ...out.matchAll(/<img\b[^>]*\bclass="[^"]*\bnp-md-img\b[^"]*"[^>]*\bsrc="([^"]+)"[^>]*>/gi),
    ];
    for (const match of mdImgMatches) {
      const fullTag = match[0];
      const src = this.decodeHtmlEntities(match[1]);
      const blob = await this.loadBlobFromSource(src);
      if (!blob) continue;
      try {
        const att = await Zotero.Attachments.importEmbeddedImage({
          blob,
          parentItemID: noteItemID,
        });
        if (att?.key) {
          out = out.replace(
            fullTag,
            `<img data-attachment-key="${att.key}" alt=""/>`,
          );
        }
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }

    // 3. Mermaid SVG blocks: replace .np-mermaid-wrap with embedded SVG image so Zotero note displays diagram
    const mermaidMatches = [
      ...out.matchAll(
        /<div class="np-mermaid-wrap">[\s\S]*?(<svg class="np-mermaid-svg"[\s\S]*?<\/svg>)[\s\S]*?<\/div><pre class="np-mermaid-source" hidden><code>[\s\S]*?<\/code><\/pre><\/div>/gi,
      ),
    ];
    for (const match of mermaidMatches) {
      const fullBlock = match[0];
      const svgMarkup = match[1].replace(/currentColor/g, "#1f2937");
      try {
        const blob = new Blob([svgMarkup], { type: "image/svg+xml" });
        const att = await Zotero.Attachments.importEmbeddedImage({
          blob,
          parentItemID: noteItemID,
        });
        if (att?.key) {
          out = out.replace(
            fullBlock,
            `<p><img data-attachment-key="${att.key}" alt="Mermaid 图表"/></p>`,
          );
        }
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }

    return out;
  }

  private decodeHtmlEntities(str: string): string {
    return str
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  private mimeFromPath(pathStr: string): string {
    const clean = pathStr.split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
    if (clean.endsWith(".gif")) return "image/gif";
    if (clean.endsWith(".webp")) return "image/webp";
    if (clean.endsWith(".svg")) return "image/svg+xml";
    if (clean.endsWith(".bmp")) return "image/bmp";
    if (clean.endsWith(".avif")) return "image/avif";
    return "image/png";
  }

  private async loadBlobFromSource(src: string): Promise<Blob | null> {
    const trimmed = src.trim();
    if (!trimmed) return null;

    try {
      // Data URI
      const dataMatch = trimmed.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (dataMatch) {
        const bin = atob(dataMatch[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: dataMatch[1].toLowerCase() });
      }

      // HTTP(S) URL
      if (/^https?:\/\//i.test(trimmed)) {
        const resp = await fetch(trimmed);
        if (!resp.ok) return null;
        const buf = await resp.arrayBuffer();
        const headerType = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        const mime = headerType.startsWith("image/") ? headerType : this.mimeFromPath(trimmed);
        return new Blob([buf], { type: mime });
      }

      // Local file path or file:// URL
      let fsPath = trimmed;
      if (fsPath.startsWith("file://")) {
        fsPath = decodeURI(fsPath.replace(/^file:\/\//i, ""));
      }
      if (typeof IOUtils?.read === "function") {
        const bytes: Uint8Array = await IOUtils.read(fsPath);
        if (bytes?.byteLength) {
          return new Blob([bytes as unknown as BlobPart], { type: this.mimeFromPath(fsPath) });
        }
      }
    } catch (err) {
      Zotero?.logError?.(err);
    }
    return null;
  }

  async trashItem(itemID: number): Promise<boolean> {
    try {
      await Zotero.Items.trashTx([itemID]);
      return true;
    } catch (error) {
      Zotero?.logError?.(error);
      return false;
    }
  }

  async openRecord(record: SummaryRecord): Promise<void> {
    if (record.easyreadUrl) {
      Zotero.launchURL?.(record.easyreadUrl);
      return;
    }
    if (record.annotationType === "log") {
      if (record.parentItemID) {
        const note = Zotero.Items.get(record.parentItemID);
        if (note && !note.deleted) {
          const pane = Zotero.getActiveZoteroPane?.();
          await pane?.selectItem?.(record.parentItemID);
          return;
        }
      }
      if (record.obsidianLogPath) {
        Zotero.launchURL?.(`obsidian://open?path=${encodeURIComponent(record.obsidianLogPath)}`);
      }
      return;
    }
    if (record.annotationType === "zotero-note") {
      const pane = Zotero.getActiveZoteroPane?.();
      await pane?.selectItem?.(record.itemID);
      return;
    }
    if (record.attachmentID) {
      await Zotero.Reader.open(record.attachmentID, {
        annotationKey: record.key,
        pageLabel: record.pageLabel || undefined,
      });
    }
  }
}

export function copyTextToClipboard(text: string): boolean {
  try {
    const classes = typeof Components !== "undefined" ? Components.classes : Cc;
    const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
    const helper = classes["@mozilla.org/widget/clipboardhelper;1"].getService(
      interfaces.nsIClipboardHelper,
    );
    helper.copyString(text);
    return true;
  } catch {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }
}
