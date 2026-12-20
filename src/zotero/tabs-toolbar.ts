/**
 * Notes-Plus buttons in the Zotero main window title bar.
 *
 * All Notes-Plus entry points (笔记汇总 / Excalidraw / Notes-Plus AI) live in
 * one place: the far right end of `#zotero-tabs-toolbar`, i.e. the top-right
 * corner of the window, right next to Zotero's sync button.
 *
 * Zotero renders `toolbarbutton` elements, so the buttons are created with
 * `createXULElement` and appended to the XUL toolbar directly (no wrapper
 * element, to keep Zotero's own toolbar styling intact).
 */

import { ADDON_CONFIG } from "../core/constants";

export const SUMMARY_TOOLBAR_BUTTON_ID = `${ADDON_CONFIG.addonRef}-toolbar-open-summary`;
export const EXCALIDRAW_TOOLBAR_BUTTON_ID = `${ADDON_CONFIG.addonRef}-toolbar-open-excalidraw`;
export const AI_TOOLBAR_BUTTON_ID = `${ADDON_CONFIG.addonRef}-toolbar-open-ai`;

/** Zotero's own sync button, kept as the last item of the top-right corner. */
export const ZOTERO_SYNC_BUTTON_ID = "zotero-tb-sync";

/** Stable left-to-right order of the Notes-Plus buttons in the toolbar. */
const NOTES_PLUS_BUTTON_IDS = [
  SUMMARY_TOOLBAR_BUTTON_ID,
  EXCALIDRAW_TOOLBAR_BUTTON_ID,
  AI_TOOLBAR_BUTTON_ID,
];

function getTabsToolbar(doc: Document): HTMLElement | null {
  return (
    (doc.getElementById("zotero-tabs-toolbar") as HTMLElement | null) ||
    (doc.getElementById("zotero-items-toolbar") as HTMLElement | null)
  );
}

/**
 * Put a Notes-Plus button into the top-right corner of the Zotero window and
 * keep the Notes-Plus buttons in a stable order next to each other.
 *
 * Zotero's own sync button (`#zotero-tb-sync`) is moved to the very end of the
 * toolbar so the corner reads: 笔记汇总 / Excalidraw / Notes-Plus AI / 同步.
 */
export function placeNotesPlusToolbarButton(doc: Document, btn: HTMLElement): void {
  const toolbar = getTabsToolbar(doc);
  if (!toolbar) return;
  // Appending moves an existing child to the end of the toolbar.
  toolbar.appendChild(btn as unknown as Node);
  for (const id of NOTES_PLUS_BUTTON_IDS) {
    const node = doc.getElementById(id);
    if (node && node.parentNode === toolbar) {
      toolbar.appendChild(node);
    }
  }
  const syncButton = doc.getElementById(ZOTERO_SYNC_BUTTON_ID);
  if (syncButton && syncButton.parentNode === toolbar) {
    toolbar.appendChild(syncButton as unknown as Node);
  }
}
