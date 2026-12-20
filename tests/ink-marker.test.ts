import { describe, expect, it } from "vitest";
import {
  applyMarkerToInkDisplayItem,
  isScatteredInkAnnotation,
  markerOpacity,
  setMarkerPosition,
} from "../src/core/ink-marker";

describe("transparent ink marker", () => {
  it("persists both Notes-Plus and Obsidian My Zotero opacity fields and applies multiply in light mode", () => {
    const position: any = { pageIndex: 0, width: 9, paths: [[1, 2, 3, 4]] };
    expect(setMarkerPosition(position, 35)).toBe(true);
    expect(position.npMarker).toBe(true);
    expect(position.npOpacity).toBe(0.35);
    expect(position._myZoteroOpacity).toBe(0.35);

    const restored = JSON.parse(JSON.stringify(position));
    expect(markerOpacity(restored)).toBe(0.35);

    const items: any[] = [{ kind: "path", opacity: 1 }, { kind: "path", stroke: "#5fb236" }];
    applyMarkerToInkDisplayItem(items, 1, restored, { dark: false });
    expect(items[0].opacity).toBe(1);
    expect(items[0].blend).toBeUndefined();
    expect(items[1].opacity).toBe(0.35);
    expect(items[1].blend).toBe("multiply");
  });

  it("omits multiply blend in dark mode so strokes remain visible on dark pages", () => {
    const items: any[] = [{ kind: "path", stroke: "#ffd400" }];
    applyMarkerToInkDisplayItem(
      items,
      0,
      { paths: [[1, 2]], npMarker: true, npOpacity: 0.35 },
      { dark: true },
    );
    expect(items[0].opacity).toBe(0.35);
    expect(items[0].blend).toBeUndefined();
  });

  it("recognizes existing Obsidian My Zotero _myZoteroOpacity annotations", () => {
    expect(markerOpacity({ pageIndex: 28, width: 14, paths: [[1, 2, 3, 4]], _myZoteroOpacity: 0.35 })).toBe(0.35);
    expect(markerOpacity({ pageIndex: 28, width: 2, paths: [[1, 2, 3, 4]], _myZoteroOpacity: 1 })).toBeUndefined();
  });

  it("keeps normal ink opaque and bounds malformed settings", () => {
    const items: any[] = [{ kind: "path", stroke: "#5fb236" }];
    applyMarkerToInkDisplayItem(items, 0, { paths: [[1, 2]] });
    expect(items[0]).not.toHaveProperty("opacity");
    expect(items[0]).not.toHaveProperty("blend");
    expect(markerOpacity({ npMarker: true, npOpacity: 9 })).toBe(1);
    expect(markerOpacity({ npMarker: true, npOpacity: "bad" })).toBe(0.35);
  });

  it("refuses to stamp positions without stroke paths", () => {
    expect(setMarkerPosition({ pageIndex: 0 }, 35)).toBe(false);
    expect(setMarkerPosition(null, 35)).toBe(false);
    const position: any = { pageIndex: 0, width: 9, paths: [[1, 2, 3, 4]] };
    expect(setMarkerPosition(position, 35)).toBe(true);
    expect(position.npOpacity).toBe(0.35);
    expect(position._myZoteroOpacity).toBe(0.35);
    expect(setMarkerPosition(position, 5)).toBe(true);
    expect(position.npOpacity).toBe(0.05);
    expect(setMarkerPosition(position, 100)).toBe(true);
    expect(position.npOpacity).toBe(1);
  });

  it("identifies scattered empty ink strokes while keeping commented/tagged/extracted ink and non-ink", () => {
    expect(isScatteredInkAnnotation({ type: "ink", comment: "", text: "", tags: [] })).toBe(true);
    expect(isScatteredInkAnnotation({ type: "ink", comment: "重点", text: "", tags: [] })).toBe(false);
    expect(isScatteredInkAnnotation({ type: "ink", comment: "", text: "提取的直线文字", tags: [] })).toBe(false);
    expect(isScatteredInkAnnotation({ type: "ink", comment: "", text: "", tags: [{ name: "核心" }] })).toBe(false);
    expect(isScatteredInkAnnotation({ type: "highlight", comment: "", text: "" })).toBe(false);
    expect(isScatteredInkAnnotation({ type: "image", comment: "", text: "" })).toBe(false);
  });
});
