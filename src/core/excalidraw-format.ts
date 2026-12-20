/**
 * Pure Obsidian Excalidraw (`.excalidraw.md`) and raw `.excalidraw` JSON codec.
 *
 * Interoperates 100% natively with `obsidian-excalidraw-plugin`:
 * - Reads compressed (`compressed-json` via LZ-String Base64), uncompressed (`json`),
 *   and standalone `.excalidraw` JSON files.
 * - Writes canonical Obsidian `.excalidraw.md` with YAML frontmatter (`excalidraw-plugin: parsed`),
 *   `## Text Elements` (for Obsidian full-text search & block links), preserved `## Embedded Files`,
 *   and `compressed-json` drawing data.
 */

import LZString from "lz-string";

export interface ExcalidrawSceneData {
  type: "excalidraw";
  version: number;
  source: string;
  elements: any[];
  appState: Record<string, any>;
  files: Record<string, any>;
}

export interface ParsedExcalidrawFile {
  format: "obsidian-md" | "json";
  scene: ExcalidrawSceneData;
  frontmatter?: string;
  embeddedFilesSection?: string;
  compressed: boolean;
}

const DEFAULT_FRONTMATTER = [
  "---",
  "excalidraw-plugin: parsed",
  "tags: [excalidraw, zotero-notes]",
  "---",
].join("\n");

const OBSIDIAN_EXCALIDRAW_NOTICE =
  "==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'";

export function createEmptyExcalidrawScene(): ExcalidrawSceneData {
  return {
    type: "excalidraw",
    version: 2,
    source: "https://github.com/fisheryounggod/Notes-Plus",
    elements: [],
    appState: {
      gridSize: null,
      viewBackgroundColor: "#ffffff",
    },
    files: {},
  };
}

export function normalizeExcalidrawScene(raw: any): ExcalidrawSceneData {
  const base = createEmptyExcalidrawScene();
  if (!raw || typeof raw !== "object") return base;
  return {
    type: "excalidraw",
    version: typeof raw.version === "number" ? raw.version : 2,
    source: typeof raw.source === "string" && raw.source ? raw.source : base.source,
    elements: Array.isArray(raw.elements) ? raw.elements : [],
    appState:
      raw.appState && typeof raw.appState === "object"
        ? { ...base.appState, ...raw.appState }
        : base.appState,
    files: raw.files && typeof raw.files === "object" ? { ...raw.files } : {},
  };
}

function wrapChunkedBase64(b64: string, chunkSize = 256): string {
  if (!b64) return "";
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += chunkSize) {
    lines.push(b64.slice(i, i + chunkSize));
  }
  return lines.join("\n\n");
}

function extractFrontmatter(raw: string): string | undefined {
  const m = raw.match(/^---\r?\n[\s\S]*?\r?\n---/);
  return m ? m[0].replace(/\r\n?/g, "\n") : undefined;
}

function ensureExcalidrawFrontmatter(existing?: string): string {
  if (!existing || !existing.trim()) return DEFAULT_FRONTMATTER;
  const normalized = existing.replace(/\r\n?/g, "\n").trim();
  if (/^excalidraw-plugin\s*:/m.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/^---\n/, "---\nexcalidraw-plugin: parsed\n");
}

function extractEmbeddedFilesSection(raw: string): string | undefined {
  const m = raw.match(/##\s+Embedded Files\s*\r?\n([\s\S]*?)(?=\r?\n%%|\r?\n##\s+Drawing|$)/i);
  if (!m) return undefined;
  const body = m[1].trim();
  return body || undefined;
}

function formatTextElementsSection(elements: any[]): string {
  const lines: string[] = [];
  for (const el of elements) {
    if (!el || el.isDeleted || el.type !== "text") continue;
    const rawText = String(el.rawText ?? el.originalText ?? el.text ?? "").trim();
    if (!rawText) continue;
    const singleLine = rawText.replace(/\r\n?/g, "\n").replace(/\n+/g, " ");
    const id = String(el.id || "").trim();
    lines.push(id ? `${singleLine} ^${id}` : singleLine);
  }
  return lines.join("\n\n");
}

/**
 * Parses either an Obsidian `.excalidraw.md` file or a standalone `.excalidraw` JSON file.
 */
export function parseExcalidrawFile(rawContent: string, fileName = ""): ParsedExcalidrawFile {
  const text = String(rawContent ?? "");
  const trimmed = text.trim();
  const looksLikeJson =
    trimmed.startsWith("{") ||
    (fileName.toLowerCase().endsWith(".excalidraw") && !fileName.toLowerCase().endsWith(".excalidraw.md"));

  if (looksLikeJson && trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      return {
        format: "json",
        scene: normalizeExcalidrawScene(parsed),
        compressed: false,
      };
    } catch {
      return {
        format: "json",
        scene: createEmptyExcalidrawScene(),
        compressed: false,
      };
    }
  }

  const frontmatter = extractFrontmatter(text);
  const embeddedFilesSection = extractEmbeddedFilesSection(text);

  // 1. Try compressed-json code block (Obsidian Excalidraw default)
  const compressedMatch = text.match(/```compressed-json\s*\r?\n([\s\S]*?)```/i);
  if (compressedMatch) {
    const cleaned = compressedMatch[1].replace(/\s+/g, "");
    try {
      const decompressed = LZString.decompressFromBase64(cleaned);
      if (decompressed) {
        const parsed = JSON.parse(decompressed);
        return {
          format: "obsidian-md",
          scene: normalizeExcalidrawScene(parsed),
          frontmatter,
          embeddedFilesSection,
          compressed: true,
        };
      }
    } catch {
      // Fall through to uncompressed check
    }
  }

  // 2. Try uncompressed json code block
  const jsonMatch = text.match(/```json\s*\r?\n([\s\S]*?)```/i);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1].trim());
      return {
        format: "obsidian-md",
        scene: normalizeExcalidrawScene(parsed),
        frontmatter,
        embeddedFilesSection,
        compressed: false,
      };
    } catch {
      // Fall through
    }
  }

  return {
    format: looksLikeJson ? "json" : "obsidian-md",
    scene: createEmptyExcalidrawScene(),
    frontmatter,
    embeddedFilesSection,
    compressed: true,
  };
}

/**
 * Adapts Obsidian Excalidraw `stickynote` elements into Excalidraw 0.17-compatible `rectangle`
 * elements (tagging `customData.__npStickyNote = true`) so Zotero's bundled Excalidraw renders
 * and edits them without dropping or throwing `Unimplemented type stickynote`.
 */
export function adaptElementsForExcalidraw017(elements: readonly any[]): any[] {
  if (!Array.isArray(elements)) return [];
  return elements.map((el) => {
    if (!el || el.type !== "stickynote") return el;
    const prevCustom =
      el.customData && typeof el.customData === "object" ? el.customData : {};
    return {
      ...el,
      type: "rectangle",
      customData: {
        ...prevCustom,
        __npStickyNote: true,
        __npBaseHeight: typeof el.baseHeight === "number" ? el.baseHeight : el.height,
      },
    };
  });
}

/**
 * Restores adapted sticky-note rectangles back to genuine Obsidian Excalidraw `type: "stickynote"`
 * elements before writing `.excalidraw.md` to disk.
 */
export function restoreStickyNoteElements(elements: readonly any[]): any[] {
  if (!Array.isArray(elements)) return [];
  return elements.map((el) => {
    if (!el || !el.customData || el.customData.__npStickyNote !== true) return el;
    const { __npStickyNote: _flag, __npBaseHeight: savedBaseH, ...restCustom } = el.customData;
    const restored: Record<string, any> = {
      ...el,
      type: "stickynote",
      baseHeight:
        typeof el.height === "number" && Number.isFinite(el.height)
          ? el.height
          : savedBaseH,
      roundness: el.roundness ?? { type: 2 },
    };
    if (Object.keys(restCustom).length > 0) {
      restored.customData = restCustom;
    } else {
      delete restored.customData;
    }
    return restored;
  });
}

/**
 * Serializes an Excalidraw scene into Obsidian-native `.excalidraw.md` (default)
 * or raw `.excalidraw` JSON format.
 */
export function serializeExcalidrawFile(
  sceneInput: Partial<ExcalidrawSceneData>,
  options: {
    format?: "obsidian-md" | "json";
    compressed?: boolean;
    frontmatter?: string;
    embeddedFilesSection?: string;
  } = {},
): string {
  const scene = normalizeExcalidrawScene(sceneInput);
  const persistedElements = restoreStickyNoteElements(scene.elements || []);
  // Strip transient non-serializable appState keys (e.g. collaborators Map)
  const cleanAppState: Record<string, any> = {};
  for (const [k, v] of Object.entries(scene.appState || {})) {
    if (k === "collaborators" || k === "selectedElementIds" || k === "selectedGroupIds") {
      continue;
    }
    if (typeof v === "function" || v === undefined) continue;
    cleanAppState[k] = v;
  }
  const payload: ExcalidrawSceneData = {
    type: "excalidraw",
    version: scene.version || 2,
    source: scene.source,
    elements: persistedElements,
    appState: {
      gridSize: null,
      viewBackgroundColor: "#ffffff",
      ...cleanAppState,
    },
    files: scene.files || {},
  };

  if (options.format === "json") {
    return JSON.stringify(payload, null, 2);
  }

  const fm = ensureExcalidrawFrontmatter(options.frontmatter);
  const textElements = formatTextElementsSection(payload.elements);
  const useCompressed = options.compressed !== false;
  const jsonStr = JSON.stringify(payload);
  const drawingBlock = useCompressed
    ? `\`\`\`compressed-json\n${wrapChunkedBase64(LZString.compressToBase64(jsonStr))}\n\`\`\``
    : `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;

  const sections: string[] = [
    fm,
    OBSIDIAN_EXCALIDRAW_NOTICE,
    "",
    "# Excalidraw Data",
    "",
    "## Text Elements",
  ];
  if (textElements) {
    sections.push(textElements);
  }
  if (options.embeddedFilesSection?.trim()) {
    sections.push("", "## Embedded Files", options.embeddedFilesSection.trim());
  }
  sections.push("", "%%", "## Drawing", drawingBlock, "%%", "");
  return sections.join("\n");
}

/**
 * Normalizes a user-provided canvas name into a safe `.excalidraw.md` filename.
 */
export function sanitizeExcalidrawFileName(rawName: string): string {
  let clean = String(rawName ?? "")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();
  if (!clean) {
    clean = `Excalidraw-${new Date().toISOString().slice(0, 10)}`;
  }
  if (/\.excalidraw\.md$/i.test(clean)) return clean;
  if (/\.excalidraw$/i.test(clean)) return clean;
  clean = clean.replace(/\.md$/i, "");
  return `${clean}.excalidraw.md`;
}

export function isExcalidrawFileName(name: string): boolean {
  const lower = String(name ?? "").toLowerCase();
  return lower.endsWith(".excalidraw.md") || lower.endsWith(".excalidraw");
}

export function displayNameFromExcalidrawFile(fileName: string): string {
  return String(fileName ?? "")
    .replace(/\.excalidraw\.md$/i, "")
    .replace(/\.excalidraw$/i, "");
}

/**
 * Builds an `obsidian://open?vault=...&file=...` URL when the file resides inside an Obsidian vault,
 * otherwise falls back to `obsidian://open?path=...`.
 */
export function buildObsidianExcalidrawUrl(
  filePath: string,
  vaultInfo?: { vaultRoot: string; vaultName: string } | null,
): string {
  const normFile = String(filePath ?? "").replace(/\\/g, "/");
  if (vaultInfo?.vaultRoot && vaultInfo?.vaultName) {
    const normRoot = vaultInfo.vaultRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normFile.startsWith(`${normRoot}/`)) {
      const rel = normFile.slice(normRoot.length + 1);
      return `obsidian://open?vault=${encodeURIComponent(vaultInfo.vaultName)}&file=${encodeURIComponent(rel)}`;
    }
  }
  return `obsidian://open?path=${encodeURIComponent(normFile)}`;
}
