/**
 * Local storage & dual-write sync manager for Notes Summary Timeline Logs.
 *
 * Persists timeline log entries in `<ZoteroDataDir>/notes-plus-logs.json` so they
 * render identically alongside PDF/EPUB annotations in the Notes Summary timeline,
 * while simultaneously appending each new log entry to:
 * 1. The designated local Zotero standalone Log Note (`summary.logZoteroNoteID`)
 * 2. The designated local Obsidian Log `.md` file (`summary.logObsidianPath`)
 */

import { normalizeHexColor } from "../core/constants";
import { insertHtmlIntoZoteroNote, wrapZoteroNoteHtml } from "../core/export";
import { escapeHtml } from "../core/markdown";
import { getRawPref, setRawPref } from "../core/prefs";
import {
  ensureLogTag,
  formatLogEntryForObsidian,
  formatLogEntryForZoteroNoteHtml,
  getCompactDateSiblingPath,
  LOG_DEFAULT_COLOR,
  LOG_DEFAULT_TAG,
  resolveObsidianLogPath,
  SummaryLogEntry,
} from "../core/summary-logs";
import { MdNotesStore } from "./md-notes-store";

const LOG_STORE_FILENAME = "notes-plus-logs.json";
const DEFAULT_ZOTERO_LOG_NOTE_TITLE = "Notes-Plus 日志";

export interface CreateLogResult {
  entry: SummaryLogEntry;
  zoteroSynced: boolean;
  zoteroNoteTitle?: string;
  obsidianSynced: boolean;
  obsidianPath?: string;
  warnings: string[];
}

export class SummaryLogStore {
  private readonly mdStore: MdNotesStore;
  private readonly onMdFileUpdated?: (mdPath: string) => void;

  constructor(mdStore?: MdNotesStore, onMdFileUpdated?: (mdPath: string) => void) {
    this.mdStore = mdStore || new MdNotesStore();
    this.onMdFileUpdated = onMdFileUpdated;
  }

  private getStorePath(): string {
    const dataDir = String(Zotero.DataDirectory?.dir || "");
    if (!dataDir) return "";
    return PathUtils.join(dataDir, LOG_STORE_FILENAME);
  }

  async listLogs(): Promise<SummaryLogEntry[]> {
    const storePath = this.getStorePath();
    if (!storePath) return [];
    try {
      if (!(await IOUtils.exists(storePath))) return [];
      const raw = String(await IOUtils.readUTF8(storePath));
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item): item is SummaryLogEntry => Boolean(item && typeof item.id === "string"))
        .map((item) => ({
          id: String(item.id),
          text: String(item.text ?? ""),
          comment: String(item.comment ?? ""),
          tags: Array.isArray(item.tags) && item.tags.length ? item.tags.map(String) : [LOG_DEFAULT_TAG],
          color: normalizeHexColor(item.color || LOG_DEFAULT_COLOR),
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Number(item.createdAt) || Date.now(),
          zoteroNoteID: item.zoteroNoteID ? Number(item.zoteroNoteID) : undefined,
          zoteroNoteKey: item.zoteroNoteKey ? String(item.zoteroNoteKey) : undefined,
          obsidianPath: item.obsidianPath ? String(item.obsidianPath) : undefined,
        }));
    } catch (error) {
      Zotero?.logError?.(error);
      return [];
    }
  }

  private async saveLogs(entries: SummaryLogEntry[]): Promise<boolean> {
    const storePath = this.getStorePath();
    if (!storePath) return false;
    try {
      await IOUtils.writeUTF8(storePath, JSON.stringify(entries, null, 2));
      return true;
    } catch (error) {
      Zotero?.logError?.(error);
      return false;
    }
  }

  /**
   * Resolves the currently configured Zotero standalone Log Note (if valid & editable).
   */
  getConfiguredZoteroLogNote(): { itemID: number; key: string; title: string } | null {
    const noteID = Number(getRawPref("summary.logZoteroNoteID", 0)) || 0;
    if (!noteID) return null;
    try {
      const note = Zotero.Items.get(noteID);
      if (!note?.isNote?.() || note.deleted || note.parentID || note.isEditable?.() === false) {
        return null;
      }
      const title = String(note.getNoteTitle?.() || "").trim() || DEFAULT_ZOTERO_LOG_NOTE_TITLE;
      return { itemID: Number(note.id), key: String(note.key), title };
    } catch {
      return null;
    }
  }

  async ensureZoteroLogNote(libraryID?: number): Promise<{ itemID: number; key: string; title: string } | null> {
    const existing = this.getConfiguredZoteroLogNote();
    if (existing) return existing;

    try {
      const libID = libraryID ?? Number(Zotero.Libraries?.userLibraryID ?? 1);
      const note = new Zotero.Item("note");
      note.libraryID = libID;
      note.setNote(wrapZoteroNoteHtml(`<h1>${escapeHtml(DEFAULT_ZOTERO_LOG_NOTE_TITLE)}</h1>`));
      note.setTags([{ tag: LOG_DEFAULT_TAG }]);
      await note.saveTx();
      const itemID = Number(note.id);
      setRawPref("summary.logZoteroNoteID", itemID);
      return { itemID, key: String(note.key), title: DEFAULT_ZOTERO_LOG_NOTE_TITLE };
    } catch (error) {
      Zotero?.logError?.(error);
      return null;
    }
  }

  private async resolveEffectiveObsidianLogPath(
    now: Date,
    createRoot: boolean,
  ): Promise<string> {
    const configured = String(getRawPref("summary.logObsidianPath", "") || "").trim();
    let rootDir = "";
    try {
      rootDir = await this.mdStore.getNotesRootDir({ create: createRoot });
    } catch {
      rootDir = "";
    }
    const primary = resolveObsidianLogPath(configured, rootDir, now);
    if (
      primary &&
      /\{\{\s*date\s*\}\}/i.test(configured) &&
      !(await this.mdStore.fileExists(primary))
    ) {
      const compactSibling = getCompactDateSiblingPath(primary, now);
      if (compactSibling && (await this.mdStore.fileExists(compactSibling))) {
        return compactSibling;
      }
    }
    return primary;
  }

  async getResolvedObsidianLogPath(now: Date = new Date()): Promise<string> {
    return this.resolveEffectiveObsidianLogPath(now, false);
  }

  async addLog(input: {
    text: string;
    comment?: string;
    extraTags?: string | string[];
    color?: string;
    libraryID?: number;
  }): Promise<CreateLogResult> {
    const now = Date.now();
    const nowDate = new Date(now);
    const warnings: string[] = [];

    const entry: SummaryLogEntry = {
      id: `log-${now}-${Math.random().toString(36).slice(2, 7)}`,
      text: String(input.text ?? "").trim(),
      comment: String(input.comment ?? "").trim(),
      tags: ensureLogTag(input.extraTags),
      color: normalizeHexColor(input.color || LOG_DEFAULT_COLOR),
      createdAt: now,
      updatedAt: now,
    };

    // 1. Write to designated local Zotero standalone Log Note
    let zoteroSynced = false;
    let zoteroNoteTitle: string | undefined;
    try {
      const targetNote = await this.ensureZoteroLogNote(input.libraryID);
      if (targetNote) {
        const note = Zotero.Items.get(targetNote.itemID);
        if (note?.isNote?.() && note.isEditable?.() !== false) {
          const existingHtml = String(note.getNote?.() || "");
          const fragment = formatLogEntryForZoteroNoteHtml(entry);
          const nextHtml = insertHtmlIntoZoteroNote(existingHtml, fragment);
          note.setNote(nextHtml);
          // Ensure #Log tag exists on the Zotero note too
          const currentTags = (note.getTags?.() || []).map((t: any) => String(t?.tag || ""));
          if (!currentTags.some((t: string) => t.toLowerCase() === LOG_DEFAULT_TAG.toLowerCase())) {
            note.addTag?.(LOG_DEFAULT_TAG);
          }
          await note.saveTx();
          entry.zoteroNoteID = targetNote.itemID;
          entry.zoteroNoteKey = targetNote.key;
          zoteroNoteTitle = targetNote.title;
          zoteroSynced = true;
        }
      } else {
        warnings.push("未能创建或定位 Zotero 日志笔记");
      }
    } catch (error) {
      Zotero?.logError?.(error);
      warnings.push("写入 Zotero 日志笔记失败");
    }

    // 2. Write to designated Obsidian Log `.md` file
    let obsidianSynced = false;
    let obsidianPath: string | undefined;
    try {
      const targetPath = await this.resolveEffectiveObsidianLogPath(nowDate, true);
      if (targetPath && (targetPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(targetPath))) {
        const existing = (await this.mdStore.fileExists(targetPath))
          ? await this.mdStore.readMarkdownFile(targetPath)
          : "";
        const nextMd = formatLogEntryForObsidian(entry, existing);
        await this.mdStore.writeMarkdownFile(targetPath, nextMd);
        entry.obsidianPath = targetPath;
        obsidianPath = targetPath;
        obsidianSynced = true;
        this.onMdFileUpdated?.(targetPath);
      } else {
        warnings.push("未配置有效的 Obsidian 日志路径");
      }
    } catch (error) {
      Zotero?.logError?.(error);
      warnings.push("写入 Obsidian 日志失败");
    }

    // 3. Persist entry into Notes-Plus timeline log store
    const all = await this.listLogs();
    all.unshift(entry);
    await this.saveLogs(all);

    return {
      entry,
      zoteroSynced,
      zoteroNoteTitle,
      obsidianSynced,
      obsidianPath,
      warnings,
    };
  }

  async updateLogText(logId: string, text: string): Promise<boolean> {
    const all = await this.listLogs();
    const target = all.find((e) => e.id === logId);
    if (!target) return false;
    target.text = text;
    target.updatedAt = Date.now();
    return this.saveLogs(all);
  }

  async updateLogComment(logId: string, comment: string): Promise<boolean> {
    const all = await this.listLogs();
    const target = all.find((e) => e.id === logId);
    if (!target) return false;
    target.comment = comment;
    target.updatedAt = Date.now();
    return this.saveLogs(all);
  }

  async updateLogColor(logId: string, color: string): Promise<boolean> {
    const all = await this.listLogs();
    const target = all.find((e) => e.id === logId);
    if (!target) return false;
    target.color = normalizeHexColor(color);
    target.updatedAt = Date.now();
    return this.saveLogs(all);
  }

  async updateLogTags(logId: string, tags: string[]): Promise<boolean> {
    const all = await this.listLogs();
    const target = all.find((e) => e.id === logId);
    if (!target) return false;
    target.tags = tags.length ? [...tags] : [LOG_DEFAULT_TAG];
    target.updatedAt = Date.now();
    return this.saveLogs(all);
  }

  async deleteLog(logId: string): Promise<boolean> {
    const all = await this.listLogs();
    const next = all.filter((e) => e.id !== logId);
    if (next.length === all.length) return false;
    return this.saveLogs(next);
  }

  async pickObsidianLogFile(win?: Window | null): Promise<string | null> {
    try {
      const classes = typeof Components !== "undefined" ? Components.classes : Cc;
      const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
      const fp = classes["@mozilla.org/filepicker;1"].createInstance(interfaces.nsIFilePicker);
      fp.init(
        win || Zotero.getMainWindow?.(),
        "选择或新建 Obsidian 日志 .md 文件",
        interfaces.nsIFilePicker.modeSave,
      );
      fp.defaultString = "Log.md";
      fp.appendFilter("Markdown (*.md, *.markdown)", "*.md; *.markdown");
      const res: number = await new Promise((resolve) => fp.open(resolve));
      if (
        (res === interfaces.nsIFilePicker.returnOK || res === interfaces.nsIFilePicker.returnReplace) &&
        fp.file?.path
      ) {
        return String(fp.file.path);
      }
    } catch (error) {
      Zotero?.logError?.(error);
    }
    return null;
  }
}
