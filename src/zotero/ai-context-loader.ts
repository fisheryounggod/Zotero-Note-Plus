/**
 * Zotero runtime context extractor for multi-selected items & attachments:
 * - Supports multi-selecting regular literature items, PDF attachments, Markdown files, or notes
 * - Also falls back to the currently open PDF/EPUB Reader tab's item when invoked while reading
 * - Automatically detects and loads EasyRead translated documents (`~/EasyRead/library/<sha12>/paper.json`)
 *   via PDF SHA-256 fingerprint, with seamless fallback to Zotero PDF full-text cache, linked `.md` notes,
 *   child notes, and bibliographic metadata + abstract.
 */

import {
  AiPaperContextItem,
  AiPaperSourceKind,
  extractTextFromEasyReadPaperJson,
} from "../core/ai-paper-context";
import { countPopulatedFacets, formatMemoryCardForAiContext } from "../core/paper-memory";
import { stripHtmlToPlainText } from "../core/markdown";
import { getRawPref } from "../core/prefs";
import type { PaperMemoryStore } from "./paper-memory-store";

export type AiContextLoadMode = "auto" | "metadata";

function safeGetField(item: any, field: string): string {
  if (!item || typeof item.getField !== "function") return "";
  try {
    return String(item.getField(field, false, true) || "").trim();
  } catch {
    return "";
  }
}

function extractAuthors(item: any): string {
  try {
    const creators: any[] = item?.getCreators?.() || [];
    return creators
      .map((c) =>
        [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || String(c.name || "").trim(),
      )
      .filter(Boolean)
      .join(", ");
  } catch {
    return "";
  }
}

function extractYear(rawDate: string): string {
  const m = String(rawDate || "").match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return m ? m[1] : "";
}

function extractTags(item: any): string[] {
  try {
    return (item?.getTags?.() || [])
      .map((t: any) => String(typeof t === "string" ? t : t?.tag || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function getEasyReadHomeDir(): string {
  try {
    const npCustom = String(getRawPref("summary.easyReadHome", "") || "").trim();
    if (npCustom) return npCustom.replace(/[\\/]+$/, "");
  } catch {
    // ignore
  }
  try {
    const custom = String(
      Zotero?.Prefs?.get?.("extensions.zotero.zoteroeasyread.easyreadHome", true) || "",
    ).trim();
    if (custom) return custom.replace(/[\\/]+$/, "");
  } catch {
    // ignore
  }
  try {
    const env = (typeof Components !== "undefined" ? Components.classes : Cc)?.[
      "@mozilla.org/process/environment;1"
    ]?.getService?.((typeof Components !== "undefined" ? Components.interfaces : Ci)?.nsIEnvironment);
    const home = String(env?.get?.("HOME") || env?.get?.("USERPROFILE") || "").trim();
    if (home) return PathUtils.join(home, "EasyRead");
  } catch {
    // ignore
  }
  return "";
}

async function computeFileSha256Prefix12(filePath: string): Promise<string | null> {
  try {
    if (!(await IOUtils.exists(filePath))) return null;
    const bytes: Uint8Array = await IOUtils.read(filePath);
    if (!bytes || bytes.length === 0) return null;

    const win = Zotero?.getMainWindow?.() as any;
    const subtle = win?.crypto?.subtle || globalThis.crypto?.subtle;
    if (!subtle?.digest) return null;
    const digestBuf: ArrayBuffer = await subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return hex.slice(0, 12);
  } catch {
    return null;
  }
}

async function tryLoadEasyReadTranslation(
  pdfPath: string,
  maxChars = 18000,
): Promise<{ text: string; titleZh?: string } | null> {
  const easyReadHome = getEasyReadHomeDir();
  if (!easyReadHome || !pdfPath) return null;

  const sha12 = await computeFileSha256Prefix12(pdfPath);
  if (!sha12) return null;

  const paperJsonPath = PathUtils.join(easyReadHome, "library", sha12, "paper.json");
  try {
    if (!(await IOUtils.exists(paperJsonPath))) return null;
    const raw = String(await IOUtils.readUTF8(paperJsonPath));
    const parsed = extractTextFromEasyReadPaperJson(raw, maxChars);
    if (!parsed || !parsed.text.trim()) return null;
    return {
      text: parsed.text,
      titleZh: parsed.titleZh || undefined,
    };
  } catch {
    return null;
  }
}

async function tryLoadZoteroPdfFulltext(attachment: any, maxChars = 18000): Promise<string> {
  if (!attachment?.id) return "";
  try {
    if (typeof (Zotero as any).Fulltext?.getItemContent === "function") {
      const res = await (Zotero as any).Fulltext.getItemContent(attachment.id);
      const text = typeof res === "string" ? res : String(res?.content || "");
      if (text.trim()) return text.trim().slice(0, maxChars);
    }
  } catch {
    // fallback to cache file
  }

  try {
    const filePath = String(
      (await attachment.getFilePathAsync?.()) || attachment.getFilePath?.() || "",
    );
    if (filePath) {
      const dir = PathUtils.parent(filePath);
      if (dir) {
        const cachePath = PathUtils.join(dir, ".zotero-ft-cache");
        if (await IOUtils.exists(cachePath)) {
          const text = String(await IOUtils.readUTF8(cachePath)).trim();
          if (text) return text.slice(0, maxChars);
        }
      }
    }
  } catch {
    // ignore
  }

  return "";
}

function isPdfAttachment(att: any, path?: string): boolean {
  if (!att?.isAttachment?.()) return false;
  const mime = String(att.attachmentContentType || "").toLowerCase();
  const p = String(path || "");
  return mime === "application/pdf" || /\.pdf$/i.test(p);
}

function isTextOrMdAttachment(att: any, path?: string): boolean {
  if (!att?.isAttachment?.()) return false;
  const mime = String(att.attachmentContentType || "").toLowerCase();
  const p = String(path || "");
  return (
    /\.(?:md|markdown|txt|html?|json)$/i.test(p) ||
    mime.includes("markdown") ||
    mime === "text/plain" ||
    mime === "text/html"
  );
}

async function resolveAttachmentPath(att: any): Promise<string> {
  try {
    return String((await att?.getFilePathAsync?.()) || att?.getFilePath?.() || "").trim();
  } catch {
    return "";
  }
}

async function buildContextFromAttachment(
  att: any,
  parent: any | null,
  mode: AiContextLoadMode,
): Promise<AiPaperContextItem> {
  const metaHost = parent || att;
  const baseTitle =
    String(metaHost?.getDisplayTitle?.() || safeGetField(metaHost, "title") || "未命名附件").trim();
  const attPath = await resolveAttachmentPath(att);

  let sourceKind: AiPaperSourceKind = "metadata";
  let sourceLabel = "附件信息";
  let extractedText = "";
  let title = baseTitle;

  if (mode !== "metadata") {
    if (isPdfAttachment(att, attPath)) {
      // 1. Prefer EasyRead translated document if matched by PDF SHA-256
      if (attPath) {
        const easyRead = await tryLoadEasyReadTranslation(attPath);
        if (easyRead) {
          sourceKind = "easyread";
          sourceLabel = "EasyRead 译文";
          extractedText = easyRead.text;
          if (easyRead.titleZh && !baseTitle.includes(easyRead.titleZh)) {
            title = `${baseTitle} / ${easyRead.titleZh}`;
          }
        }
      }
      // 2. Fallback to Zotero PDF full-text index
      if (!extractedText) {
        const pdfText = await tryLoadZoteroPdfFulltext(att);
        if (pdfText) {
          sourceKind = "pdf";
          sourceLabel = "PDF 全文";
          extractedText = pdfText;
        }
      }
    } else if (attPath && isTextOrMdAttachment(att, attPath)) {
      try {
        if (await IOUtils.exists(attPath)) {
          const raw = String(await IOUtils.readUTF8(attPath));
          extractedText = /\.html?$/i.test(attPath)
            ? stripHtmlToPlainText(raw)
            : raw.trim();
          sourceKind = "markdown";
          sourceLabel = /\.md$/i.test(attPath) ? "Markdown 文档" : "文本文档";
        }
      } catch {
        // ignore
      }
    }
  }

  return {
    uid: `att:${att.id}`,
    itemID: Number(att.id),
    regularItemID: Number(metaHost?.id || att.id),
    regularItemKey: String(metaHost?.key || att.key || ""),
    title,
    authors: extractAuthors(metaHost),
    year: extractYear(safeGetField(metaHost, "date")),
    publication: safeGetField(metaHost, "publicationTitle") || safeGetField(metaHost, "bookTitle"),
    doi: safeGetField(metaHost, "DOI"),
    abstract: safeGetField(metaHost, "abstractNote"),
    tags: extractTags(metaHost),
    sourceKind,
    sourceLabel,
    extractedText,
  };
}

async function buildContextFromRegularItem(
  item: any,
  mode: AiContextLoadMode,
): Promise<AiPaperContextItem> {
  const baseTitle =
    String(item?.getDisplayTitle?.() || safeGetField(item, "title") || "未命名文献").trim();
  let title = baseTitle;
  let sourceKind: AiPaperSourceKind = "metadata";
  let sourceLabel = "条目元数据";
  let extractedText = "";

  if (mode !== "metadata") {
    const attIDs: number[] = item?.getAttachments?.(false) || [];
    const attachments = attIDs.map((id) => Zotero.Items.get(id)).filter((a) => a && !a.deleted);

    // 1. Check PDF attachments: prefer EasyRead translation first, then Zotero PDF fulltext
    for (const att of attachments) {
      const attPath = await resolveAttachmentPath(att);
      if (!isPdfAttachment(att, attPath)) continue;
      if (attPath) {
        const easyRead = await tryLoadEasyReadTranslation(attPath);
        if (easyRead) {
          sourceKind = "easyread";
          sourceLabel = "EasyRead 译文";
          extractedText = easyRead.text;
          if (easyRead.titleZh && !baseTitle.includes(easyRead.titleZh)) {
            title = `${baseTitle} / ${easyRead.titleZh}`;
          }
          break;
        }
      }
    }

    if (!extractedText) {
      for (const att of attachments) {
        const attPath = await resolveAttachmentPath(att);
        if (!isPdfAttachment(att, attPath)) continue;
        const pdfText = await tryLoadZoteroPdfFulltext(att);
        if (pdfText) {
          sourceKind = "pdf";
          sourceLabel = "PDF 全文";
          extractedText = pdfText;
          break;
        }
      }
    }

    // 2. Fallback: check linked Markdown / EasyRead child note if no PDF fulltext
    if (!extractedText) {
      const noteIDs: number[] = item?.getNotes?.(false) || [];
      const noteTexts: string[] = [];
      for (const nid of noteIDs.slice(0, 4)) {
        const n = Zotero.Items.get(nid);
        if (!n || n.deleted) continue;
        const plain = stripHtmlToPlainText(String(n.getNote?.() || "")).trim();
        if (plain) noteTexts.push(plain);
      }
      if (noteTexts.length) {
        sourceKind = "note";
        sourceLabel = "子笔记内容";
        extractedText = noteTexts.join("\n\n---\n\n");
      }
    }
  }

  return {
    uid: `item:${item.id}`,
    itemID: Number(item.id),
    regularItemID: Number(item.id),
    regularItemKey: String(item.key || ""),
    title,
    authors: extractAuthors(item),
    year: extractYear(safeGetField(item, "date")),
    publication: safeGetField(item, "publicationTitle") || safeGetField(item, "bookTitle"),
    doi: safeGetField(item, "DOI"),
    abstract: safeGetField(item, "abstractNote"),
    tags: extractTags(item),
    sourceKind,
    sourceLabel,
    extractedText,
  };
}

export async function loadSingleItemContextForAi(
  itemOrId: any,
  mode: AiContextLoadMode = "auto",
  memoryStore?: PaperMemoryStore,
): Promise<AiPaperContextItem | null> {
  const rawItem = typeof itemOrId === "number" ? Zotero.Items.get(itemOrId) : itemOrId;
  if (!rawItem || rawItem.deleted) return null;
  let ctx: AiPaperContextItem | null = null;
  if (rawItem.isAttachment?.()) {
    const parent = rawItem.parentID ? Zotero.Items.get(rawItem.parentID) : null;
    ctx = await buildContextFromAttachment(rawItem, parent, mode);
  } else if (rawItem.isRegularItem?.()) {
    ctx = await buildContextFromRegularItem(rawItem, mode);
  }
  if (ctx && memoryStore) {
    try {
      const card = await memoryStore.getCardForItem(rawItem);
      const count = countPopulatedFacets(card);
      if (count > 0) {
        ctx.memorySummary = formatMemoryCardForAiContext(card);
        ctx.memoryFacetCount = count;
      }
    } catch {
      // ignore memory enrichment failure
    }
  }
  return ctx;
}

/**
 * Loads currently selected Zotero items / attachments (or the active PDF Reader's document
 * when no library item is selected in the active tab) for AI interpretation.
 */
export async function loadSelectedZoteroItemsForAi(
  preferredWin?: Window | null,
  mode: AiContextLoadMode = "auto",
  memoryStore?: PaperMemoryStore,
): Promise<AiPaperContextItem[]> {
  const win = (preferredWin || Zotero?.getMainWindow?.()) as any;
  const selectedItems: any[] = [];

  // Check if user is actively viewing a Reader tab first
  const selectedTabID = String(win?.Zotero_Tabs?.selectedID || "");
  const activeReader = selectedTabID ? Zotero?.Reader?.getByTabID?.(selectedTabID) : null;
  if (activeReader?.itemID) {
    const att = Zotero.Items.get(Number(activeReader.itemID));
    if (att) selectedItems.push(att);
  }

  // Otherwise (or in main library tab) use currently selected ZoteroPane items (supports multi-select!)
  if (!selectedItems.length) {
    const pane = win?.ZoteroPane || Zotero?.getActiveZoteroPane?.();
    const picked = pane?.getSelectedItems?.() || [];
    for (const item of picked) {
      if (item && !item.deleted) selectedItems.push(item);
    }
  }

  if (!selectedItems.length) return [];

  const results: AiPaperContextItem[] = [];
  const seenUids = new Set<string>();

  for (const item of selectedItems.slice(0, 12)) {
    let ctx: AiPaperContextItem | null = null;
    if (item.isAttachment?.()) {
      const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
      ctx = await buildContextFromAttachment(item, parent, mode);
    } else if (item.isNote?.()) {
      const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
      const plain = stripHtmlToPlainText(String(item.getNote?.() || "")).trim();
      ctx = {
        uid: `note:${item.id}`,
        itemID: Number(item.id),
        regularItemID: parent ? Number(parent.id) : undefined,
        regularItemKey: parent ? String(parent.key || "") : undefined,
        title: String(item.getNoteTitle?.() || parent?.getDisplayTitle?.() || "Zotero 笔记"),
        authors: parent ? extractAuthors(parent) : "",
        year: parent ? extractYear(safeGetField(parent, "date")) : "",
        publication: parent ? safeGetField(parent, "publicationTitle") : "",
        doi: parent ? safeGetField(parent, "DOI") : "",
        abstract: "",
        tags: extractTags(item),
        sourceKind: "note",
        sourceLabel: "Zotero 笔记",
        extractedText: plain,
      };
    } else if (item.isRegularItem?.()) {
      ctx = await buildContextFromRegularItem(item, mode);
    }

    if (ctx && memoryStore) {
      try {
        const memTarget = ctx.regularItemID ? Zotero.Items.get(ctx.regularItemID) : item;
        const card = memTarget ? await memoryStore.getCardForItem(memTarget) : null;
        const count = countPopulatedFacets(card);
        if (count > 0) {
          ctx.memorySummary = formatMemoryCardForAiContext(card);
          ctx.memoryFacetCount = count;
        }
      } catch {
        // ignore memory lookup error
      }
    }

    if (ctx && !seenUids.has(ctx.uid)) {
      seenUids.add(ctx.uid);
      results.push(ctx);
    }
  }

  return results;
}
