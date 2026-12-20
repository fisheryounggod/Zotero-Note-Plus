/**
 * Transparent marker / highlighter ink metadata helpers.
 *
 * Persisted inside Zotero's `annotationPosition` JSON (which Zotero preserves
 * across saves and syncs). Supports BOTH Notes-Plus fields (`npMarker` /
 * `npOpacity`) AND Obsidian My Zotero's `_myZoteroOpacity` field so transparent
 * highlighter strokes render identically in both Zotero and Obsidian.
 */

export const DEFAULT_MARKER_OPACITY = 0.35;

function clampOpacity(value: number): number {
  return Math.max(0.05, Math.min(1, Number(value.toFixed(3))));
}

/**
 * Extracts effective marker opacity (0.05..1) from an ink annotation position
 * (or full annotation object). Returns `undefined` for ordinary opaque ink.
 */
export function markerOpacity(position: any, annotation?: any): number | undefined {
  if (position && typeof position === "object") {
    if (position.npMarker) {
      const value = Number(position.npOpacity);
      if (Number.isFinite(value)) return clampOpacity(value);
      const mz = Number(position._myZoteroOpacity);
      if (Number.isFinite(mz)) return clampOpacity(mz);
      return DEFAULT_MARKER_OPACITY;
    }

    // Compatible with Obsidian My Zotero (`_myZoteroOpacity` persisted in annotationPosition)
    if (position._myZoteroOpacity !== undefined && position._myZoteroOpacity !== null) {
      const mz = Number(position._myZoteroOpacity);
      if (Number.isFinite(mz) && mz < 0.999) {
        return clampOpacity(mz);
      }
    }

    if (position.marker === true) {
      const v = Number(position.opacity);
      return Number.isFinite(v) ? clampOpacity(v) : DEFAULT_MARKER_OPACITY;
    }
  }

  if (annotation && typeof annotation === "object") {
    const topOpacity = Number(annotation.opacity);
    if (Number.isFinite(topOpacity) && topOpacity < 0.999) {
      return clampOpacity(topOpacity);
    }
    if (annotation.marker === true) {
      return DEFAULT_MARKER_OPACITY;
    }
  }

  return undefined;
}

/**
 * Stamps transparent marker metadata onto an ink annotation position.
 * Writes both Notes-Plus keys (`npMarker`, `npOpacity`) and Obsidian My Zotero
 * key (`_myZoteroOpacity`) for bidirectional compatibility.
 */
export function setMarkerPosition(position: any, percent: number): boolean {
  if (!position || !Array.isArray(position.paths)) return false;
  const numericPercent = Number(percent);
  const clampedPercent = Number.isFinite(numericPercent) ? numericPercent : 35;
  const opacity = clampOpacity(Math.round(clampedPercent) / 100);
  position.npMarker = true;
  position.npOpacity = opacity;
  position._myZoteroOpacity = opacity;
  return true;
}

/**
 * Clears marker transparency keys from a position (e.g., if converting back to opaque).
 */
export function clearMarkerPosition(position: any): void {
  if (!position || typeof position !== "object") return;
  delete position.npMarker;
  delete position.npOpacity;
  delete position._myZoteroOpacity;
}

/**
 * Returns `true` for standalone freehand/marker ink strokes that carry no
 * comment, no extracted text, and no tags — the scattered fragments that
 * otherwise clutter Zotero's left sidebar and Margin Comments while remaining
 * visible on the PDF page itself (aligned with Obsidian My Zotero).
 */
export function isScatteredInkAnnotation(annotation: {
  type?: string;
  annotationType?: string;
  comment?: string;
  annotationComment?: string;
  text?: string;
  annotationText?: string;
  tags?: unknown[];
}): boolean {
  if (!annotation || typeof annotation !== "object") return false;
  const type = annotation.type ?? annotation.annotationType;
  if (type !== "ink") return false;
  const comment = String(annotation.comment ?? annotation.annotationComment ?? "").trim();
  if (comment) return false;
  const text = String(annotation.text ?? annotation.annotationText ?? "").trim();
  if (text) return false;
  if (Array.isArray(annotation.tags) && annotation.tags.length > 0) return false;
  return true;
}

/**
 * Applies transparency and light-mode multiply blending to newly pushed ink
 * display items in Zotero's `Page._pushInk`.
 */
export function applyMarkerToInkDisplayItem(
  items: any[],
  start: number,
  position: any,
  options: { dark?: boolean; annotation?: any } = {},
): void {
  const opacity = markerOpacity(position, options.annotation);
  if (opacity === undefined) return;
  const blend = options.dark ? undefined : "multiply";
  for (let i = start; i < items.length; i++) {
    if (items[i]?.kind === "path") {
      items[i].opacity = opacity;
      if (blend) {
        items[i].blend = blend;
      }
    }
  }
}
