/**
 * Pure core logic for computing and formatting Zotero collection tree item counts.
 */

export type CollectionCountMode = "recursive" | "both" | "direct" | "followZotero";

export const COLLECTION_COUNT_MODES: readonly CollectionCountMode[] = [
  "recursive",
  "both",
  "direct",
  "followZotero",
];

export const DEFAULT_COLLECTION_COUNT_MODE: CollectionCountMode = "recursive";

export interface CollectionNode {
  collectionID: number;
  parentCollectionID: number | null;
}

export interface CollectionMembership {
  collectionID: number;
  itemID: number;
}

export interface CollectionCountEntry {
  direct: number;
  recursive: number;
  hasSubcollections: boolean;
}

export interface CollectionCountBadge {
  text: string;
  tooltip: string;
}

export function normalizeCollectionCountMode(raw: unknown): CollectionCountMode {
  const val = String(raw ?? "").trim();
  return (COLLECTION_COUNT_MODES as readonly string[]).includes(val)
    ? (val as CollectionCountMode)
    : DEFAULT_COLLECTION_COUNT_MODE;
}

/**
 * Computes direct and deduplicated recursive item counts for all collections.
 * Safe against missing parents and accidental cycles in collection hierarchy.
 */
export function computeCollectionCounts(
  collections: readonly CollectionNode[],
  memberships: readonly CollectionMembership[],
): Map<number, CollectionCountEntry> {
  const childrenMap = new Map<number, number[]>();
  const allCollectionIDs = new Set<number>();

  for (const col of collections) {
    const id = Number(col.collectionID);
    if (!Number.isFinite(id)) continue;
    allCollectionIDs.add(id);
    if (!childrenMap.has(id)) childrenMap.set(id, []);
  }

  for (const col of collections) {
    const id = Number(col.collectionID);
    const parentId = col.parentCollectionID == null ? null : Number(col.parentCollectionID);
    if (!Number.isFinite(id)) continue;
    if (parentId !== null && Number.isFinite(parentId) && parentId !== id && allCollectionIDs.has(parentId)) {
      const list = childrenMap.get(parentId);
      if (list) list.push(id);
    }
  }

  const directItems = new Map<number, Set<number>>();
  for (const m of memberships) {
    const cid = Number(m.collectionID);
    const iid = Number(m.itemID);
    if (!Number.isFinite(cid) || !Number.isFinite(iid)) continue;
    if (!allCollectionIDs.has(cid)) continue;
    let set = directItems.get(cid);
    if (!set) {
      set = new Set<number>();
      directItems.set(cid, set);
    }
    set.add(iid);
  }

  const recursiveMemo = new Map<number, Set<number>>();
  const visiting = new Set<number>();

  const collectRecursiveItems = (collectionID: number): Set<number> => {
    const cached = recursiveMemo.get(collectionID);
    if (cached) return cached;

    const union = new Set<number>(directItems.get(collectionID) ?? []);
    if (visiting.has(collectionID)) {
      return union;
    }

    visiting.add(collectionID);
    const children = childrenMap.get(collectionID) ?? [];
    for (const childID of children) {
      const childSet = collectRecursiveItems(childID);
      for (const itemID of childSet) {
        union.add(itemID);
      }
    }
    visiting.delete(collectionID);

    recursiveMemo.set(collectionID, union);
    return union;
  };

  const result = new Map<number, CollectionCountEntry>();
  for (const cid of allCollectionIDs) {
    const direct = directItems.get(cid)?.size ?? 0;
    const recursive = collectRecursiveItems(cid).size;
    const hasSubcollections = (childrenMap.get(cid)?.length ?? 0) > 0;
    result.set(cid, { direct, recursive, hasSubcollections });
  }

  return result;
}

export function formatCollectionCountBadge(
  entry: CollectionCountEntry,
  mode: CollectionCountMode,
  zoteroRecursiveEnabled = false,
): CollectionCountBadge {
  const effectiveMode: Exclude<CollectionCountMode, "followZotero"> =
    mode === "followZotero" ? (zoteroRecursiveEnabled ? "recursive" : "direct") : mode;

  const hasExtraInSub = entry.hasSubcollections && entry.recursive !== entry.direct;

  if (effectiveMode === "both") {
    return {
      text: hasExtraInSub ? `${entry.direct}/${entry.recursive}` : String(entry.direct),
      tooltip: hasExtraInSub
        ? `直属 ${entry.direct} 条 · 含子分类共 ${entry.recursive} 条`
        : `共 ${entry.direct} 条`,
    };
  }

  if (effectiveMode === "direct") {
    return {
      text: String(entry.direct),
      tooltip: hasExtraInSub
        ? `直属 ${entry.direct} 条（含子分类共 ${entry.recursive} 条）`
        : `共 ${entry.direct} 条`,
    };
  }

  return {
    text: String(entry.recursive),
    tooltip: hasExtraInSub
      ? `含子分类共 ${entry.recursive} 条（直属 ${entry.direct} 条）`
      : `共 ${entry.recursive} 条`,
  };
}

export function formatSimpleCountBadge(count: number, label?: string): CollectionCountBadge {
  const safe = Math.max(0, Math.floor(Number(count) || 0));
  return {
    text: String(safe),
    tooltip: label ? `${label}：共 ${safe} 条` : `共 ${safe} 条`,
  };
}
