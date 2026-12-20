/**
 * Zotero runtime storage & Obsidian vault bridge for Excalidraw boards.
 *
 * Defaults to storing Obsidian-native `.excalidraw.md` files inside
 * `<ObsidianVault>/projects/Mindmaps` (auto-detecting the Obsidian vault from
 * user prefs, SideMark folder, or iCloud Obsidian `llm-wiki`), while also reading
 * and editing standard `.excalidraw` JSON files seamlessly.
 */

import {
  buildExcalidrawElementsForCards,
  ExcalidrawCardContentMode,
  ExcalidrawNoteCardInput,
  normalizeExcalidrawCardContentMode,
  summaryRecordToExcalidrawCard,
} from "../core/excalidraw-cards";
import {
  buildObsidianExcalidrawUrl,
  createEmptyExcalidrawScene,
  displayNameFromExcalidrawFile,
  ExcalidrawSceneData,
  isExcalidrawFileName,
  ParsedExcalidrawFile,
  parseExcalidrawFile,
  sanitizeExcalidrawFileName,
  serializeExcalidrawFile,
} from "../core/excalidraw-format";
import { getMdNotesPreferences, getRawPref, setRawPref } from "../core/prefs";
import type { SummaryRecord } from "../core/summary-filter";

export interface ExcalidrawCanvasInfo {
  filePath: string;
  fileName: string;
  displayName: string;
  dateModified: number;
  format: "obsidian-md" | "json";
}

export interface ObsidianVaultInfo {
  vaultRoot: string;
  vaultName: string;
}

const DEFAULT_SUBFOLDER = "projects/Mindmaps";

export function joinPath(...parts: string[]): string {
  const segments: string[] = [];
  for (const raw of parts) {
    const part = String(raw ?? "").trim();
    if (!part) continue;
    if (segments.length === 0) {
      const cleaned = part.replace(/[\\/]+$/, "");
      segments.push(cleaned || (part.startsWith("/") ? "/" : part));
    } else {
      for (const seg of part.split(/[\\/]+/)) {
        if (seg) segments.push(seg);
      }
    }
  }
  if (!segments.length) return "";
  if (typeof PathUtils?.join === "function") {
    try {
      return PathUtils.join(...segments);
    } catch {
      // Fall back to POSIX join if Gecko PathUtils rejects a platform path component
    }
  }
  if (segments[0] === "/") {
    return `/${segments.slice(1).join("/")}`;
  }
  return segments.join("/");
}

function parentDir(filePath: string): string {
  if (typeof PathUtils?.parent === "function") {
    try {
      return PathUtils.parent(filePath) || "";
    } catch {
      // fall through
    }
  }
  const clean = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx > 0 ? clean.slice(0, idx) : "";
}

function baseName(filePath: string): string {
  if (typeof PathUtils?.filename === "function") {
    try {
      return PathUtils.filename(filePath) || "";
    } catch {
      // fall through
    }
  }
  return filePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
}

function getUserHomeDir(): string {
  try {
    const classes = typeof Components !== "undefined" ? Components.classes : Cc;
    const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
    const env = classes?.["@mozilla.org/process/environment;1"]?.getService?.(
      interfaces?.nsIEnvironment,
    );
    return String(env?.get?.("HOME") || env?.get?.("USERPROFILE") || "").trim();
  } catch {
    return "";
  }
}

async function pathExists(p: string): Promise<boolean> {
  if (!p || typeof IOUtils?.exists !== "function") return false;
  try {
    return await IOUtils.exists(p);
  } catch {
    return false;
  }
}

async function findVaultRootFromPath(startPath: string): Promise<ObsidianVaultInfo | null> {
  let cur = startPath.replace(/[\\/]+$/, "");
  for (let depth = 0; depth < 8 && cur; depth += 1) {
    if (await pathExists(joinPath(cur, ".obsidian"))) {
      return { vaultRoot: cur, vaultName: baseName(cur) };
    }
    const next = parentDir(cur);
    if (!next || next === cur) break;
    cur = next;
  }
  return null;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function mimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "image/png";
}

export class ExcalidrawStore {
  getCardContentMode(): ExcalidrawCardContentMode {
    return normalizeExcalidrawCardContentMode(getRawPref("excalidraw.cardContentMode", "excerpt"));
  }

  setCardContentMode(mode: unknown): ExcalidrawCardContentMode {
    const normalized = normalizeExcalidrawCardContentMode(mode);
    setRawPref("excalidraw.cardContentMode", normalized);
    return normalized;
  }

  /**
   * Auto-detects the user's Obsidian vault root & name:
   * 1. Explicit custom `excalidraw.folder` (walking up to `.obsidian`)
   * 2. SideMark `md.folder` (walking up to `.obsidian`)
   * 3. iCloud Obsidian `llm-wiki` vault (or first vault found in iCloud Obsidian Documents)
   */
  async detectObsidianVault(hintPath?: string): Promise<ObsidianVaultInfo | null> {
    if (hintPath) {
      const fromHint = await findVaultRootFromPath(hintPath);
      if (fromHint) return fromHint;
    }

    const customFolder = String(getRawPref("excalidraw.folder", "") || "").trim();
    if (customFolder && (customFolder.startsWith("/") || /^[A-Za-z]:[\\/]/.test(customFolder))) {
      const fromCustom = await findVaultRootFromPath(customFolder);
      if (fromCustom) return fromCustom;
    }

    try {
      const mdFolder = String(getMdNotesPreferences().folder || "").trim();
      if (mdFolder) {
        const fromMd = await findVaultRootFromPath(mdFolder);
        if (fromMd) return fromMd;
      }
    } catch {
      // ignore
    }

    const home = getUserHomeDir();
    if (home) {
      const icloudObsidian = joinPath(
        home,
        "Library",
        "Mobile Documents",
        "iCloud~md~obsidian",
        "Documents",
      );
      const preferredVault = String(getRawPref("excalidraw.obsidianVault", "") || "").trim() || "llm-wiki";
      const preferredRoot = joinPath(icloudObsidian, preferredVault);
      if (await pathExists(joinPath(preferredRoot, ".obsidian"))) {
        return { vaultRoot: preferredRoot, vaultName: preferredVault };
      }

      if (await pathExists(icloudObsidian)) {
        try {
          const children: string[] = (await IOUtils.getChildren(icloudObsidian)) || [];
          for (const child of children) {
            if (await pathExists(joinPath(child, ".obsidian"))) {
              return { vaultRoot: child, vaultName: baseName(child) };
            }
          }
        } catch {
          // ignore
        }
      }
    }

    return null;
  }

  /**
   * Resolves the target directory where `.excalidraw.md` boards are stored.
   * Default: `<ObsidianVault>/projects/Mindmaps`.
   */
  async resolveExcalidrawFolder(): Promise<string> {
    const rawPref = String(getRawPref("excalidraw.folder", "") || "").trim();
    if (rawPref) {
      const isAbsolute = rawPref.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rawPref);
      if (isAbsolute) {
        return rawPref.replace(/[\\/]+$/, "");
      }
      const vault = await this.detectObsidianVault();
      if (vault) {
        return joinPath(vault.vaultRoot, rawPref);
      }
    }

    const vault = await this.detectObsidianVault();
    if (vault) {
      return joinPath(vault.vaultRoot, DEFAULT_SUBFOLDER);
    }

    try {
      const dataDir = String(Zotero?.DataDirectory?.dir || "").trim();
      if (dataDir) return joinPath(dataDir, "Excalidraw");
    } catch {
      // ignore
    }

    const home = getUserHomeDir();
    return home ? joinPath(home, "Excalidraw") : "";
  }

  async ensureFolderExists(): Promise<string> {
    const folder = await this.resolveExcalidrawFolder();
    if (folder && typeof IOUtils?.makeDirectory === "function") {
      try {
        await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
      } catch {
        // ignore if already exists
      }
    }
    return folder;
  }

  async listCanvases(): Promise<ExcalidrawCanvasInfo[]> {
    const folder = await this.resolveExcalidrawFolder();
    if (!folder || !(await pathExists(folder))) return [];

    const results: ExcalidrawCanvasInfo[] = [];
    const scanDir = async (dir: string, depth: number) => {
      let children: string[] = [];
      try {
        children = (await IOUtils.getChildren(dir)) || [];
      } catch {
        return;
      }
      for (const childPath of children) {
        const name = baseName(childPath);
        if (!name || name.startsWith(".")) continue;
        try {
          const stat = await IOUtils.stat(childPath);
          if (stat?.type === "directory") {
            if (depth < 1) await scanDir(childPath, depth + 1);
            continue;
          }
          if (!isExcalidrawFileName(name)) continue;
          const isMd = name.toLowerCase().endsWith(".excalidraw.md");
          results.push({
            filePath: childPath,
            fileName: name,
            displayName: displayNameFromExcalidrawFile(name),
            dateModified: Number(stat?.lastModified || 0),
            format: isMd ? "obsidian-md" : "json",
          });
        } catch {
          // ignore inaccessible entry
        }
      }
    };

    await scanDir(folder, 0);
    results.sort((a, b) => b.dateModified - a.dateModified || a.displayName.localeCompare(b.displayName));
    return results;
  }

  async readCanvas(filePath: string): Promise<ParsedExcalidrawFile> {
    if (!(await pathExists(filePath))) {
      const isJson =
        filePath.toLowerCase().endsWith(".excalidraw") &&
        !filePath.toLowerCase().endsWith(".excalidraw.md");
      return {
        format: isJson ? "json" : "obsidian-md",
        scene: createEmptyExcalidrawScene(),
        compressed: !isJson,
      };
    }
    const raw = await IOUtils.readUTF8(filePath);
    return parseExcalidrawFile(raw, baseName(filePath));
  }

  async saveCanvas(
    filePath: string,
    scene: Partial<ExcalidrawSceneData>,
    meta?: Partial<ParsedExcalidrawFile>,
  ): Promise<void> {
    const dir = parentDir(filePath);
    if (dir && typeof IOUtils?.makeDirectory === "function") {
      await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
    }
    const isJson =
      meta?.format === "json" ||
      (filePath.toLowerCase().endsWith(".excalidraw") &&
        !filePath.toLowerCase().endsWith(".excalidraw.md"));
    const serialized = serializeExcalidrawFile(scene, {
      format: isJson ? "json" : "obsidian-md",
      compressed: meta?.compressed !== false,
      frontmatter: meta?.frontmatter,
      embeddedFilesSection: meta?.embeddedFilesSection,
    });
    await IOUtils.writeUTF8(filePath, serialized);
  }

  async createCanvas(
    rawName: string,
    initialCards: ExcalidrawNoteCardInput[] = [],
    options: { contentMode?: ExcalidrawCardContentMode } = {},
  ): Promise<{ filePath: string; displayName: string; scene: ExcalidrawSceneData }> {
    const folder = await this.ensureFolderExists();
    if (!folder) throw new Error("无法确定 Excalidraw 存储目录");

    const fileName = sanitizeExcalidrawFileName(rawName);
    const filePath = joinPath(folder, fileName);

    let parsed: ParsedExcalidrawFile;
    if (await pathExists(filePath)) {
      parsed = await this.readCanvas(filePath);
    } else {
      const isJson =
        fileName.toLowerCase().endsWith(".excalidraw") &&
        !fileName.toLowerCase().endsWith(".excalidraw.md");
      parsed = {
        format: isJson ? "json" : "obsidian-md",
        scene: createEmptyExcalidrawScene(),
        compressed: !isJson,
      };
    }

    if (initialCards.length) {
      const { newElements, newFiles } = buildExcalidrawElementsForCards(
        initialCards,
        parsed.scene.elements,
        { contentMode: options.contentMode ?? this.getCardContentMode() },
      );
      parsed.scene = {
        ...parsed.scene,
        elements: [...parsed.scene.elements, ...newElements],
        files: { ...parsed.scene.files, ...newFiles },
      };
    }

    await this.saveCanvas(filePath, parsed.scene, parsed);
    return {
      filePath,
      displayName: displayNameFromExcalidrawFile(fileName),
      scene: parsed.scene,
    };
  }

  async loadImageForCard(imagePath?: string): Promise<{ dataUrl: string; mimeType: string } | null> {
    if (!imagePath) return null;
    try {
      let fsPath = imagePath.trim();
      if (fsPath.startsWith("file://")) {
        fsPath = decodeURI(fsPath.replace(/^file:\/\//i, ""));
      }
      if (!(await pathExists(fsPath))) return null;
      const bytes: Uint8Array = await IOUtils.read(fsPath);
      if (!bytes?.byteLength) return null;
      const mimeType = mimeFromPath(fsPath);
      return {
        dataUrl: `data:${mimeType};base64,${uint8ToBase64(bytes)}`,
        mimeType,
      };
    } catch {
      return null;
    }
  }

  async convertSummaryRecordsToCards(records: SummaryRecord[]): Promise<ExcalidrawNoteCardInput[]> {
    const cards: ExcalidrawNoteCardInput[] = [];
    for (const record of records) {
      const img = record.imagePath ? await this.loadImageForCard(record.imagePath) : null;
      cards.push(summaryRecordToExcalidrawCard(record, img));
    }
    return cards;
  }

  async appendCardsToCanvas(
    filePath: string,
    cards: ExcalidrawNoteCardInput[],
    options: { contentMode?: ExcalidrawCardContentMode } = {},
  ): Promise<{
    filePath: string;
    scene: ExcalidrawSceneData;
    addedElements: any[];
    addedFiles: Record<string, any>;
  }> {
    const parsed = await this.readCanvas(filePath);
    const { newElements, newFiles } = buildExcalidrawElementsForCards(
      cards,
      parsed.scene.elements,
      { contentMode: options.contentMode ?? this.getCardContentMode() },
    );
    const nextScene: ExcalidrawSceneData = {
      ...parsed.scene,
      elements: [...parsed.scene.elements, ...newElements],
      files: { ...parsed.scene.files, ...newFiles },
    };
    await this.saveCanvas(filePath, nextScene, parsed);
    return {
      filePath,
      scene: nextScene,
      addedElements: newElements,
      addedFiles: newFiles,
    };
  }

  async openInObsidian(filePath: string): Promise<string> {
    const vault = await this.detectObsidianVault(filePath);
    const url = buildObsidianExcalidrawUrl(filePath, vault);
    Zotero.launchURL?.(url);
    return url;
  }

  /**
   * Links an `.excalidraw.md` file to a Zotero regular item as a linked file attachment
   * (idempotent — skips if already linked to the same path).
   */
  async linkCanvasToZoteroItem(filePath: string, parentItemID: number): Promise<any | null> {
    const parent = Zotero.Items?.get?.(parentItemID);
    if (!parent || parent.deleted) return null;
    try {
      const existingAttIDs: number[] = parent.getAttachments?.() || [];
      for (const attId of existingAttIDs) {
        const att = Zotero.Items.get(attId);
        if (!att || att.deleted) continue;
        const p = String(att.getFilePath?.() || "");
        if (p && p === filePath) return att;
      }
      if (typeof Zotero.Attachments?.linkFromFile === "function") {
        return await Zotero.Attachments.linkFromFile({
          file: filePath,
          parentItemID: parent.id,
          title: baseName(filePath),
        });
      }
    } catch (err) {
      Zotero?.logError?.(err);
    }
    return null;
  }
}
