/** Repair tabs left in Zotero's tab array by an older Notes-Plus build. */
export function repairNotesPlusTabData(
  tabs: Array<{ type?: string; data?: Record<string, unknown> | null }>,
  addonRef: string,
): number {
  let repaired = 0;
  for (const tab of tabs) {
    if (tab?.type?.startsWith(`${addonRef}-`) && !tab.data) {
      tab.data = {};
      repaired += 1;
    }
  }
  return repaired;
}
