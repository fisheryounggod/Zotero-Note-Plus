/**
 * Persistent storage, revision history, and local `.md` / Obsidian mirroring
 * for Living Paper Memory Cards (`<ZoteroDataDir>/notes-plus-memory.json`).
 */

import { getRawPref } from "../core/prefs";
import {
  applyFacetUpdate,
  clearFacetFromCard,
  createEmptyMemoryCard,
  injectMemoryBlockIntoMarkdown,
  MemoryCardMetaInput,
  MemoryFacetProposal,
  MemoryUpdateSource,
  PaperMemoryCard,
  PaperMemoryRevision,
  restoreFacetRevision,
} from "../core/paper-memory";
import { normalizeFsPathForCompare } from "../core/md-template";
import type { MdNotesStore } from "./md-notes-store";

const MEMORY_STORE_FILENAME = "notes-plus-memory.json";

interface PersistedMemoryFile {
  version: number;
  cards: Record<string, PaperMemoryCard>;
}

export type MemoryChangeListener = (paperKey: string, card: PaperMemoryCard) => void;

function extractCitekey(item: any): string {
  try {
    const direct = String(item?.getField?.("citationKey") || "").trim();
    if (direct) return direct;
  } catch {
    // ignore
  }
  try {
    const extra = String(item?.getField?.("extra") || "");
    const m = extra.match(/^\s*Citation Key:\s*(.+?)\s*$/im);
    if (m?.[1]?.trim()) return m[1].trim();
  } catch {
    // ignore
  }
  return "";
}

function buildPdfOpenBaseLink(regularItem: any): string | undefined {
  try {
    const attIDs: number[] = regularItem?.getAttachments?.(false) || [];
    for (const id of attIDs) {
      const att = Zotero.Items.get(id);
      if (!att || att.deleted) continue;
      const mime = String(att.attachmentContentType || "").toLowerCase();
      if (mime === "application/pdf" || att.isPDFAttachment?.()) {
        const lib = Zotero.Libraries?.get?.(att.libraryID);
        if (lib && lib.libraryType === "group" && lib.groupID) {
          return `zotero://open-pdf/groups/${lib.groupID}/items/${att.key}`;
        }
        return `zotero://open-pdf/library/items/${att.key}`;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

export class PaperMemoryStore {
  private cardsCache: Record<string, PaperMemoryCard> | null = null;
  private loadingPromise: Promise<Record<string, PaperMemoryCard>> | null = null;
  private readonly listeners = new Set<MemoryChangeListener>();

  constructor(
    private readonly mdStore: MdNotesStore,
    private readonly onMdFileUpdated?: (mdPath: string) => void,
  ) {}

  onChange(listener: MemoryChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(paperKey: string, card: PaperMemoryCard): void {
    for (const listener of this.listeners) {
      try {
        listener(paperKey, card);
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }
  }

  private getStorePath(): string {
    const dataDir = String(Zotero.DataDirectory?.dir || "");
    if (!dataDir) return "";
    return PathUtils.join(dataDir, MEMORY_STORE_FILENAME);
  }

  resolveRegularItem(itemOrId: any): any | null {
    return this.mdStore.resolveRegularItem(itemOrId);
  }

  getItemMeta(itemOrId: any): MemoryCardMetaInput | null {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular || regular.isNote?.() || regular.isAnnotation?.()) return null;
    const libraryID = Number(regular.libraryID || Zotero.Libraries?.userLibraryID || 1);
    const itemKey = String(regular.key || "").trim();
    if (!itemKey) return null;

    let doi = "";
    try {
      doi = String(regular.getField?.("DOI") || "").trim();
    } catch {
      doi = "";
    }
    let title = "";
    try {
      title = String(regular.getDisplayTitle?.() || regular.getField?.("title") || "").trim();
    } catch {
      title = "";
    }

    return {
      paperKey: `${libraryID}:${itemKey}`,
      itemKey,
      libraryID,
      doi: doi || undefined,
      citekey: extractCitekey(regular) || undefined,
      title: title || "未命名文献",
    };
  }

  private async loadAll(): Promise<Record<string, PaperMemoryCard>> {
    if (this.cardsCache) return this.cardsCache;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      const storePath = this.getStorePath();
      if (!storePath) {
        this.cardsCache = {};
        return this.cardsCache;
      }
      try {
        if (!(await IOUtils.exists(storePath))) {
          this.cardsCache = {};
          return this.cardsCache;
        }
        const raw = String(await IOUtils.readUTF8(storePath));
        const parsed = JSON.parse(raw) as PersistedMemoryFile;
        const rawCards =
          parsed && typeof parsed === "object" && parsed.cards && typeof parsed.cards === "object"
            ? parsed.cards
            : {};
        this.cardsCache = { ...rawCards };
      } catch (err) {
        Zotero?.logError?.(err);
        this.cardsCache = {};
      } finally {
        this.loadingPromise = null;
      }
      return this.cardsCache;
    })();

    return this.loadingPromise;
  }

  private async saveAll(): Promise<boolean> {
    const storePath = this.getStorePath();
    if (!storePath || !this.cardsCache) return false;
    try {
      const payload: PersistedMemoryFile = {
        version: 1,
        cards: this.cardsCache,
      };
      await IOUtils.writeUTF8(storePath, JSON.stringify(payload, null, 2));
      return true;
    } catch (err) {
      Zotero?.logError?.(err);
      return false;
    }
  }

  private findCardInCache(
    cards: Record<string, PaperMemoryCard>,
    meta: MemoryCardMetaInput,
  ): PaperMemoryCard | null {
    if (cards[meta.paperKey]) return cards[meta.paperKey];
    const byKey = Object.values(cards).find((c) => c.itemKey === meta.itemKey);
    if (byKey) return byKey;
    if (meta.doi) {
      const normDoi = meta.doi.toLowerCase();
      const byDoi = Object.values(cards).find(
        (c) => c.doi && c.doi.toLowerCase() === normDoi,
      );
      if (byDoi) return byDoi;
    }
    return null;
  }

  async getCardForItem(itemOrId: any): Promise<PaperMemoryCard | null> {
    const meta = this.getItemMeta(itemOrId);
    if (!meta) return null;
    const cards = await this.loadAll();
    const found = this.findCardInCache(cards, meta);
    if (!found) return null;
    return {
      ...found,
      title: meta.title || found.title,
      citekey: meta.citekey || found.citekey,
      doi: meta.doi || found.doi,
    };
  }

  async getOrCreateCardForItem(itemOrId: any): Promise<PaperMemoryCard | null> {
    const meta = this.getItemMeta(itemOrId);
    if (!meta) return null;
    const cards = await this.loadAll();
    const existing = this.findCardInCache(cards, meta);
    if (existing) {
      return {
        ...existing,
        paperKey: meta.paperKey,
        itemKey: meta.itemKey,
        libraryID: meta.libraryID,
        title: meta.title || existing.title,
        citekey: meta.citekey || existing.citekey,
        doi: meta.doi || existing.doi,
      };
    }
    return createEmptyMemoryCard(meta);
  }

  async getAllMemoryPaperKeys(): Promise<Set<string>> {
    const cards = await this.loadAll();
    const keys = new Set<string>();
    for (const card of Object.values(cards)) {
      const hasContent = Object.values(card?.facets || {}).some((f) => f?.content?.trim());
      if (hasContent && card.itemKey) {
        keys.add(card.itemKey);
      }
    }
    return keys;
  }

  async refineFacet(
    itemOrId: any,
    input: {
      facet: string;
      label?: string;
      content: string;
      source: MemoryUpdateSource;
      note?: string;
    },
  ): Promise<{ card: PaperMemoryCard; changed: boolean; revision: number; mirroredPaths: string[] }> {
    const base = await this.getOrCreateCardForItem(itemOrId);
    if (!base) {
      throw new Error("未找到有效的 Zotero 文献条目");
    }
    const res = applyFacetUpdate(base, input);
    if (!res.changed) {
      return { ...res, mirroredPaths: [] };
    }
    const cards = await this.loadAll();
    cards[res.card.paperKey] = res.card;
    await this.saveAll();

    const mirroredPaths = await this.mirrorToLinkedMarkdownIfEnabled(itemOrId, res.card);
    this.emitChange(res.card.paperKey, res.card);
    return { ...res, mirroredPaths };
  }

  async refineFacetsBatch(
    itemOrId: any,
    proposals: readonly Pick<MemoryFacetProposal, "facet" | "label" | "content" | "reason">[],
    source: MemoryUpdateSource = "ai_refine",
  ): Promise<{ card: PaperMemoryCard; updatedFacets: string[]; mirroredPaths: string[] }> {
    let card = await this.getOrCreateCardForItem(itemOrId);
    if (!card) {
      throw new Error("未找到有效的 Zotero 文献条目");
    }
    const updatedFacets: string[] = [];
    for (const prop of proposals) {
      const res = applyFacetUpdate(card, {
        facet: prop.facet,
        label: prop.label,
        content: prop.content,
        source,
        note: prop.reason,
      });
      if (res.changed) {
        card = res.card;
        updatedFacets.push(prop.facet);
      }
    }
    if (!updatedFacets.length) {
      return { card, updatedFacets, mirroredPaths: [] };
    }
    const cards = await this.loadAll();
    cards[card.paperKey] = card;
    await this.saveAll();

    const mirroredPaths = await this.mirrorToLinkedMarkdownIfEnabled(itemOrId, card);
    this.emitChange(card.paperKey, card);
    return { card, updatedFacets, mirroredPaths };
  }

  async clearFacet(
    itemOrId: any,
    facet: string,
  ): Promise<{ card: PaperMemoryCard; changed: boolean }> {
    const base = await this.getCardForItem(itemOrId);
    if (!base) {
      throw new Error("该文献尚无研究记忆");
    }
    const res = clearFacetFromCard(base, facet);
    if (!res.changed) return res;

    const cards = await this.loadAll();
    cards[res.card.paperKey] = res.card;
    await this.saveAll();

    await this.mirrorToLinkedMarkdownIfEnabled(itemOrId, res.card);
    this.emitChange(res.card.paperKey, res.card);
    return res;
  }

  async restoreRevision(
    itemOrId: any,
    facet: string,
    revision: number,
  ): Promise<{ card: PaperMemoryCard; changed: boolean; revision: number }> {
    const base = await this.getCardForItem(itemOrId);
    if (!base) {
      throw new Error("该文献尚无研究记忆");
    }
    const res = restoreFacetRevision(base, facet, revision);
    if (!res.changed) return res;

    const cards = await this.loadAll();
    cards[res.card.paperKey] = res.card;
    await this.saveAll();

    await this.mirrorToLinkedMarkdownIfEnabled(itemOrId, res.card);
    this.emitChange(res.card.paperKey, res.card);
    return res;
  }

  async listFacetHistory(
    itemOrId: any,
    facet: string,
  ): Promise<PaperMemoryRevision[]> {
    const card = await this.getCardForItem(itemOrId);
    if (!card) return [];
    return card.history[facet] ?? [];
  }

  /**
   * Mirrors the controlled Living Memory callout block into existing linked `.md` notes
   * (or an existing file at the item's default SideMark template path), without ever
   * creating new files unasked unless `syncCardToMarkdown` is explicitly invoked.
   */
  async mirrorToLinkedMarkdownIfEnabled(
    itemOrId: any,
    cardOverride?: PaperMemoryCard,
  ): Promise<string[]> {
    const enabled = Boolean(getRawPref("memory.autoMirrorToMd", true));
    if (!enabled) return [];
    return this.syncCardToMarkdown(itemOrId, { createIfMissing: false, cardOverride });
  }

  async syncCardToMarkdown(
    itemOrId: any,
    options: { createIfMissing?: boolean; cardOverride?: PaperMemoryCard } = {},
  ): Promise<string[]> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) return [];
    const card = options.cardOverride ?? (await this.getCardForItem(regular));
    if (!card) return [];

    const pdfOpenBaseLink = buildPdfOpenBaseLink(regular);
    const candidatePaths: string[] = [];
    const seenNorm = new Set<string>();

    const pushPath = (p: string) => {
      if (!p) return;
      const norm = normalizeFsPathForCompare(p);
      if (seenNorm.has(norm)) return;
      seenNorm.add(norm);
      candidatePaths.push(p);
    };

    try {
      const linked = await this.mdStore.listItemMarkdownNotes(regular);
      for (const n of linked) {
        if (n.exists) pushPath(n.path);
      }
      const defaultTarget = await this.mdStore.getDefaultNoteTargetForItem(regular);
      if (defaultTarget?.exists) {
        pushPath(defaultTarget.path);
      } else if (options.createIfMissing && defaultTarget && linked.length === 0) {
        const created = await this.mdStore.ensureDefaultTemplateNoteForItem(regular);
        if (created?.path) pushPath(created.path);
      }
    } catch (err) {
      Zotero?.logError?.(err);
    }

    const updatedPaths: string[] = [];
    for (const filePath of candidatePaths) {
      try {
        const raw = await this.mdStore.readMarkdownFile(filePath);
        const next = injectMemoryBlockIntoMarkdown(raw, card, { pdfOpenBaseLink });
        if (next !== raw) {
          await this.mdStore.writeMarkdownFile(filePath, next);
          updatedPaths.push(filePath);
          this.onMdFileUpdated?.(filePath);
        }
      } catch (err) {
        Zotero?.logError?.(err);
      }
    }
    return updatedPaths;
  }

  /**
   * Opens the PDF attachment of `regularItem` at `page` (1-based) inside Zotero Reader.
   */
  async openPdfAtPage(itemOrId: any, page: string | number): Promise<boolean> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) return false;
    const pageNum = Number(page);
    try {
      const attIDs: number[] = regular.getAttachments?.(false) || [];
      for (const id of attIDs) {
        const att = Zotero.Items.get(id);
        if (!att || att.deleted) continue;
        const mime = String(att.attachmentContentType || "").toLowerCase();
        if (mime === "application/pdf" || att.isPDFAttachment?.()) {
          const location =
            Number.isFinite(pageNum) && pageNum > 0
              ? { pageIndex: Math.max(0, Math.round(pageNum) - 1), pageLabel: String(page) }
              : undefined;
          await Zotero.Reader.open(att.id, location, { openInWindow: false });
          return true;
        }
      }
    } catch (err) {
      Zotero?.logError?.(err);
    }
    return false;
  }
}
