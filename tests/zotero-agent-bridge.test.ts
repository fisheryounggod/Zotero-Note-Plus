import { describe, expect, it } from "vitest";
import type { SummaryRecord } from "../src/core/summary-filter";
import {
  prepareRecordsForZoteroAgent,
  sendRecordsToZoteroAgent,
  ZOTERO_AGENT_DROP_CHUNK_SIZE,
} from "../src/zotero/zotero-agent-bridge";

function makeRecord(overrides: Partial<SummaryRecord> = {}): SummaryRecord {
  return {
    uid: "1:ANN1",
    itemID: 1,
    key: "ANN1",
    libraryID: 1,
    attachmentID: 10,
    attachmentKey: "ATT1",
    parentItemID: 100,
    parentTitle: "Deep Work",
    authors: ["Cal Newport"],
    authorDisplay: "Cal Newport",
    year: "2016",
    collectionKeys: [],
    format: "PDF",
    annotationType: "highlight",
    color: "#ffd400",
    text: "Deep work is valuable.",
    comment: "关键结论",
    tags: ["专注"],
    pageLabel: "14",
    sortIndex: "00014",
    dateAdded: 1700000000000,
    dateModified: 1700000000000,
    readOnly: false,
    ...overrides,
  };
}

describe("zotero-agent-bridge", () => {
  it("chunks annotations into batches of 10 and separates non-annotation notes", () => {
    const records: SummaryRecord[] = [];
    for (let i = 1; i <= 13; i += 1) {
      records.push(
        makeRecord({
          uid: `1:ANN${i}`,
          itemID: i,
          key: `ANN${i}`,
          attachmentID: 100 + i,
          text: `Excerpt ${i}`,
        }),
      );
    }
    records.push(
      makeRecord({
        uid: "1:NOTE1",
        itemID: 99,
        key: "NOTE1",
        attachmentID: undefined,
        annotationType: "zotero-note",
        text: "Standalone note body",
      }),
    );

    const prepared = prepareRecordsForZoteroAgent(records);
    expect(prepared.annotationCount).toBe(13);
    expect(prepared.annotationChunks).toHaveLength(2);
    expect(prepared.annotationChunks[0]).toHaveLength(ZOTERO_AGENT_DROP_CHUNK_SIZE);
    expect(prepared.annotationChunks[1]).toHaveLength(3);
    expect(prepared.annotationChunks[0][0]).toEqual({
      attachmentItemID: 101,
      id: "ANN1",
      type: "highlight",
      pageLabel: "14",
      text: "Excerpt 1",
      comment: "关键结论",
    });
    expect(prepared.fallbackCount).toBe(1);
    expect(prepared.fallbackText).toContain("Standalone note body");
  });

  it("opens Zotero Agent panel and dispatches zotero/annotation drop events to its composer", async () => {
    const droppedPayloads: string[] = [];
    let toggleCommandFired = false;
    let textareaFocused = false;
    let inputFired = false;

    const textarea = {
      value: "",
      focus() {
        textareaFocused = true;
      },
      dispatchEvent(ev: Event) {
        if (ev.type === "input") inputFired = true;
        return true;
      },
    };

    const composer = {
      dispatchEvent(ev: any) {
        if (ev.type === "drop" && ev.dataTransfer) {
          droppedPayloads.push(ev.dataTransfer.getData("zotero/annotation"));
        }
        return true;
      },
    };

    const panel = { hidden: true };
    const toggleBtn = {
      openAttr: null as string | null,
      getAttribute(name: string) {
        return name === "open" ? this.openAttr : null;
      },
      dispatchEvent(ev: Event) {
        if (ev.type === "command") {
          toggleCommandFired = true;
          panel.hidden = false;
          this.openAttr = "true";
        }
        return true;
      },
    };
    const rootHost = {
      shadowRoot: {
        querySelector(sel: string) {
          if (sel === ".composer") return composer;
          if (sel === "textarea.cin") return textarea;
          return null;
        },
      },
    };

    const mockWin = {
      Event,
      document: {
        getElementById(id: string) {
          if (id === "zmc-root") return rootHost;
          if (id === "zmc-panel") return panel;
          if (id === "zmc-toggle") return toggleBtn;
          return null;
        },
      },
    } as unknown as Window;

    const res = await sendRecordsToZoteroAgent(
      [
        makeRecord({ uid: "1:A1", key: "A1", attachmentID: 11 }),
        makeRecord({ uid: "1:A2", key: "A2", attachmentID: 12 }),
        makeRecord({
          uid: "1:N1",
          key: "N1",
          attachmentID: undefined,
          annotationType: "zotero-note",
          text: "Extra summary note",
        }),
      ],
      mockWin,
    );

    expect(res.ok).toBe(true);
    expect(toggleCommandFired).toBe(true);
    expect(droppedPayloads).toHaveLength(1);
    const parsed = JSON.parse(droppedPayloads[0]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBe("A1");
    expect(parsed[1].id).toBe("A2");
    expect(textarea.value).toContain("Extra summary note");
    expect(inputFired).toBe(true);
    expect(textareaFocused).toBe(true);
  });
});
