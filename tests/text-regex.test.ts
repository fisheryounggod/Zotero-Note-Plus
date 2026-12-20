import { describe, expect, it } from "vitest";
import {
  applyRegexReplacement,
  stripTranslationMarkers,
  TRANSLATION_MARKER_PATTERN,
} from "../src/core/text-regex";

describe("stripTranslationMarkers", () => {
  it("removes both spaced and unspaced translation markers", () => {
    expect(stripTranslationMarkers("这篇论文没有预测框架。【 译】")).toBe(
      "这篇论文没有预测框架。",
    );
    expect(stripTranslationMarkers("勾起回忆【译】")).toBe("勾起回忆");
    expect(stripTranslationMarkers("甲【译】乙【 译】丙")).toBe("甲乙丙");
  });

  it("removes markers on multiple lines and trims trailing spaces", () => {
    expect(stripTranslationMarkers("第一行【译】  \n第二行【 译】")).toBe(
      "第一行\n第二行",
    );
  });

  it("leaves text without markers unchanged", () => {
    expect(stripTranslationMarkers("普通批注")).toBe("普通批注");
    expect(stripTranslationMarkers("  保留前后空格  ")).toBe("  保留前后空格  ");
    expect(stripTranslationMarkers("")).toBe("");
  });

  it("supports repeated calls without regex state leaking", () => {
    expect(stripTranslationMarkers("一【译】")).toBe("一");
    expect(stripTranslationMarkers("二【译】")).toBe("二");
  });
});

describe("applyRegexReplacement", () => {
  it("replaces all marker occurrences via the shared pattern", () => {
    const result = applyRegexReplacement(
      "结论【 译】与方法【译】",
      TRANSLATION_MARKER_PATTERN,
      "",
    );
    expect(result).toEqual({
      ok: true,
      text: "结论与方法",
      changed: true,
    });
  });

  it("supports capture group replacements", () => {
    const result = applyRegexReplacement("2026-12-19", "(\\d{4})-(\\d{2})-(\\d{2})", "$1/$2/$3");
    expect(result).toEqual({
      ok: true,
      text: "2026/12/19",
      changed: true,
    });
  });

  it("reports unchanged text when nothing matches", () => {
    const result = applyRegexReplacement("普通批注", "【\\s*译\\s*】", "");
    expect(result).toEqual({ ok: true, text: "普通批注", changed: false });
  });

  it("returns an error for empty or invalid patterns", () => {
    expect(applyRegexReplacement("文本", "", "").ok).toBe(false);
    const invalid = applyRegexReplacement("文本", "(", "");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.length).toBeGreaterThan(0);
  });
});
