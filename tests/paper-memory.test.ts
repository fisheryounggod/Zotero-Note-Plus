import { describe, expect, it } from "vitest";
import {
  applyFacetUpdate,
  buildMemoryRefinePrompt,
  clearFacetFromCard,
  computeSimpleLineDiff,
  countPopulatedFacets,
  createEmptyMemoryCard,
  extractPageReferences,
  formatMemoryCardForAiContext,
  injectMemoryBlockIntoMarkdown,
  listOrderedFacets,
  MEMORY_MD_END_MARKER,
  MEMORY_MD_START_MARKER,
  MEMORY_STANDARD_FACETS,
  normalizeFacetSlug,
  parseMemoryRefineProposals,
  renderMemoryMarkdownBlock,
  restoreFacetRevision,
} from "../src/core/paper-memory";

describe("paper-memory core logic", () => {
  const meta = {
    paperKey: "1:ITEM001",
    itemKey: "ITEM001",
    libraryID: 1,
    doi: "10.1257/aer.20200001",
    citekey: "calvo2020",
    title: "Sudden Stops and Capital Controls",
  };

  it("tracks 6 standard facets in fixed order and supports custom facets", () => {
    expect(MEMORY_STANDARD_FACETS.map((f) => f.facet)).toEqual([
      "overview",
      "idea_logic",
      "methods_params",
      "research_craft",
      "critique_limits",
      "my_connection",
    ]);

    let card = createEmptyMemoryCard(meta, 1000);
    card = applyFacetUpdate(card, {
      facet: "my_connection",
      content: "迁移至本课题基准回归",
      source: "manual",
      now: 1001,
    }).card;
    card = applyFacetUpdate(card, {
      facet: "overview",
      content: "本文研究了资本账户开放边界。",
      source: "ai_refine",
      now: 1002,
    }).card;
    card = applyFacetUpdate(card, {
      facet: "iv-validity",
      label: "工具变量排他性",
      content: "Bartik IV 依赖外生份额 [p.14]。",
      source: "annotation",
      now: 1003,
    }).card;

    expect(countPopulatedFacets(card)).toBe(3);
    expect(listOrderedFacets(card).map((f) => f.facet)).toEqual([
      "overview",
      "my_connection",
      "iv_validity",
    ]);
    expect(normalizeFacetSlug("My Custom-Facet 01!")).toBe("my_custom_facet_01");
  });

  it("increments revisions on update, deduplicates identical content, and restores safely", () => {
    let card = createEmptyMemoryCard(meta, 1000);

    const r1 = applyFacetUpdate(card, {
      facet: "idea_logic",
      content: "假说1：汇率贬值通过资产负债表渠道收缩投资 [p.4]。",
      source: "manual",
      now: 1100,
    });
    expect(r1.changed).toBe(true);
    expect(r1.revision).toBe(1);
    card = r1.card;

    // Identical content should be a no-op
    const noop = applyFacetUpdate(card, {
      facet: "idea_logic",
      content: "假说1：汇率贬值通过资产负债表渠道收缩投资 [p.4]。",
      source: "manual",
      now: 1200,
    });
    expect(noop.changed).toBe(false);
    expect(noop.revision).toBe(1);

    const r2 = applyFacetUpdate(card, {
      facet: "idea_logic",
      content:
        "假说1：汇率贬值通过外币债务资产负债表渠道收缩投资；补充发现融资约束小企业受冲击更强 [p.4, p.18]。",
      source: "ai_refine",
      now: 1300,
    });
    expect(r2.changed).toBe(true);
    expect(r2.revision).toBe(2);
    card = r2.card;
    expect(card.history.idea_logic.map((h) => h.revision)).toEqual([2, 1]);

    // Clear removes active facet while retaining revision history so restore creates r3
    const cleared = clearFacetFromCard(card, "idea_logic", 1400);
    expect(cleared.changed).toBe(true);
    expect(cleared.card.facets.idea_logic).toBeUndefined();
    expect(cleared.card.history.idea_logic).toHaveLength(2);

    const restored = restoreFacetRevision(cleared.card, "idea_logic", 1, 1500);
    expect(restored.changed).toBe(true);
    expect(restored.revision).toBe(3);
    expect(restored.card.facets.idea_logic?.source).toBe("restore");
    expect(restored.card.facets.idea_logic?.content).toContain("[p.4]");
  });

  it("formats AI context baseline and parses AI refine JSON proposals cleanly", () => {
    let card = createEmptyMemoryCard(meta, 1000);
    card = applyFacetUpdate(card, {
      facet: "methods_params",
      content: "样本期 1995-2015 年，双向固定效应。",
      source: "manual",
      now: 1005,
    }).card;

    const ctxText = formatMemoryCardForAiContext(card);
    expect(ctxText).toContain("实验技术与关键参数");
    expect(ctxText).toContain("(r1)");

    const prompt = buildMemoryRefinePrompt({
      title: meta.title,
      card,
      annotationSnippet: "表 4 第 (3) 列展示使用夜间灯光作为工具变量 [p.19]。",
    });
    expect(prompt.system).toContain("Refine-Don't-Append");
    expect(prompt.user).toContain("样本期 1995-2015 年");

    const rawAiReply = `
<think>internal chain of thought</think>
\`\`\`json
{
  "proposals": [
    {
      "facet": "methods_params",
      "content": "样本期 1995-2015 年，基准采用双向固定效应，并引入夜间灯光工具变量缓解内生性 [p.19]。",
      "reason": "补充 p.19 工具变量设定"
    },
    {
      "facet": "overview",
      "content": "探讨突然停止背景下资本管制的宏观稳定效应。",
      "reason": "初始化概览"
    },
    {
      "facet": "methods_params",
      "content": "duplicate should be skipped",
      "reason": "dup"
    }
  ]
}
\`\`\`
`;

    const proposals = parseMemoryRefineProposals(rawAiReply, card);
    expect(proposals).toHaveLength(2);
    expect(proposals[0]).toMatchObject({
      facet: "methods_params",
      previousRevision: 1,
      previousContent: "样本期 1995-2015 年，双向固定效应。",
      reason: "补充 p.19 工具变量设定",
    });
    expect(proposals[1]).toMatchObject({
      facet: "overview",
      previousRevision: 0,
      previousContent: "",
    });

    // Unchanged content proposal should be ignored
    const unchanged = parseMemoryRefineProposals(
      JSON.stringify({
        proposals: [
          {
            facet: "methods_params",
            content: "样本期 1995-2015 年，双向固定效应。",
          },
        ],
      }),
      card,
    );
    expect(unchanged).toHaveLength(0);
  });

  it("extracts page references and computes line diffs", () => {
    const refs = extractPageReferences("参见 [p.12] 与 p.18，另有第 23 页附录与 [p.12 / Fig.2]。");
    expect(refs.map((r) => r.page)).toEqual(["12", "18", "23"]);

    const diff = computeSimpleLineDiff("第一行\n旧参数：10%", "第一行\n新参数：15%\n补充稳健性检验");
    expect(diff).toEqual([
      { type: "same", text: "第一行" },
      { type: "removed", text: "旧参数：10%" },
      { type: "added", text: "新参数：15%" },
      { type: "added", text: "补充稳健性检验" },
    ]);
  });

  it("idempotently injects controlled block into Markdown while preserving YAML and SR anchors", () => {
    let card = createEmptyMemoryCard(meta, 1000);
    card = applyFacetUpdate(card, {
      facet: "overview",
      content: "核心研究框架见模型推导 [p.7]。",
      source: "manual",
      now: Date.UTC(2026, 3, 15),
    }).card;

    const obsidianNote = [
      "---",
      "title: Sudden Stops",
      "citekey: calvo2020",
      "---",
      "",
      "# 精读笔记",
      "",
      "### 核心识别策略 #card",
      "答案内容 <!--SR:!2026-05-01,4,250-->",
      "",
      "^my-anchor-1",
    ].join("\n");

    const block = renderMemoryMarkdownBlock(card, {
      pdfOpenBaseLink: "zotero://open-pdf/library/items/PDF001",
    });
    expect(block).toContain(MEMORY_MD_START_MARKER);
    expect(block).toContain("[p.7](zotero://open-pdf/library/items/PDF001?page=7)");

    const injected1 = injectMemoryBlockIntoMarkdown(obsidianNote, card, {
      pdfOpenBaseLink: "zotero://open-pdf/library/items/PDF001",
    });
    // YAML stays at top
    expect(injected1.startsWith("---\ntitle: Sudden Stops\ncitekey: calvo2020\n---\n")).toBe(true);
    // Controlled block sits right after frontmatter
    expect(injected1.indexOf(MEMORY_MD_START_MARKER)).toBeLessThan(injected1.indexOf("# 精读笔记"));
    // SR comment and block anchor untouched
    expect(injected1).toContain("<!--SR:!2026-05-01,4,250-->");
    expect(injected1).toContain("^my-anchor-1");

    // Re-injecting after facet update replaces existing block in-place without duplication
    const card2 = applyFacetUpdate(card, {
      facet: "critique_limits",
      content: "外部有效性受限 [p.28]。",
      source: "ai_refine",
      now: Date.UTC(2026, 3, 16),
    }).card;

    const injected2 = injectMemoryBlockIntoMarkdown(injected1, card2, {
      pdfOpenBaseLink: "zotero://open-pdf/library/items/PDF001",
    });
    expect(injected2.split(MEMORY_MD_START_MARKER)).toHaveLength(2);
    expect(injected2.split(MEMORY_MD_END_MARKER)).toHaveLength(2);
    expect(injected2).toContain("外部有效性受限");
    expect(injected2).toContain("<!--SR:!2026-05-01,4,250-->");
    expect(injected2).toContain("^my-anchor-1");
  });
});
