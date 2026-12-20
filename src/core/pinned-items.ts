/**
 * Pure core logic for pinning items to the top of Zotero's literature list.
 * Kept runtime-agnostic so it is thoroughly unit-testable outside Zotero.
 */

export const DEFAULT_PIN_SHORTCUT = "Shift+P";

export function makePinnedItemKey(libraryID: number | string, itemKey: string): string {
  const lib = String(libraryID ?? "").trim();
  const key = String(itemKey ?? "").trim();
  if (!lib || !key) return "";
  return `${lib}:${key}`;
}

export function parsePinnedItemKeys(raw: unknown): Set<string> {
  const result = new Set<string>();
  if (typeof raw !== "string" || !raw.trim()) return result;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === "string" && entry.includes(":")) {
          const trimmed = entry.trim();
          if (trimmed) result.add(trimmed);
        }
      }
    }
  } catch {
    // ignore corrupted pref JSON
  }
  return result;
}

export function serializePinnedItemKeys(keys: Iterable<string>): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const clean = String(key ?? "").trim();
    if (!clean || !clean.includes(":") || seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
  }
  return JSON.stringify(unique);
}

export interface TogglePinResult {
  mode: "pin" | "unpin";
  nextPinned: Set<string>;
  changedKeys: string[];
}

/**
 * Computes the next pinned set when toggling a selection of items.
 * - If every selected item is already pinned -> unpin all of them.
 * - Otherwise -> pin every selected item.
 */
export function computeTogglePinAction(
  selectedKeys: readonly string[],
  currentPinned: ReadonlySet<string>,
): TogglePinResult {
  const uniqueSelected: string[] = [];
  const seen = new Set<string>();
  for (const raw of selectedKeys) {
    const key = String(raw ?? "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueSelected.push(key);
  }

  const nextPinned = new Set(currentPinned);
  if (!uniqueSelected.length) {
    return { mode: "pin", nextPinned, changedKeys: [] };
  }

  const allPinned = uniqueSelected.every((k) => currentPinned.has(k));
  const changedKeys: string[] = [];

  if (allPinned) {
    for (const k of uniqueSelected) {
      if (nextPinned.delete(k)) changedKeys.push(k);
    }
    return { mode: "unpin", nextPinned, changedKeys };
  }

  for (const k of uniqueSelected) {
    if (!nextPinned.has(k)) {
      nextPinned.add(k);
      changedKeys.push(k);
    }
  }
  return { mode: "pin", nextPinned, changedKeys };
}

/**
 * Pin-first comparator independent of sort column and sort direction.
 * Returns -1 when A is pinned and B is not, 1 when B is pinned and A is not,
 * and 0 when both share the same pin status (delegating to active sort order).
 */
export function comparePinPriority(isAPinned: boolean, isBPinned: boolean): -1 | 0 | 1 {
  if (isAPinned === isBPinned) return 0;
  return isAPinned ? -1 : 1;
}

export interface PartitionableRow {
  level?: number;
  isObjectRow?: boolean;
}

/**
 * Stable partition helper for fallback sorting on trees without `_compareRows`:
 * moves pinned top-level rows (along with their contiguous child rows) above
 * unpinned top-level rows while preserving relative order inside each group.
 */
export function partitionTopLevelRowsByPin<T extends PartitionableRow>(
  rows: readonly T[],
  isPinned: (row: T) => boolean,
): T[] {
  if (!rows.length) return [];

  const pinnedBlocks: T[][] = [];
  const otherBlocks: T[][] = [];

  let i = 0;
  while (i < rows.length) {
    const head = rows[i];
    const block: T[] = [head];
    const headLevel = head.level ?? 0;
    i += 1;

    if (headLevel === 0 && head.isObjectRow !== false) {
      while (i < rows.length && (rows[i].level ?? 0) > 0) {
        block.push(rows[i]);
        i += 1;
      }
      if (isPinned(head)) {
        pinnedBlocks.push(block);
      } else {
        otherBlocks.push(block);
      }
    } else {
      otherBlocks.push(block);
    }
  }

  const output: T[] = [];
  for (const block of pinnedBlocks) output.push(...block);
  for (const block of otherBlocks) output.push(...block);
  return output;
}

export interface ParsedShortcut {
  ctrl: boolean;
  meta: boolean;
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
  canonical: string;
}

const MODIFIER_ALIASES: Record<string, "ctrl" | "meta" | "mod" | "alt" | "shift"> = {
  ctrl: "ctrl",
  control: "ctrl",
  cmd: "meta",
  command: "meta",
  meta: "meta",
  super: "meta",
  mod: "mod",
  accel: "mod",
  "cmdorctrl": "mod",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
};

export function parseShortcut(raw: string | null | undefined): ParsedShortcut | null {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return null;

  const parts = cleaned
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  let ctrl = false;
  let meta = false;
  let mod = false;
  let alt = false;
  let shift = false;
  let mainKey = "";

  for (const part of parts) {
    const lower = part.toLowerCase();
    const modKind = MODIFIER_ALIASES[lower];
    if (modKind) {
      if (modKind === "ctrl") ctrl = true;
      else if (modKind === "meta") meta = true;
      else if (modKind === "mod") mod = true;
      else if (modKind === "alt") alt = true;
      else if (modKind === "shift") shift = true;
    } else {
      mainKey = lower;
    }
  }

  if (!mainKey) return null;

  const displayParts: string[] = [];
  if (mod) displayParts.push("Mod");
  if (ctrl) displayParts.push("Ctrl");
  if (meta) displayParts.push("Cmd");
  if (alt) displayParts.push("Alt");
  if (shift) displayParts.push("Shift");
  displayParts.push(mainKey.length === 1 ? mainKey.toUpperCase() : mainKey);

  return {
    ctrl,
    meta,
    mod,
    alt,
    shift,
    key: mainKey,
    canonical: displayParts.join("+"),
  };
}

export function normalizeShortcut(raw: string | null | undefined, fallback = DEFAULT_PIN_SHORTCUT): string {
  const parsed = parseShortcut(raw);
  if (parsed) return parsed.canonical;
  return parseShortcut(fallback)?.canonical || DEFAULT_PIN_SHORTCUT;
}

export interface KeyEventLike {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
}

export function matchesPinShortcut(
  ev: KeyEventLike,
  shortcutRaw: string | null | undefined,
  isMac = false,
): boolean {
  if (ev.repeat) return false;
  const parsed = parseShortcut(shortcutRaw) || parseShortcut(DEFAULT_PIN_SHORTCUT);
  if (!parsed) return false;

  const expectCtrl = parsed.ctrl || (parsed.mod && !isMac);
  const expectMeta = parsed.meta || (parsed.mod && isMac);
  const expectAlt = parsed.alt;
  const expectShift = parsed.shift;

  if (Boolean(ev.ctrlKey) !== expectCtrl) return false;
  if (Boolean(ev.metaKey) !== expectMeta) return false;
  if (Boolean(ev.altKey) !== expectAlt) return false;
  if (Boolean(ev.shiftKey) !== expectShift) return false;

  const evKey = String(ev.key ?? "").toLowerCase();
  if (evKey === parsed.key) return true;

  // Fallback to physical KeyX code when Alt/Option modifies ev.key on macOS (e.g., Alt+P -> "π")
  const evCode = String(ev.code ?? "");
  if (parsed.key.length === 1 && /^[a-z]$/.test(parsed.key)) {
    if (evCode.toLowerCase() === `key${parsed.key}`) return true;
  } else if (parsed.key.length === 1 && /^[0-9]$/.test(parsed.key)) {
    if (evCode.toLowerCase() === `digit${parsed.key}`) return true;
  }
  return false;
}
