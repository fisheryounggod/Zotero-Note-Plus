import { describe, expect, it } from "vitest";
import { repairNotesPlusTabData } from "../src/core/zotero-tab-data";

describe("Notes-Plus Zotero tab recovery", () => {
  it("restores data for a broken manager tab so Zotero can update every tab", () => {
    const tabs = [
      { type: "library", data: {} },
      { type: "notesplus-md-tab" },
      { type: "notesplus-md-tab", data: { path: "/notes/a.md" } },
      { type: "notesplus-excalidraw", data: { sessionId: "session" } },
    ];

    expect(() => tabs.forEach(tab => { if (!(tab as any).data.icon) return; })).toThrow();
    expect(repairNotesPlusTabData(tabs, "notesplus")).toBe(1);
    expect(() => tabs.forEach(tab => { if (!(tab as any).data.icon) return; })).not.toThrow();
    expect(tabs[2].data).toEqual({ path: "/notes/a.md" });
  });
});
