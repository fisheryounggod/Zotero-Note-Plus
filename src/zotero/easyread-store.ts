/**
 * Zotero runtime reader for EasyRead (`~/EasyRead/library/<paperId>/`):
 * - Discovers EasyRead home directory (Notes-Plus pref -> Zotero-EasyRead pref -> ~/EasyRead)
 * - Fast in-memory matching against Zotero library items by normalized DOI / title
 *   so EasyRead notes inherit Zotero parent items & collection filtering
 * - Opens EasyRead records directly at their exact paper & paragraph (`easyread://open?...`)
 */

import {
  buildEasyReadDeepLink,
  buildEasyReadWebReaderUrl,
  extractEasyReadPaperMatchHints,
  MatchedZoteroParent,
  normalizeMatchDoi,
  normalizeMatchTitle,
  parseEasyReadPaperToSummaryRecords,
} from "../core/easyread-notes";
import { getRawPref } from "../core/prefs";
import type { SummaryRecord } from "../core/summary-filter";

function safeGetField(item: any, field: string): string {
  if (!item || typeof item.getField !== "function") return "";
  try {
    return String(item.getField(field, false, true) || "").trim();
  } catch {
    return "";
  }
}

function extractItemAuthors(item: any): { authors: string[]; display: string } {
  if (!item || typeof item.getCreators !== "function") {
    return { authors: [], display: "" };
  }
  try {
    const creators: any[] = item.getCreators() || [];
    const names = creators
      .map((c) => {
        if (c.lastName && c.firstName) return `${c.firstName} ${c.lastName}`.trim();
        return String(c.lastName || c.name || c.firstName || "").trim();
      })
      .filter(Boolean);
    if (!names.length) return { authors: [], display: "" };
    const display = names.length <= 2 ? names.join(", ") : `${names[0]} 等`;
    return { authors: names, display };
  } catch {
    return { authors: [], display: "" };
  }
}

function extractYear(raw: string): string {
  const m = String(raw || "").match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return m ? m[1] : "";
}

async function readUtf8IfExists(filePath: string): Promise<string | null> {
  try {
    if (typeof IOUtils?.exists !== "function" || typeof IOUtils?.readUTF8 !== "function") {
      return null;
    }
    if (!(await IOUtils.exists(filePath))) return null;
    return await IOUtils.readUTF8(filePath);
  } catch {
    return null;
  }
}

interface ZoteroMatchIndex {
  byDoi: Map<string, MatchedZoteroParent>;
  byTitle: Map<string, MatchedZoteroParent>;
}

export class EasyReadStore {
  /**
   * Resolves the EasyRead data directory:
   * 1. Notes-Plus `summary.easyReadHome` pref (if set)
   * 2. Zotero-EasyRead `extensions.zotero.zoteroeasyread.easyreadHome` pref (if set)
   * 3. Default `~/EasyRead`
   */
  resolveHomeDir(): string {
    try {
      const custom = String(getRawPref("summary.easyReadHome", "") || "").trim();
      if (custom) return custom.replace(/[\\/]+$/, "");
    } catch {
      // ignore
    }
    try {
      const erPref = String(
        Zotero?.Prefs?.get?.("extensions.zotero.zoteroeasyread.easyreadHome", true) || "",
      ).trim();
      if (erPref) return erPref.replace(/[\\/]+$/, "");
    } catch {
      // ignore
    }
    try {
      const classes = typeof Components !== "undefined" ? Components.classes : Cc;
      const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
      const env = classes?.["@mozilla.org/process/environment;1"]?.getService?.(
        interfaces?.nsIEnvironment,
      );
      const home = String(env?.get?.("HOME") || env?.get?.("USERPROFILE") || "").trim();
      if (home) {
        return typeof PathUtils?.join === "function"
          ? PathUtils.join(home, "EasyRead")
          : `${home.replace(/[\\/]+$/, "")}/EasyRead`;
      }
    } catch {
      // ignore
    }
    return "";
  }

  private async buildZoteroMatchIndex(libraryID: number): Promise<ZoteroMatchIndex> {
    const byDoi = new Map<string, MatchedZoteroParent>();
    const byTitle = new Map<string, MatchedZoteroParent>();

    try {
      const collectionKeyMap = new Map<number, string>();
      try {
        const collections = Zotero.Collections?.getByLibrary?.(libraryID, true) || [];
        for (const col of collections) {
          collectionKeyMap.set(Number(col.id), String(col.key));
        }
      } catch {
        // ignore
      }

      const items: any[] = (await Zotero.Items?.getAll?.(libraryID, true, false)) || [];
      for (const item of items) {
        if (!item || item.deleted) continue;
        if (typeof item.isRegularItem === "function" && !item.isRegularItem()) continue;
        if (item.isAttachment?.() || item.isNote?.() || item.isAnnotation?.()) continue;

        const title = safeGetField(item, "title");
        const doi = normalizeMatchDoi(safeGetField(item, "DOI"));
        const normTitle = normalizeMatchTitle(title);
        if (!doi && normTitle.length < 4) continue;

        let collectionKeys: string[] = [];
        try {
          const colIDs: number[] = item.getCollections?.() || [];
          collectionKeys = colIDs
            .map((id) => collectionKeyMap.get(Number(id)))
            .filter((k): k is string => Boolean(k));
        } catch {
          collectionKeys = [];
        }

        const { authors, display: authorDisplay } = extractItemAuthors(item);
        const year =
          extractYear(safeGetField(item, "year")) || extractYear(safeGetField(item, "date"));

        const matched: MatchedZoteroParent = {
          itemID: Number(item.id),
          title: title || undefined,
          authors,
          authorDisplay,
          year,
          collectionKeys,
        };

        if (doi && !byDoi.has(doi)) {
          byDoi.set(doi, matched);
        }
        if (normTitle.length >= 4 && !byTitle.has(normTitle)) {
          byTitle.set(normTitle, matched);
        }
      }
    } catch {
      // Non-fatal: EasyRead records still load cleanly even without Zotero item linkage.
    }

    return { byDoi, byTitle };
  }

  private matchPaper(
    hints: { doi: string; titles: string[] },
    index: ZoteroMatchIndex,
  ): MatchedZoteroParent | null {
    if (hints.doi) {
      const byDoi = index.byDoi.get(hints.doi);
      if (byDoi) return byDoi;
    }
    for (const title of hints.titles) {
      const byTitle = index.byTitle.get(title);
      if (byTitle) return byTitle;
    }
    return null;
  }

  /**
   * Scans `<easyreadHome>/library/*` and converts all EasyRead highlights, notes,
   * questions, whole-paper notes, and (optionally) user AI discussions into SummaryRecords.
   */
  async listSummaryRecords(options: {
    libraryID?: number;
    includeDiscussions?: boolean;
    includeTranslatorChecks?: boolean;
  } = {}): Promise<SummaryRecord[]> {
    const homeDir = this.resolveHomeDir();
    if (!homeDir || typeof IOUtils?.exists !== "function" || typeof IOUtils?.getChildren !== "function") {
      return [];
    }

    const libraryDir =
      typeof PathUtils?.join === "function"
        ? PathUtils.join(homeDir, "library")
        : `${homeDir}/library`;

    let exists = false;
    try {
      exists = await IOUtils.exists(libraryDir);
    } catch {
      return [];
    }
    if (!exists) return [];

    let children: string[] = [];
    try {
      children = (await IOUtils.getChildren(libraryDir)) || [];
    } catch {
      return [];
    }
    if (!children.length) return [];

    const libraryID = Number(options.libraryID ?? Zotero?.Libraries?.userLibraryID ?? 1) || 1;
    const matchIndex = await this.buildZoteroMatchIndex(libraryID);
    const results: SummaryRecord[] = [];
    const batchSize = 8;

    const joinPath = (dir: string, file: string) =>
      typeof PathUtils?.join === "function" ? PathUtils.join(dir, file) : `${dir}/${file}`;
    const baseName = (p: string) =>
      typeof PathUtils?.filename === "function"
        ? PathUtils.filename(p)
        : p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";

    for (let i = 0; i < children.length; i += batchSize) {
      const slice = children.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        slice.map(async (paperDir) => {
          const paperId = baseName(paperDir);
          if (!paperId || paperId.startsWith(".")) return [];

          // Fast check: skip papers that have neither reader.json nor discussion.json
          const readerPath = joinPath(paperDir, "reader.json");
          const discussionPath = joinPath(paperDir, "discussion.json");
          const [readerJson, discussionJson] = await Promise.all([
            readUtf8IfExists(readerPath),
            options.includeDiscussions !== false ? readUtf8IfExists(discussionPath) : Promise.resolve(null),
          ]);
          if (!readerJson && !discussionJson) return [];

          const [paperJson, itemJson] = await Promise.all([
            readUtf8IfExists(joinPath(paperDir, "paper.json")),
            readUtf8IfExists(joinPath(paperDir, "item.json")),
          ]);

          const hints = extractEasyReadPaperMatchHints(paperJson);
          const matchedParent = this.matchPaper(hints, matchIndex);

          return parseEasyReadPaperToSummaryRecords({
            paperId,
            libraryID,
            paperJson,
            readerJson,
            discussionJson,
            itemJson,
            includeDiscussions: options.includeDiscussions !== false,
            includeTranslatorChecks: options.includeTranslatorChecks === true,
            matchedParent,
          });
        }),
      );
      for (const list of batchResults) {
        if (list.length) results.push(...list);
      }
    }

    return results;
  }

  /**
   * Opens an EasyRead record directly at its paper & block anchor.
   * Prefers the native `easyread://open?id=...&block=...` desktop deep link,
   * falling back to the local EasyRead HTTP backend (`.server.json`) if needed.
   */
  async openRecord(record: SummaryRecord): Promise<boolean> {
    const deepLink =
      record.easyreadUrl ||
      (record.easyreadPaperId
        ? buildEasyReadDeepLink(record.easyreadPaperId, record.easyreadBlockId)
        : "");

    if (deepLink) {
      try {
        Zotero.launchURL?.(deepLink);
        return true;
      } catch {
        // Fallback to local EasyRead HTTP server below
      }
    }

    if (record.easyreadPaperId) {
      const homeDir = this.resolveHomeDir();
      if (homeDir) {
        const serverPath =
          typeof PathUtils?.join === "function"
            ? PathUtils.join(homeDir, ".server.json")
            : `${homeDir}/.server.json`;
        const raw = await readUtf8IfExists(serverPath);
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { port?: number; url?: string };
            const baseUrl =
              parsed.url || (parsed.port ? `http://127.0.0.1:${parsed.port}` : "");
            const webUrl = buildEasyReadWebReaderUrl(
              baseUrl,
              record.easyreadPaperId,
              record.easyreadBlockId,
            );
            if (webUrl) {
              Zotero.launchURL?.(webUrl);
              return true;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    if (record.parentItemID) {
      try {
        const pane = Zotero.getActiveZoteroPane?.();
        await pane?.selectItem?.(record.parentItemID);
        return true;
      } catch {
        // ignore
      }
    }
    return false;
  }
}
