import { describe, expect, it } from "vitest";
import {
  AI_TOOLBAR_BUTTON_ID,
  EXCALIDRAW_TOOLBAR_BUTTON_ID,
  SUMMARY_TOOLBAR_BUTTON_ID,
  placeNotesPlusToolbarButton,
} from "../src/zotero/tabs-toolbar";

class FakeNode {
  parentNode: FakeNode | null = null;
  constructor(
    public id: string,
    public children: FakeNode[] = [],
  ) {}

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) {
      child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
}

function makeDoc(toolbar: FakeNode | null) {
  const registry = new Map<string, FakeNode>();
  if (toolbar) {
    registry.set("zotero-tabs-toolbar", toolbar);
    registry.set("zotero-items-toolbar", toolbar);
  }
  return {
    register(id: string, node: FakeNode) {
      registry.set(id, node);
      return node;
    },
    getElementById(id: string) {
      return registry.get(id) ?? null;
    },
  };
}

describe("tabs-toolbar", () => {
  it("moves the Notes-Plus buttons to the end of the toolbar (top-right corner)", () => {
    const toolbar = new FakeNode("zotero-tabs-toolbar");
    const sync = toolbar.appendChild(new FakeNode("zotero-tb-sync"));
    const doc = makeDoc(toolbar);
    doc.register("zotero-tb-sync", sync);

    const summary = doc.register(SUMMARY_TOOLBAR_BUTTON_ID, new FakeNode(SUMMARY_TOOLBAR_BUTTON_ID));
    placeNotesPlusToolbarButton(doc as unknown as Document, summary as unknown as HTMLElement);

    expect(toolbar.children).toEqual([summary, sync]);
  });

  it("keeps the Notes-Plus buttons grouped and in a stable order, sync last", () => {
    const toolbar = new FakeNode("zotero-tabs-toolbar");
    const sync = toolbar.appendChild(new FakeNode("zotero-tb-sync"));
    const doc = makeDoc(toolbar);
    doc.register("zotero-tb-sync", sync);

    const ai = doc.register(AI_TOOLBAR_BUTTON_ID, new FakeNode(AI_TOOLBAR_BUTTON_ID));
    const summary = doc.register(SUMMARY_TOOLBAR_BUTTON_ID, new FakeNode(SUMMARY_TOOLBAR_BUTTON_ID));
    const excalidraw = doc.register(
      EXCALIDRAW_TOOLBAR_BUTTON_ID,
      new FakeNode(EXCALIDRAW_TOOLBAR_BUTTON_ID),
    );

    // Insert in an arbitrary order; the helper must normalize the result.
    placeNotesPlusToolbarButton(doc as unknown as Document, ai as unknown as HTMLElement);
    placeNotesPlusToolbarButton(doc as unknown as Document, summary as unknown as HTMLElement);
    placeNotesPlusToolbarButton(doc as unknown as Document, excalidraw as unknown as HTMLElement);

    expect(toolbar.children.map((node) => node.id)).toEqual([
      SUMMARY_TOOLBAR_BUTTON_ID,
      EXCALIDRAW_TOOLBAR_BUTTON_ID,
      AI_TOOLBAR_BUTTON_ID,
      "zotero-tb-sync",
    ]);
  });

  it("does nothing when no tabs toolbar exists", () => {
    const doc = makeDoc(null);
    const btn = new FakeNode(SUMMARY_TOOLBAR_BUTTON_ID);
    expect(() =>
      placeNotesPlusToolbarButton(doc as unknown as Document, btn as unknown as HTMLElement),
    ).not.toThrow();
    expect(btn.parentNode).toBeNull();
  });
});
