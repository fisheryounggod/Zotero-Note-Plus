import { describe, expect, it } from "vitest";
import {
  computeAnnotationAnchor,
  computePreviewLines,
  distributeMarginComments,
  layoutMarginCards,
} from "../src/core/margin-layout";

describe("margin-layout", () => {
  const sampleItems = [
    { id: "b", anchor: { left: 10, right: 80, top: 200, bottom: 220 }, data: null },
    { id: "a", anchor: { left: 10, right: 80, top: 100, bottom: 120 }, data: null },
    { id: "c", anchor: { left: 10, right: 80, top: 300, bottom: 320 }, data: null },
    { id: "d", anchor: { left: 10, right: 80, top: 400, bottom: 420 }, data: null },
  ];

  it("distributes comments alternately in reading order for 'both' mode", () => {
    const res = distributeMarginComments(sampleItems, "both");
    expect(res.left.map((x) => x.id)).toEqual(["a", "c"]);
    expect(res.right.map((x) => x.id)).toEqual(["b", "d"]);
  });

  it("places all comments on requested single side or omits when 'off'", () => {
    expect(distributeMarginComments(sampleItems, "left").left.map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(distributeMarginComments(sampleItems, "right").right.map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    const off = distributeMarginComments(sampleItems, "off");
    expect(off.left).toEqual([]);
    expect(off.right).toEqual([]);
  });

  it("packs overlapping cards without collisions and stays within page bounds", () => {
    const packed = layoutMarginCards(
      [
        { id: "1", anchorTop: 100, height: 60 },
        { id: "2", anchorTop: 110, height: 60 },
        { id: "3", anchorTop: 115, height: 60 },
      ],
      { pageHeight: 500, padding: 8, gap: 8 },
    );
    expect(packed[0].y).toBe(100);
    expect(packed[1].y).toBeGreaterThanOrEqual(packed[0].y + 68);
    expect(packed[2].y).toBeGreaterThanOrEqual(packed[1].y + 68);
  });

  it("pulls stacked cards upward when near bottom edge", () => {
    const packed = layoutMarginCards(
      [
        { id: "1", anchorTop: 420, height: 60 },
        { id: "2", anchorTop: 460, height: 60 },
      ],
      { pageHeight: 500, padding: 8, gap: 8 },
    );
    expect(packed[1].y + packed[1].height).toBeLessThanOrEqual(492);
    expect(packed[1].y).toBeGreaterThanOrEqual(packed[0].y + 68);
  });

  it("clamps dynamic preview lines between 2 and 10", () => {
    expect(computePreviewLines(100, 120, 800)).toBe(2);
    expect(computePreviewLines(100, 600, 800)).toBe(10);
  });

  it("computes anchor bounding box from both rects and ink paths", () => {
    const viewport = {
      width: 600,
      height: 800,
      convertToViewportPoint: (x: number, y: number): [number, number] => [x, 800 - y],
    };
    const fromRect = computeAnnotationAnchor({ rects: [[50, 600, 250, 620]] }, viewport);
    expect(fromRect).toEqual({ left: 50, right: 250, top: 180, bottom: 200 });

    const fromInk = computeAnnotationAnchor({ paths: [[40, 500, 140, 500]] }, viewport);
    expect(fromInk).toEqual({ left: 40, right: 140, top: 300, bottom: 300 });
  });
});
