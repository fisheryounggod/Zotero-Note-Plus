/**
 * Local Markdown notes storage & Zotero linked-attachment manager
 * (simplified from SideMark: subfolder filename templates + default note auto-linking).
 */

import {
  formatGroupedRecordsForLocalMd,
  formatRecordForSideMark,
  LocalMdRecordEntry,
} from "../core/export";
import {
  normalizeFsPathForCompare,
  renderMdTemplate,
  resolveMdTemplatePath,
  sanitizeMdFilename,
  TemplateContext,
} from "../core/md-template";
import { getMdNotesPreferences } from "../core/prefs";
import type { SummaryRecord } from "../core/summary-filter";

export interface MdNoteAttachment {
  attachmentID: number;
  attachmentKey: string;
  path: string;
  filename: string;
  title: string;
  parentItemID: number;
  exists: boolean;
  mtime: number;
}

export interface DefaultMdNoteTarget {
  path: string;
  dirPath: string;
  relativePath: string;
  filename: string;
  baseName: string;
  title: string;
  exists: boolean;
}

export interface ResolvedItemMdNotes {
  notes: MdNoteAttachment[];
  defaultTarget: DefaultMdNoteTarget | null;
  pendingTemplateContent: string | null;
}

export interface KnownMdFile {
  path: string;
  filename: string;
  title: string;
  parentTitle?: string;
  parentItemID?: number;
  attachmentID?: number;
  mtime: number;
}

function getCcCi(): { classes: any; interfaces: any } {
  return {
    classes: typeof Components !== "undefined" ? Components.classes : Cc,
    interfaces: typeof Components !== "undefined" ? Components.interfaces : Ci,
  };
}

function isMarkdownFilename(name: string): boolean {
  return /\.(?:md|markdown)$/i.test(String(name || "").trim());
}

function stripMdExt(filename: string): string {
  return filename.replace(/\.(?:md|markdown)$/i, "");
}

function extractYear(rawDate: string): string {
  const m = String(rawDate || "").match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return m ? m[1] : "";
}

function extractCitekeyFromExtra(extra: string): string {
  const m = String(extra || "").match(/^\s*Citation Key:\s*(.+?)\s*$/im);
  return m ? m[1].trim() : "";
}

function formatCreators(item: any): string {
  try {
    const creators = item?.getCreators?.() || [];
    return creators
      .map((c: any) =>
        c.name ? String(c.name) : [c.firstName, c.lastName].filter(Boolean).join(" "),
      )
      .filter(Boolean)
      .join(", ");
  } catch {
    return "";
  }
}

function buildSelectLink(item: any): string {
  if (!item?.key) return "";
  try {
    const lib = Zotero.Libraries?.get?.(item.libraryID);
    if (lib && lib.libraryType === "group" && lib.groupID) {
      return `zotero://select/groups/${lib.groupID}/items/${item.key}`;
    }
  } catch {
    // fallback to user library
  }
  return `zotero://select/library/items/${item.key}`;
}

export class MdNotesStore {
  private readonly linkingInFlight = new Map<string, Promise<MdNoteAttachment | null>>();
  private readonly failedAutoLinkKeys = new Set<string>();

  /**
   * Resolves any Zotero item or itemID (regular item, PDF/EPUB attachment,
   * child note, or annotation) up to its top-level regular item (or top item).
   */
  resolveRegularItem(itemOrId: any): any | null {
    let current = typeof itemOrId === "number" ? Zotero.Items.get(itemOrId) : itemOrId;
    let guard = 0;
    while (current && current.parentID && guard < 4) {
      const parent = Zotero.Items.get(current.parentID);
      if (!parent) break;
      current = parent;
      guard += 1;
    }
    return current || null;
  }

  async getNotesRootDir(options: { create?: boolean } = {}): Promise<string> {
    const prefs = getMdNotesPreferences();
    let dir = prefs.folder.trim();
    if (!dir) {
      const dataDir = String(Zotero.DataDirectory?.dir || "");
      dir = dataDir ? PathUtils.join(dataDir, "MdNotes") : "";
    }
    if (!dir) {
      throw new Error("未配置 Markdown 笔记目录，请先在 Notes-Plus 设置中选择目录。");
    }
    if (options.create !== false) {
      await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
    }
    return dir;
  }

  getTemplateContext(item: any): TemplateContext {
    const regular = this.resolveRegularItem(item) || item;
    const title = String(regular?.getDisplayTitle?.() || regular?.getField?.("title") || "Untitled");
    const creators = formatCreators(regular);
    const rawDate = String(regular?.getField?.("date") || "");
    const year = extractYear(rawDate);
    const doi = String(regular?.getField?.("DOI") || "");
    const extra = String(regular?.getField?.("extra") || "");
    let abstract = "";
    try {
      abstract = String(regular?.getField?.("abstractNote") || "").trim();
    } catch {
      abstract = "";
    }
    if (!abstract) {
      try {
        abstract = String(regular?.getField?.("abstract") || "").trim();
      } catch {
        abstract = "";
      }
    }
    let citekey = "";
    try {
      citekey = String(regular?.getField?.("citationKey") || "").trim();
    } catch {
      citekey = "";
    }
    if (!citekey) citekey = extractCitekeyFromExtra(extra);
    if (!citekey) {
      const firstCreator = regular?.getCreators?.()?.[0];
      const last = sanitizeMdFilename(firstCreator?.lastName || firstCreator?.name || "ref", "ref")
        .replace(/\s+/g, "")
        .slice(0, 24);
      citekey = `${last}${year || ""}` || String(regular?.key || "item");
    }

    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    return {
      title,
      creators,
      year,
      citekey,
      doi,
      abstract,
      itemKey: String(regular?.key || ""),
      selectLink: buildSelectLink(regular),
      date,
    };
  }

  async getFileMtime(filePath: string): Promise<number> {
    try {
      const stat = await IOUtils.stat(filePath);
      return Number(stat?.lastModified || 0);
    } catch {
      return 0;
    }
  }

  async fileExists(filePath: string): Promise<boolean> {
    try {
      return Boolean(await IOUtils.exists(filePath));
    } catch {
      return false;
    }
  }

  async readMarkdownFile(filePath: string): Promise<string> {
    return String(await IOUtils.readUTF8(filePath));
  }

  async writeMarkdownFile(filePath: string, content: string): Promise<number> {
    const parent = PathUtils.parent(filePath);
    if (parent) {
      await IOUtils.makeDirectory(parent, { ignoreExisting: true, createAncestors: true });
    }
    await IOUtils.writeUTF8(filePath, content);
    return this.getFileMtime(filePath);
  }

  /**
   * Computes the default template note path for a Zotero item (supporting
   * subfolder templates like `{{citekey}}/{{title}}`) without touching disk.
   */
  async getDefaultNoteTargetForItem(itemOrId: any): Promise<DefaultMdNoteTarget | null> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) return null;

    let rootDir = "";
    try {
      rootDir = await this.getNotesRootDir({ create: false });
    } catch {
      return null;
    }
    if (!rootDir) return null;

    const prefs = getMdNotesPreferences();
    const ctx = this.getTemplateContext(regular);
    const resolved = resolveMdTemplatePath(prefs.filenameTemplate || "{{title}}.md", ctx);
    const dirPath = resolved.dirSegments.length
      ? PathUtils.join(rootDir, ...resolved.dirSegments)
      : rootDir;
    const path = PathUtils.join(dirPath, resolved.filename);
    const exists = await this.fileExists(path);

    return {
      path,
      dirPath,
      relativePath: resolved.relativePath,
      filename: resolved.filename,
      baseName: resolved.baseName,
      title: resolved.baseName,
      exists,
    };
  }

  /**
   * Lists all `.md` / `.markdown` attachments associated with an item.
   */
  async listItemMarkdownNotes(itemOrId: any): Promise<MdNoteAttachment[]> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular || typeof regular.getAttachments !== "function") return [];

    const attachmentIDs: number[] = regular.getAttachments(false) || [];
    const results: MdNoteAttachment[] = [];
    const seenPaths = new Set<string>();

    for (const attID of attachmentIDs) {
      const att = Zotero.Items.get(attID);
      if (!att || att.deleted) continue;
      let filePath = "";
      try {
        filePath = String((await att.getFilePathAsync?.()) || att.getFilePath?.() || "");
      } catch {
        filePath = "";
      }
      const rawTitle = String(att.getField?.("title") || "");
      if (!filePath || (!isMarkdownFilename(filePath) && !isMarkdownFilename(rawTitle))) {
        continue;
      }
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);

      const exists = await this.fileExists(filePath);
      const mtime = exists ? await this.getFileMtime(filePath) : 0;
      const filename = PathUtils.filename(filePath) || rawTitle || "note.md";

      results.push({
        attachmentID: Number(att.id),
        attachmentKey: String(att.key),
        path: filePath,
        filename,
        title: stripMdExt(filename),
        parentItemID: Number(regular.id),
        exists,
        mtime,
      });
    }

    results.sort((a, b) => b.mtime - a.mtime);
    return results;
  }

  /**
   * Resolves an item's fixed default-location Markdown note:
   * - Always binds to the configured default path template (e.g. `{{citekey}}/{{title}}.md`).
   * - If the file already exists at the default location, auto-links it to the Zotero item.
   * - If not yet created on disk, returns the rendered template draft (with `{{abstract}}` etc.)
   *   bound to that default path so editing or clicking "Obsidian" creates & links it seamlessly.
   */
  async resolveItemMarkdownNotes(itemOrId: any): Promise<ResolvedItemMdNotes> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) {
      return { notes: [], defaultTarget: null, pendingTemplateContent: null };
    }

    const prefs = getMdNotesPreferences();
    let notes = await this.listItemMarkdownNotes(regular);
    const defaultTarget = await this.getDefaultNoteTargetForItem(regular);

    if (defaultTarget) {
      if (defaultTarget.exists) {
        const targetNorm = normalizeFsPathForCompare(defaultTarget.path);
        const findMatchingNote = (list: MdNoteAttachment[]) =>
          list.find((n) => normalizeFsPathForCompare(n.path) === targetNorm);

        let defaultNote = findMatchingNote(notes);
        if (!defaultNote) {
          const linkKey = `${regular.id}:${targetNorm}`;
          const canEdit = regular.isEditable?.() !== false;
          if (canEdit && !this.failedAutoLinkKeys.has(linkKey)) {
            try {
              const linked = await this.linkMarkdownPathToItem(regular, defaultTarget.path);
              if (linked) {
                notes = await this.listItemMarkdownNotes(regular);
                defaultNote = findMatchingNote(notes) || linked;
              } else {
                this.failedAutoLinkKeys.add(linkKey);
              }
            } catch (error) {
              this.failedAutoLinkKeys.add(linkKey);
              Zotero?.logError?.(error);
            }
          }
        }

        // Fallback to direct disk descriptor if attachment couldn't be linked (e.g. read-only item)
        if (!defaultNote) {
          const mtime = await this.getFileMtime(defaultTarget.path);
          defaultNote = {
            attachmentID: 0,
            attachmentKey: "",
            path: defaultTarget.path,
            filename: defaultTarget.filename,
            title: defaultTarget.title,
            parentItemID: Number(regular.id),
            exists: true,
            mtime,
          };
        }

        const restNotes = notes.filter(
          (n) => normalizeFsPathForCompare(n.path) !== targetNorm,
        );
        return {
          notes: [defaultNote, ...restNotes],
          defaultTarget,
          pendingTemplateContent: null,
        };
      }

      // Manual creation mode: do NOT pre-render template drafts on browse.
      // Return any already-linked `.md` attachments if present; otherwise empty state with Create/Link buttons.
      return {
        notes,
        defaultTarget,
        pendingTemplateContent: null,
      };
    }

    return { notes, defaultTarget: null, pendingTemplateContent: null };
  }

  /**
   * Lists known `.md` files from both the configured notes folder and linked Zotero attachments.
   * Used by Notes Summary's "导出/追加到指定本地 .md 笔记" modal.
   */
  async listAllKnownMarkdownNotes(libraryID?: number): Promise<KnownMdFile[]> {
    const byPath = new Map<string, KnownMdFile>();

    // 1. Scan linked/stored .md attachments in Zotero library
    try {
      const targetLib = Number(libraryID ?? Zotero.Libraries?.userLibraryID ?? 1);
      const attIDs: number[] =
        (await Zotero.DB.columnQueryAsync(
          `SELECT ia.itemID
           FROM itemAttachments ia
           JOIN items i ON i.itemID = ia.itemID
           LEFT JOIN deletedItems d ON d.itemID = i.itemID
           WHERE i.libraryID = ?
             AND d.itemID IS NULL
             AND (LOWER(COALESCE(ia.path, '')) LIKE '%.md'
                  OR LOWER(COALESCE(ia.path, '')) LIKE '%.markdown'
                  OR LOWER(COALESCE(ia.contentType, '')) = 'text/markdown')`,
          [targetLib],
        )) || [];

      for (const attID of attIDs) {
        const att = Zotero.Items.get(attID);
        if (!att) continue;
        let filePath = "";
        try {
          filePath = String((await att.getFilePathAsync?.()) || att.getFilePath?.() || "");
        } catch {
          filePath = "";
        }
        if (!filePath || !(await this.fileExists(filePath))) continue;
        const mtime = await this.getFileMtime(filePath);
        const filename = PathUtils.filename(filePath);
        const parent = att.parentID ? Zotero.Items.get(att.parentID) : null;
        byPath.set(filePath, {
          path: filePath,
          filename,
          title: stripMdExt(filename),
          parentTitle: parent ? String(parent.getDisplayTitle?.() || "") : undefined,
          parentItemID: parent ? Number(parent.id) : undefined,
          attachmentID: Number(att.id),
          mtime,
        });
      }
    } catch (error) {
      Zotero?.logError?.(error);
    }

    // 2. Scan configured notes root folder (supports nested subfolder templates up to depth 3)
    try {
      const rootDir = await this.getNotesRootDir({ create: false });
      if (await this.fileExists(rootDir)) {
        const scanDir = async (dir: string, depth: number) => {
          const children: string[] = (await IOUtils.getChildren(dir)) || [];
          for (const childPath of children) {
            const name = PathUtils.filename(childPath);
            if (!name || name.startsWith(".") || name === "images") continue;
            let stat: any;
            try {
              stat = await IOUtils.stat(childPath);
            } catch {
              continue;
            }
            if (stat?.type === "directory" && depth < 3) {
              await scanDir(childPath, depth + 1);
              continue;
            }
            if (stat?.type !== "regular" || !isMarkdownFilename(name)) continue;
            if (!byPath.has(childPath)) {
              byPath.set(childPath, {
                path: childPath,
                filename: name,
                title: stripMdExt(name),
                mtime: Number(stat?.lastModified || 0),
              });
            }
          }
        };
        await scanDir(rootDir, 0);
      }
    } catch {
      // ignore if folder not configured yet
    }

    return [...byPath.values()].sort((a, b) => b.mtime - a.mtime);
  }

  /**
   * Idempotently links an existing local `.md` file path to a regular Zotero item.
   */
  async linkMarkdownPathToItem(itemOrId: any, filePath: string): Promise<MdNoteAttachment | null> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) return null;

    const targetNorm = normalizeFsPathForCompare(filePath);
    const lockKey = `${regular.id}:${targetNorm}`;
    const inflight = this.linkingInFlight.get(lockKey);
    if (inflight) return inflight;

    const run = (async (): Promise<MdNoteAttachment | null> => {
      const existing = await this.listItemMarkdownNotes(regular);
      const match = existing.find((n) => normalizeFsPathForCompare(n.path) === targetNorm);
      if (match) return match;

      const att = await Zotero.Attachments.linkFromFile({
        parentItemID: regular.id,
        file: filePath,
        libraryID: regular.libraryID,
      });
      if (!att) return null;
      const filename = PathUtils.filename(filePath);
      const mtime = await this.getFileMtime(filePath);
      this.failedAutoLinkKeys.delete(lockKey);
      return {
        attachmentID: Number(att.id),
        attachmentKey: String(att.key),
        path: filePath,
        filename,
        title: stripMdExt(filename),
        parentItemID: Number(regular.id),
        exists: await this.fileExists(filePath),
        mtime,
      };
    })();

    this.linkingInFlight.set(lockKey, run);
    try {
      return await run;
    } finally {
      if (this.linkingInFlight.get(lockKey) === run) {
        this.linkingInFlight.delete(lockKey);
      }
    }
  }

  /**
   * Ensures the default-location template note exists on disk (creating subfolders
   * automatically if needed) and is linked to the Zotero item.
   */
  async ensureDefaultTemplateNoteForItem(
    itemOrId: any,
    customContent?: string,
  ): Promise<MdNoteAttachment> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) {
      throw new Error("未找到对应的文献条目");
    }

    const prefs = getMdNotesPreferences();
    const rootDir = await this.getNotesRootDir({ create: true });
    const ctx = this.getTemplateContext(regular);
    const resolved = resolveMdTemplatePath(prefs.filenameTemplate || "{{title}}.md", ctx);
    const targetDir = resolved.dirSegments.length
      ? PathUtils.join(rootDir, ...resolved.dirSegments)
      : rootDir;
    const targetPath = PathUtils.join(targetDir, resolved.filename);

    if (customContent !== undefined || !(await this.fileExists(targetPath))) {
      const content =
        customContent !== undefined ? customContent : renderMdTemplate(prefs.noteTemplate, ctx);
      await this.writeMarkdownFile(targetPath, content);
    }

    const linked = await this.linkMarkdownPathToItem(regular, targetPath);
    if (!linked) {
      throw new Error("创建默认模板笔记后关联到 Zotero 条目失败");
    }
    return linked;
  }

  /**
   * Creates a new Markdown note from the configured template (supporting folder
   * paths like `{{citekey}}/{{title}}`) and links it to the Zotero item.
   */
  async createMarkdownNoteForItem(
    itemOrId: any,
    options: { customFilename?: string; customContent?: string } = {},
  ): Promise<MdNoteAttachment> {
    const regular = this.resolveRegularItem(itemOrId);
    if (!regular) {
      throw new Error("未找到对应的文献条目");
    }

    const prefs = getMdNotesPreferences();
    const rootDir = await this.getNotesRootDir({ create: true });
    const ctx = this.getTemplateContext(regular);

    const rawTemplate = options.customFilename?.trim()
      ? options.customFilename.trim()
      : prefs.filenameTemplate || "{{title}}.md";
    const resolved = resolveMdTemplatePath(rawTemplate, ctx);
    const targetDir = resolved.dirSegments.length
      ? PathUtils.join(rootDir, ...resolved.dirSegments)
      : rootDir;

    let baseName = resolved.baseName;
    let targetPath = PathUtils.join(targetDir, `${baseName}.md`);

    const existingNotes = await this.listItemMarkdownNotes(regular);
    const alreadyLinked = existingNotes.some((n) => n.path === targetPath);

    if (alreadyLinked || (options.customContent !== undefined && (await this.fileExists(targetPath)))) {
      let suffix = 2;
      while (await this.fileExists(PathUtils.join(targetDir, `${baseName} (${suffix}).md`))) {
        suffix += 1;
      }
      baseName = `${baseName} (${suffix})`;
      targetPath = PathUtils.join(targetDir, `${baseName}.md`);
    }

    if (!(await this.fileExists(targetPath))) {
      const content =
        options.customContent !== undefined
          ? options.customContent
          : renderMdTemplate(prefs.noteTemplate, ctx);
      await this.writeMarkdownFile(targetPath, content);
    }

    const linked = await this.linkMarkdownPathToItem(regular, targetPath);
    if (!linked) {
      throw new Error("创建笔记后关联到 Zotero 条目失败");
    }
    return linked;
  }

  /**
   * Lets user choose a folder via native file picker (used in Preferences).
   */
  async pickFolder(win?: Window | null, title = "选择 Markdown 笔记根目录"): Promise<string | null> {
    const { classes, interfaces } = getCcCi();
    const fp = classes["@mozilla.org/filepicker;1"].createInstance(interfaces.nsIFilePicker);
    fp.init(win || Zotero.getMainWindow?.(), title, interfaces.nsIFilePicker.modeGetFolder);
    const res: number = await new Promise((resolve) => fp.open(resolve));
    if (res !== interfaces.nsIFilePicker.returnOK || !fp.file?.path) {
      return null;
    }
    return String(fp.file.path);
  }

  /**
   * Resolves a `[[Wikilink]]` or relative `.md` target against the current note's directory
   * or configured notes root directory.
   */
  async resolveWikilinkPath(target: string, currentMdPath?: string): Promise<string | null> {
    const cleanTarget = String(target || "")
      .split("#")[0]
      .trim();
    if (!cleanTarget || cleanTarget.includes("..")) return null;

    const rawParts = cleanTarget
      .split(/[\\/]+/)
      .map((s) => s.trim())
      .filter((s) => s && s !== ".");
    if (!rawParts.length) return null;
    const lastIdx = rawParts.length - 1;
    if (!isMarkdownFilename(rawParts[lastIdx])) {
      rawParts[lastIdx] = `${rawParts[lastIdx]}.md`;
    }

    const candidates: string[] = [];
    if (currentMdPath) {
      const parentDir = PathUtils.parent(currentMdPath);
      if (parentDir) {
        candidates.push(PathUtils.join(parentDir, ...rawParts));
      }
    }
    try {
      const rootDir = await this.getNotesRootDir({ create: false });
      candidates.push(PathUtils.join(rootDir, ...rawParts));
    } catch {
      // ignore
    }

    for (const candidate of candidates) {
      if (await this.fileExists(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Resolves a record's screenshot cache file, copies it into `<mdDir>/images/`,
   * and returns the Obsidian/SideMark-compatible Markdown image syntax (`![...](images/...)`).
   */
  async copyRecordImageToMdDir(
    mdDir: string,
    record: SummaryRecord,
  ): Promise<string | undefined> {
    const candidates: string[] = [];
    if (record.imagePath) {
      const stripped = record.imagePath.replace(/^file:\/\//i, "");
      candidates.push(stripped);
      try {
        const decoded = decodeURI(stripped);
        if (decoded !== stripped) candidates.push(decoded);
      } catch {
        // ignore invalid URI encoding
      }
    }
    // Safety fallback: look directly in Zotero's annotation cache folder by key
    if (record.key && (record.annotationType === "image" || record.annotationType === "ink")) {
      try {
        const dataDir = String(Zotero?.DataDirectory?.dir || "");
        if (dataDir) {
          const lib = Zotero.Libraries?.get?.(record.libraryID);
          const libFolder =
            lib && lib.libraryType === "group" && lib.groupID
              ? `group_${lib.groupID}`
              : "library";
          const fallback = PathUtils.join(dataDir, "cache", libFolder, `${record.key}.png`);
          if (!candidates.includes(fallback)) candidates.push(fallback);
        }
      } catch {
        // ignore
      }
    }

    let sourcePath = "";
    for (const c of candidates) {
      if (c && (await this.fileExists(c))) {
        sourcePath = c;
        break;
      }
    }
    if (!sourcePath) return undefined;

    const imagesDir = PathUtils.join(mdDir, "images");
    await IOUtils.makeDirectory(imagesDir, { ignoreExisting: true, createAncestors: true });
    const ext = sourcePath.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() || "png";
    const destName = `zotero-${sanitizeMdFilename(record.key || String(record.itemID), "shot")}.${ext}`;
    const destPath = PathUtils.join(imagesDir, destName);
    try {
      if (!(await this.fileExists(destPath))) {
        await IOUtils.copy(sourcePath, destPath);
      }
      const alt = record.annotationType === "ink" ? "墨迹标注截图" : "区域截图";
      return `![${alt}](images/${destName})`;
    } catch (error) {
      Zotero?.logError?.(error);
      return undefined;
    }
  }

  /**
   * Formats records for direct insertion into SideMark (styled highlights/underlines,
   * copied & embedded area/ink screenshot images, and double-blank-line spacing).
   */
  async formatRecordsForSideMarkAppend(
    mdDir: string,
    records: SummaryRecord[],
  ): Promise<string> {
    const blocks: string[] = [];
    for (const record of records) {
      const imageMarkdown = await this.copyRecordImageToMdDir(mdDir, record);
      blocks.push(formatRecordForSideMark(record, imageMarkdown));
    }
    return blocks.filter(Boolean).join("\n\n\n");
  }

  /**
   * Formats summary records into Markdown grouped under level-2 headings (`## <title>`)
   * and copies any area-screenshot images into `<mdDir>/images/` so they display cleanly
   * in Obsidian / Notes-Plus.
   */
  private async formatRecordsForLocalMd(
    mdDir: string,
    records: SummaryRecord[],
  ): Promise<string> {
    const entries: LocalMdRecordEntry[] = [];
    for (const record of records) {
      const imageMarkdown = await this.copyRecordImageToMdDir(mdDir, record);
      entries.push({ record, imageMarkdown });
    }
    return formatGroupedRecordsForLocalMd(entries);
  }

  /**
   * Appends one or more SummaryRecords into an existing local `.md` file,
   * separated by level-2 (`##`) headings.
   */
  async appendRecordsToMarkdownFile(mdPath: string, records: SummaryRecord[]): Promise<void> {
    if (!records.length) return;
    const mdDir = PathUtils.parent(mdPath) || (await this.getNotesRootDir({ create: true }));
    const formatted = await this.formatRecordsForLocalMd(mdDir, records);
    const existing = (await this.fileExists(mdPath)) ? await this.readMarkdownFile(mdPath) : "";
    const sep = existing.trim() ? "\n\n\n" : "";
    const next = `${existing.replace(/\s+$/, "")}${sep}${formatted}\n\n`;
    await this.writeMarkdownFile(mdPath, next);
  }

  /**
   * Creates a new standalone `.md` file in the configured notes root directory
   * populated with the given SummaryRecords.
   */
  async createStandaloneMarkdownFile(
    title: string,
    records: SummaryRecord[],
  ): Promise<string> {
    const rootDir = await this.getNotesRootDir({ create: true });
    const safeBase = sanitizeMdFilename(stripMdExt(title), "笔记汇总");
    let targetPath = PathUtils.join(rootDir, `${safeBase}.md`);
    let suffix = 2;
    while (await this.fileExists(targetPath)) {
      targetPath = PathUtils.join(rootDir, `${safeBase} (${suffix}).md`);
      suffix += 1;
    }

    const body = await this.formatRecordsForLocalMd(rootDir, records);
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const doc = [
      "---",
      `title: "${safeBase.replace(/"/g, '\\"')}"`,
      `created: ${date}`,
      `source: Notes-Plus`,
      `count: ${records.length}`,
      "---",
      "",
      `# ${safeBase}`,
      "",
      body,
      "",
    ].join("\n");

    await this.writeMarkdownFile(targetPath, doc);
    return targetPath;
  }

  /**
   * Reveals a local file in Finder / Explorer.
   */
  revealInOS(filePath: string): void {
    try {
      const { classes, interfaces } = getCcCi();
      const nsFile = classes["@mozilla.org/file/local;1"].createInstance(interfaces.nsIFile);
      nsFile.initWithPath(filePath);
      nsFile.reveal();
    } catch (error) {
      Zotero?.logError?.(error);
    }
  }
}
