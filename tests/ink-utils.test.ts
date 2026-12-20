import { describe, expect, it } from "vitest";
import {
  cleanInkLineText,
  constrainInkPathToLine,
  extractInkLineText,
  getInkLineCropRects,
  getInkPositionForPage,
  inkPositionAffectsPage,
  mergeInkPositions,
  updateInkPath,
} from "../src/core/ink-utils";

describe("ink-utils", () => {
  it("constrains straight line path and snaps near-horizontal underlines", () => {
    const path = [10, 100];
    updateInkPath(path, [210, 103], true);
    expect(path).toEqual([10, 100, 210, 100]);
    updateInkPath(path, [300, 150], true);
    expect(path).toEqual([10, 100, 300, 150]);
  });

  it("collapses a freehand ink path into a single straight segment", () => {
    const path = [10, 100, 40, 118, 90, 96, 160, 140];
    expect(constrainInkPathToLine(path)).toBe(true);
    // Start point is kept, every intermediate sample is dropped
    expect(path).toEqual([10, 100, 160, 140]);
  });

  it("snaps near-horizontal constrained ink paths to the start Y", () => {
    const path = [10, 100, 40, 112, 120, 106];
    expect(constrainInkPathToLine(path)).toBe(true);
    expect(path).toEqual([10, 100, 120, 100]);
  });

  it("supports overriding the final endpoint on pointerup", () => {
    const path = [10, 100, 40, 112];
    expect(constrainInkPathToLine(path, [200, 102])).toBe(true);
    expect(path).toEqual([10, 100, 200, 100]);
  });

  it("leaves paths that are too short to constrain untouched", () => {
    const path = [10, 100];
    expect(constrainInkPathToLine(path)).toBe(false);
    expect(path).toEqual([10, 100]);
  });

  it("generates a closed circle polygon when constrainLine === 'circle'", () => {
    const path = [0, 0];
    updateInkPath(path, [100, 80], "circle", [0, 0]);
    expect(path.length).toBe(65 * 2);
  });

  it("cleans extracted straight-line text (CJK kerning spaces, hyphenation, line breaks)", () => {
    expect(cleanInkLineText("经 济 学\n研 究 ， econo-\nmic growth .")).toBe("经济学研究，economic growth.");
    expect(cleanInkLineText("Hello   world ( test )")).toBe("Hello world (test)");
  });

  it("extracts and cleans text covered by straight underline ink paths", () => {
    const chars = [
      { c: "H", rect: [10, 100, 20, 112] as [number, number, number, number] },
      { c: "i", rect: [20, 100, 26, 112] as [number, number, number, number], spaceAfter: true },
      { c: "Z", rect: [30, 100, 40, 112] as [number, number, number, number], lineBreakAfter: true },
      { c: "X", rect: [10, 60, 20, 72] as [number, number, number, number], lineBreakAfter: true },
    ];
    const extracted = extractInkLineText(chars, [[8, 97, 42, 97]]);
    expect(extracted).toBe("Hi Z");
  });

  it("computes clipped crop rects for straight lines", () => {
    const rects = getInkLineCropRects([[10, 100, 200, 100]], [0, 0, 500, 700]);
    expect(rects).toHaveLength(1);
    expect(rects[0]).toEqual([4, 97, 206, 118]);
  });

  it("merges cross-page straight ink positions and preserves marker opacity", () => {
    const merged = mergeInkPositions([
      {
        position: {
          pageIndex: 2,
          width: 9,
          shape: "line",
          paths: [[10, 20, 100, 20]],
          npMarker: true,
          npOpacity: 0.35,
          _myZoteroOpacity: 0.35,
        },
        pageLabel: "3",
      },
      {
        position: {
          pageIndex: 1,
          width: 9,
          shape: "line",
          paths: [[15, 40, 120, 40]],
          _myZoteroOpacity: 0.35,
        },
        pageLabel: "2",
      },
    ]);
    expect(merged.pageIndex).toBe(1);
    expect(merged.paths).toHaveLength(1);
    expect(merged.pagePositions).toHaveLength(1);
    expect(merged.pagePositions?.[0].pageIndex).toBe(2);
    expect(merged.pagePositions?.[0].pageLabel).toBe("3");
    expect(merged.npMarker).toBe(true);
    expect(merged.npOpacity).toBe(0.35);
    expect(merged._myZoteroOpacity).toBe(0.35);

    expect(inkPositionAffectsPage(merged, 1)).toBe(true);
    expect(inkPositionAffectsPage(merged, 2)).toBe(true);
    expect(inkPositionAffectsPage(merged, 3)).toBe(false);
    expect(getInkPositionForPage(merged, 2)?.npOpacity).toBe(0.35);
  });
});
