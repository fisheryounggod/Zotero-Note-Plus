import { describe, expect, it } from "vitest";
import {
  extractTextFromEasyReadPaperJson,
  formatPaperContextsForAi,
} from "../src/core/ai-paper-context";
import {
  buildMultimodalUserContent,
  buildQuickActionPrompt,
  buildTranslationPrompt,
  bytesToBase64DataUrl,
  detectTranslationDirection,
  formatRecordsAsAiContext,
  normalizeChatCompletionsEndpoint,
  parseCustomPrompts,
  parseSseDeltaChunk,
  resolveCustomPromptInvocation,
  serializeCustomPrompts,
  stripThinkTags,
} from "../src/core/summary-ai";
import type { SummaryRecord } from "../src/core/summary-filter";

const EN_RECORD: SummaryRecord = {
  uid: "1:ANN1",
  itemID: 1,
  key: "ANN1",
  libraryID: 1,
  attachmentID: 10,
  attachmentKey: "ATT1",
  parentItemID: 100,
  parentTitle: "Geopolitical Risk and Capital Flows",
  authors: ["Dario Caldara"],
  authorDisplay: "Dario Caldara",
  year: "2024",
  collectionKeys: [],
  format: "PDF",
  annotationType: "highlight",
  color: "#2ea8e5",
  text: "Higher geopolitical risk significantly reduces cross-border portfolio inflows.",
  comment: "核心实证结论",
  tags: ["资本流动", "GPR"],
  pageLabel: "12",
  sortIndex: "00012",
  dateAdded: 1700000000000,
  dateModified: 1700000000000,
  readOnly: false,
};

const ZH_RECORD: SummaryRecord = {
  ...EN_RECORD,
  uid: "1:ANN2",
  key: "ANN2",
  parentTitle: "国际资本流动的经济分析",
  text: "短期资本的流动绝大多数是以短期债券和信贷方式进行的。",
  comment: "",
};

describe("summary-ai", () => {
  it("normalizes OpenAI-compatible base URLs to /chat/completions", () => {
    expect(normalizeChatCompletionsEndpoint("https://api.deepseek.com/v1")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(normalizeChatCompletionsEndpoint("https://api.openai.com/")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(
      normalizeChatCompletionsEndpoint("https://generativelanguage.googleapis.com/v1beta/openai/"),
    ).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(
      normalizeChatCompletionsEndpoint("https://api.minimaxi.com/v1/chat/completions"),
    ).toBe("https://api.minimaxi.com/v1/chat/completions");
    expect(normalizeChatCompletionsEndpoint("")).toBe("");
  });

  it("auto-detects translation direction between English and Chinese", () => {
    expect(detectTranslationDirection("Geopolitical risk shocks reduce FDI inflows.", "auto")).toBe(
      "to-zh",
    );
    expect(detectTranslationDirection("地缘政治风险上升显著抑制跨境资本流入。", "auto")).toBe(
      "to-en",
    );
    expect(detectTranslationDirection("Geopolitical risk", "en")).toBe("to-en");
    expect(detectTranslationDirection("地缘政治风险", "zh")).toBe("to-zh");
  });

  it("builds single and batch academic translation prompts and structured context", () => {
    const single = buildTranslationPrompt([EN_RECORD], "auto");
    expect(single.direction).toBe("to-zh");
    expect(single.user).toContain("Geopolitical Risk and Capital Flows");
    expect(single.user).toContain("Higher geopolitical risk significantly reduces");

    const zhToEn = buildTranslationPrompt([ZH_RECORD], "auto");
    expect(zhToEn.direction).toBe("to-en");
    expect(zhToEn.system).toContain("academic English");

    const batch = buildTranslationPrompt([EN_RECORD, ZH_RECORD], "zh");
    expect(batch.direction).toBe("to-zh");
    expect(batch.user).toContain("[1]");
    expect(batch.user).toContain("[2]");

    const ctx = formatRecordsAsAiContext([EN_RECORD]);
    expect(ctx).toContain("[1] Geopolitical Risk and Capital Flows");
    expect(ctx).toContain("摘录：Higher geopolitical risk");
    expect(ctx).toContain("批注：核心实证结论");
    expect(ctx).toContain("#资本流动 #GPR");
  });

  it("generates quick-action prompts, parses SSE chunks, and strips think tags", () => {
    expect(buildQuickActionPrompt("translate", [EN_RECORD])).toContain("翻译");
    expect(buildQuickActionPrompt("review", [EN_RECORD, ZH_RECORD])).toContain("2 条笔记");

    expect(
      parseSseDeltaChunk('data: {"choices":[{"delta":{"content":"地缘政治"}}]}'),
    ).toEqual({ content: "地缘政治" });
    expect(parseSseDeltaChunk("data: [DONE]")).toEqual({ done: true });
    expect(parseSseDeltaChunk(": keep-alive")).toEqual({});

    expect(stripThinkTags("<think>internal reasoning</think>\n地缘政治风险显著降低跨境流入。")).toBe(
      "地缘政治风险显著降低跨境流入。",
    );
    expect(stripThinkTags("<think>streaming unclosed thought...")).toBe("");
    expect(stripThinkTags("前置结论\n<thinking>hidden</thinking>\n最终结果")).toBe(
      "前置结论\n最终结果",
    );
  });

  it("encodes screenshots to base64 data URLs and builds multimodal vision payloads", () => {
    const dataUrl = bytesToBase64DataUrl(new Uint8Array([137, 80, 78, 71]), "/cache/ABC.png");
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);

    const jpgUrl = bytesToBase64DataUrl(new Uint8Array([255, 216]), "/cache/pic.jpg");
    expect(jpgUrl).toMatch(/^data:image\/jpeg;base64,/);

    expect(buildMultimodalUserContent("纯文本", [])).toBe("纯文本");
    const parts = buildMultimodalUserContent("请翻译图片中的公式", [dataUrl]);
    expect(Array.isArray(parts)).toBe(true);
    expect(parts).toEqual([
      { type: "text", text: "请翻译图片中的公式" },
      { type: "image_url", image_url: { url: dataUrl } },
    ]);

    const imgOnlyRecord: SummaryRecord = {
      ...EN_RECORD,
      annotationType: "image",
      text: "",
      comment: "",
      imagePath: "/Users/mac/Zotero/cache/library/6B7DQH6X.png",
    };
    const imgPrompt = buildTranslationPrompt([imgOnlyRecord], "auto");
    expect(imgPrompt.direction).toBe("to-zh");
    expect(imgPrompt.user).toContain("请识别附带截图");
    expect(formatRecordsAsAiContext([imgOnlyRecord])).toContain("已附带原文区域截图");
  });

  it("parses EasyRead translated paper.json and formats multi-paper AI contexts", () => {
    const samplePaperJson = JSON.stringify({
      meta: {
        title_zh: "资本流动浪潮",
        title_en: "Capital flow waves",
        authors: "Kristin J. Forbes, Francis E. Warnock",
        year: "2012",
        venue: "Journal of International Economics",
      },
      glossary: [{ en: "sudden stop", zh: "骤停" }],
      blocks: [
        { id: "s1", type: "heading", level: 1, num: "1", en: "Introduction", zh: "引言" },
        { id: "p1", type: "para", en: "Original text", zh: "本文区分总资本流入与流出识别极端浪潮。" },
        { id: "r1", type: "reference", en: "Ref 1", zh: "参考文献1" },
      ],
    });
    const parsed = extractTextFromEasyReadPaperJson(samplePaperJson, 4000);
    expect(parsed).not.toBeNull();
    expect(parsed?.titleZh).toBe("资本流动浪潮");
    expect(parsed?.text).toContain("# 1 引言");
    expect(parsed?.text).toContain("本文区分总资本流入与流出识别极端浪潮。");
    expect(parsed?.text).toContain("sudden stop = 骤停");
    expect(parsed?.text).not.toContain("参考文献1");

    const formatted = formatPaperContextsForAi([
      {
        uid: "item:1",
        itemID: 1,
        title: "Capital flow waves",
        authors: "Forbes, Warnock",
        year: "2012",
        publication: "JIE",
        doi: "10.1016/j.jinteco.2012.03.006",
        abstract: "We identify surges, stops, flight, and retrenchment.",
        tags: ["资本流动"],
        sourceKind: "easyread",
        sourceLabel: "EasyRead 译文",
        extractedText: parsed!.text,
      },
    ]);
    expect(formatted).toContain("[文献 1] Capital flow waves (2012) [EasyRead 译文]");
    expect(formatted).toContain("本文区分总资本流入与流出识别极端浪潮");
  });

  it("persists custom prompts and resolves #PromptName invocations", () => {
    const saved = serializeCustomPrompts([
      { id: "cp-1", name: "#实证识别", prompt: "请重点拆解工具变量与双重差分识别假设。" },
    ]);
    const loaded = parseCustomPrompts(saved);
    expect(loaded).toEqual([
      { id: "cp-1", name: "实证识别", prompt: "请重点拆解工具变量与双重差分识别假设。" },
    ]);

    const hit = resolveCustomPromptInvocation("#实证识别 关注排他性约束", loaded);
    expect(hit.matched?.name).toBe("实证识别");
    expect(hit.expandedPrompt).toContain("请重点拆解工具变量与双重差分识别假设。");
    expect(hit.expandedPrompt).toContain("补充要求：关注排他性约束");

    const miss = resolveCustomPromptInvocation("普通问题", loaded);
    expect(miss.matched).toBeUndefined();
    expect(miss.expandedPrompt).toBe("普通问题");
  });
});
