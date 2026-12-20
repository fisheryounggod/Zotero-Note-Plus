import {
  ADDON_CONFIG,
  ALL_ANNOTATION_TYPES,
  AnnotationKind,
  DEFAULT_PREFS,
  MARGIN_DISPLAY_MODES,
  MarginDisplayMode,
} from "./constants";

export type PrefListener = (changedKey: string) => void;

const listeners = new Set<PrefListener>();

function fullKey(subKey: string): string {
  return `${ADDON_CONFIG.prefsPrefix}.${subKey}`;
}

export function getRawPref<T>(subKey: string, fallback: T): T {
  try {
    if (typeof Zotero !== "undefined" && Zotero.Prefs?.get) {
      const value = Zotero.Prefs.get(fullKey(subKey), true);
      if (value !== undefined && value !== null) {
        return value as T;
      }
    }
  } catch {
    // fallback in unit tests or early boot
  }
  return fallback;
}

export function setRawPref(subKey: string, value: string | number | boolean): void {
  try {
    if (typeof Zotero !== "undefined" && Zotero.Prefs?.set) {
      Zotero.Prefs.set(fullKey(subKey), value, true);
    }
  } catch {
    // ignore outside Zotero
  }
  emitPrefChange(subKey);
}

export function onPrefChange(listener: PrefListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitPrefChange(subKey: string): void {
  for (const listener of listeners) {
    try {
      listener(subKey);
    } catch (error) {
      Zotero?.logError?.(error);
    }
  }
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
}

export interface MarginPreferences {
  mode: MarginDisplayMode;
  leftPercent: number;
  rightPercent: number;
  fontSize: number;
  showEmptyCards: boolean;
  types: Record<AnnotationKind, boolean>;
}

export function getMarginPreferences(): MarginPreferences {
  const rawMode = String(getRawPref("margin.mode", DEFAULT_PREFS.marginMode));
  const mode = (MARGIN_DISPLAY_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as MarginDisplayMode)
    : DEFAULT_PREFS.marginMode;

  let leftPercent = clampNumber(
    getRawPref("margin.leftPercent", DEFAULT_PREFS.marginLeftPercent),
    8,
    38,
    DEFAULT_PREFS.marginLeftPercent,
  );
  let rightPercent = clampNumber(
    getRawPref("margin.rightPercent", DEFAULT_PREFS.marginRightPercent),
    8,
    38,
    DEFAULT_PREFS.marginRightPercent,
  );
  if (leftPercent + rightPercent > 65) {
    rightPercent = Math.max(8, 65 - leftPercent);
  }
  const fontSize = clampNumber(
    getRawPref("margin.fontSize", DEFAULT_PREFS.marginFontSize),
    9,
    26,
    DEFAULT_PREFS.marginFontSize,
  );
  const showEmptyCards = Boolean(
    getRawPref("margin.showEmptyCards", DEFAULT_PREFS.marginShowEmptyCards),
  );
  const types = {} as Record<AnnotationKind, boolean>;
  for (const t of ALL_ANNOTATION_TYPES) {
    types[t] = Boolean(getRawPref(`margin.types.${t}`, DEFAULT_PREFS.marginTypes[t]));
  }
  return { mode, leftPercent, rightPercent, fontSize, showEmptyCards, types };
}

export function saveMarginWidth(side: "left" | "right", percent: number): MarginPreferences {
  const current = getMarginPreferences();
  let left = current.leftPercent;
  let right = current.rightPercent;
  const clamped = clampNumber(Math.round(percent), 8, 38, 20);
  if (side === "left") {
    left = clamped;
    if (left + right > 65) right = Math.max(8, 65 - left);
  } else {
    right = clamped;
    if (left + right > 65) left = Math.max(8, 65 - right);
  }
  setRawPref("margin.leftPercent", left);
  setRawPref("margin.rightPercent", right);
  return getMarginPreferences();
}

export function setMarginMode(mode: MarginDisplayMode): void {
  if (!(MARGIN_DISPLAY_MODES as readonly string[]).includes(mode)) return;
  setRawPref("margin.mode", mode);
}

export function cycleMarginMode(): MarginDisplayMode {
  const current = getMarginPreferences().mode;
  const idx = MARGIN_DISPLAY_MODES.indexOf(current);
  const next = MARGIN_DISPLAY_MODES[(idx + 1) % MARGIN_DISPLAY_MODES.length];
  setMarginMode(next);
  return next;
}

export function parseTagList(input: string | string[] | null | undefined): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input)
    ? input
    : String(input).split(/[,，、;\n]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of rawList) {
    const clean = String(entry ?? "").trim().replace(/^#+/, "");
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export function getToolAutoTags(): Record<string, string[]> {
  try {
    const raw = String(getRawPref("annotation.toolTags", "{}"));
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const tags = parseTagList(v as string | string[]);
      if (tags.length) out[k] = tags;
    }
    return out;
  } catch {
    return {};
  }
}

export function setToolAutoTags(tool: string, tags: string[] | string): Record<string, string[]> {
  const all = getToolAutoTags();
  const normalized = parseTagList(tags);
  if (normalized.length) {
    all[tool] = normalized;
  } else {
    delete all[tool];
  }
  setRawPref("annotation.toolTags", JSON.stringify(all));
  return all;
}

export function getPinnedKeys(): Set<string> {
  try {
    const raw = String(getRawPref("summary.pinnedKeys", "[]"));
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string"));
    }
  } catch {
    // ignore
  }
  return new Set();
}

import {
  CollectionCountMode,
  DEFAULT_COLLECTION_COUNT_MODE,
  normalizeCollectionCountMode,
} from "./collection-counts";
import { DEFAULT_MD_NOTE_TEMPLATE } from "./md-template";
import {
  DEFAULT_PIN_SHORTCUT,
  normalizeShortcut,
  parsePinnedItemKeys,
  serializePinnedItemKeys,
} from "./pinned-items";

const SIDEMARK_PREFS_PREFIX = "extensions.zotero.mdnotes";

function getLegacySideMarkPref<T>(legacyKey: string): T | undefined {
  try {
    if (typeof Zotero !== "undefined" && Zotero.Prefs?.get) {
      const value = Zotero.Prefs.get(`${SIDEMARK_PREFS_PREFIX}.${legacyKey}`, true);
      if (value !== undefined && value !== null && value !== "") {
        return value as T;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

export interface MdNotesPreferences {
  folder: string;
  filenameTemplate: string;
  noteTemplate: string;
  autoLinkDefaultNote: boolean;
  splitPreview: boolean;
  fontSize: number;
  readerPane: boolean;
  readerPaneWidth: number;
}

/**
 * Reads Notes-Plus Markdown preferences, seamlessly inheriting any non-empty
 * configuration from an existing SideMark (`extensions.zotero.mdnotes.*`) installation.
 */
export function getMdNotesPreferences(): MdNotesPreferences {
  const strWithFallback = (subKey: string, legacyKey: string, fallback: string): string => {
    const own = String(getRawPref(subKey, "") ?? "").trim();
    if (own) return own;
    const legacy = getLegacySideMarkPref<string>(legacyKey);
    if (typeof legacy === "string" && legacy.trim()) return legacy.trim();
    return fallback;
  };

  const rawTemplateOwn = String(getRawPref("md.noteTemplate", "") ?? "");
  const legacyTemplate = getLegacySideMarkPref<string>("noteTemplate");
  const noteTemplate = rawTemplateOwn.trim()
    ? rawTemplateOwn
    : legacyTemplate?.trim()
      ? legacyTemplate
      : DEFAULT_MD_NOTE_TEMPLATE;

  return {
    folder: strWithFallback("md.folder", "folder", ""),
    filenameTemplate: strWithFallback("md.filenameTemplate", "filenameTemplate", "{{title}}.md"),
    noteTemplate,
    autoLinkDefaultNote: Boolean(getRawPref("md.autoLinkDefaultNote", true)),
    splitPreview: Boolean(
      getRawPref("md.splitPreview", getLegacySideMarkPref<boolean>("splitPreview") ?? true),
    ),
    fontSize: clampNumber(
      getRawPref("md.fontSize", getLegacySideMarkPref<number>("fontSize") ?? 13),
      9,
      26,
      13,
    ),
    readerPane: Boolean(
      getRawPref("md.readerPane", getLegacySideMarkPref<boolean>("readerPane") ?? false),
    ),
    readerPaneWidth: clampNumber(
      getRawPref("md.readerPaneWidth", getLegacySideMarkPref<number>("readerPaneWidth") ?? 38),
      20,
      70,
      38,
    ),
  };
}

export function savePinnedKeys(keys: Set<string>): void {
  setRawPref("summary.pinnedKeys", JSON.stringify([...keys]));
}

export function getLibraryPinnedKeys(): Set<string> {
  return parsePinnedItemKeys(getRawPref("library.pinnedItems", "[]"));
}

export function saveLibraryPinnedKeys(keys: Set<string>): void {
  setRawPref("library.pinnedItems", serializePinnedItemKeys(keys));
}

export function getPinShortcut(): string {
  return normalizeShortcut(
    String(getRawPref("library.pinShortcut", DEFAULT_PIN_SHORTCUT) || DEFAULT_PIN_SHORTCUT),
    DEFAULT_PIN_SHORTCUT,
  );
}

export interface CollectionCountPreferences {
  enabled: boolean;
  mode: CollectionCountMode;
}

export function getCollectionCountPreferences(): CollectionCountPreferences {
  return {
    enabled: Boolean(getRawPref("collectionCount.enabled", true)),
    mode: normalizeCollectionCountMode(
      getRawPref("collectionCount.mode", DEFAULT_COLLECTION_COUNT_MODE),
    ),
  };
}
