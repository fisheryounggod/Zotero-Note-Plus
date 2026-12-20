import { describe, expect, it } from "vitest";
import { removeExtraSpaces } from "../src/core/text-clean";

describe("removeExtraSpaces", () => {
  it("removes unwanted spaces inside Chinese PDF excerpts and around CJK punctuation", () => {
    const raw = "在 第 二 章 中 简 述 了 函 数 的 取 值 范 围 ， 如 图 1 所 示 。";
    expect(removeExtraSpaces(raw)).toBe("在第二章中简述了函数的取值范围，如图1所示。");
  });

  it("handles mixed Chinese-English-number text cleanly", () => {
    const raw = "2020 年 3 月 ， 中 国 GDP 增 长 5.2 % （ 见 表 2 ） 。";
    expect(removeExtraSpaces(raw)).toBe("2020年3月，中国GDP增长5.2%（见表2）。");
  });

  it("preserves single spaces in English sentences while collapsing extra spaces and hyphenated wraps", () => {
    const raw = "Foreign   direct  invest-\nment   flows ,  including  ( FDI ) .";
    expect(removeExtraSpaces(raw)).toBe("Foreign direct investment flows, including (FDI).");
  });

  it("joins soft single line breaks while preserving double-newline paragraph breaks", () => {
    const raw = "第一段第一行\n第一段第二行\n\n第二段第一行\n第二段第二行";
    expect(removeExtraSpaces(raw)).toBe("第一段第一行第一段第二行\n\n第二段第一行第二段第二行");
  });
});
