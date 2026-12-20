import { describe, expect, it } from "vitest";
import {
  isGarbledPdfComment,
  recoverGarbledPdfComment,
} from "../src/core/annotation-comment-encoding";

// Mirrors pdf.js PDFStringTranslateTable for the non-identity byte ranges.
const PDF_DOC_SPECIAL_STRINGS: Record<number, string> = {
  0x18: "\u02d8",
  0x19: "\u02c7",
  0x1a: "\u02c6",
  0x1b: "\u02d9",
  0x1c: "\u02dd",
  0x1d: "\u02db",
  0x1e: "\u02da",
  0x1f: "\u02dc",
  0x80: "\u2022",
  0x81: "\u2020",
  0x82: "\u2021",
  0x83: "\u2026",
  0x84: "\u2014",
  0x85: "\u2013",
  0x86: "\u0192",
  0x87: "\u2044",
  0x88: "\u2039",
  0x89: "\u203a",
  0x8a: "\u2212",
  0x8b: "\u2030",
  0x8c: "\u201e",
  0x8d: "\u201c",
  0x8e: "\u201d",
  0x8f: "\u2018",
  0x90: "\u2019",
  0x91: "\u201a",
  0x92: "\u2122",
  0x93: "\ufb01",
  0x94: "\ufb02",
  0x95: "\u0141",
  0x96: "\u0152",
  0x97: "\u0160",
  0x98: "\u0178",
  0x99: "\u017d",
  0x9a: "\u0131",
  0x9b: "\u0142",
  0x9c: "\u0153",
  0x9d: "\u0161",
  0x9e: "\u017e",
  0xa0: "\u20ac",
};

function garbleUtf16Units(units: number[], littleEndian = false): string {
  const bytes: number[] = littleEndian ? [0xff, 0xfe] : [0xfe, 0xff];
  for (const unit of units) {
    if (littleEndian) {
      bytes.push(unit & 0xff, (unit >> 8) & 0xff);
    } else {
      bytes.push((unit >> 8) & 0xff, unit & 0xff);
    }
  }
  return bytes
    .map((b) => PDF_DOC_SPECIAL_STRINGS[b] ?? String.fromCharCode(b))
    .join("");
}

function garbleText(text: string, littleEndian = false): string {
  const units: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    units.push(text.charCodeAt(i));
  }
  return garbleUtf16Units(units, littleEndian);
}

describe("recoverGarbledPdfComment", () => {
  it("recovers Chinese text with valid surrogate pairs (emoji) from PDFDocEncoding mojibake", () => {
    const original = "共同冲击影响所有双边货币对。🌐【译】";
    const garbled = garbleText(original);
    expect(garbled.startsWith("þÿ")).toBe(true);
    expect(isGarbledPdfComment(garbled)).toBe(true);
    expect(recoverGarbledPdfComment(garbled)).toBe(original);
  });

  it("drops lone surrogates instead of leaving replacement characters", () => {
    // Mirrors a comment ending in "中<lone high surrogate> 译".
    const garbled = garbleUtf16Units([0x4e2d, 0xd83d, 0x0020, 0x8bd1]);
    expect(garbled.startsWith("þÿ")).toBe(true);
    expect(recoverGarbledPdfComment(garbled)).toBe("中 译");
  });

  it("inverts PDFDocEncoding special byte mappings such as 0x84 and 0xA0", () => {
    const original = "\u2084\u22a0";
    const garbled = garbleText(original);
    expect(garbled).toContain("\u2014");
    expect(garbled).toContain("\u20ac");
    expect(recoverGarbledPdfComment(garbled)).toBe(original);
  });

  it("supports UTF-16LE BOM mojibake", () => {
    const original = "资本流动突然停止";
    const garbled = garbleText(original, true);
    expect(garbled.startsWith("ÿþ")).toBe(true);
    expect(isGarbledPdfComment(garbled)).toBe(true);
    expect(recoverGarbledPdfComment(garbled)).toBe(original);
  });

  it("leaves normal and malformed comments untouched", () => {
    expect(recoverGarbledPdfComment("普通批注")).toBe("普通批注");
    expect(recoverGarbledPdfComment("")).toBe("");
    expect(recoverGarbledPdfComment("þÿ")).toBe("þÿ");
    expect(recoverGarbledPdfComment("þÿ普通")).toBe("þÿ普通");
    expect(isGarbledPdfComment("普通批注")).toBe(false);
  });

  it("recovers a real Zotero-imported annotation comment sample", () => {
    // Copy of itemID 324660 from the Zotero DB: BOM fallback plus
    // UTF-16BE bytes including 0x00, 0x10, 0x11 and 0x7F.
    const stored =
      "\u00fe\u00ffX\u00a8\u203a\u007fT\u00e5v\u2014\u009f\u017d\u2021\fQpSqg:0\u0010\u00d8=\u0000 \u2030\u00d10\u0011";
    expect(isGarbledPdfComment(stored)).toBe(true);
    expect(recoverGarbledPdfComment(stored)).toBe("墨西哥的龙舌兰危机【 译】");
  });
});
