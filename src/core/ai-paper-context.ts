/**
 * Pure core helpers for multi-select Zotero item / attachment AI interpretation:
 * - Parses EasyRead translated `paper.json` (preferring Chinese translated blocks + glossary)
 * - Formats multi-paper metadata, PDF full-text excerpts, EasyRead translations,
 *   and Markdown/Zotero notes within a clean token/character budget.
 */

export type AiPaperSourceKind = "easyread" | "pdf" | "markdown" | "note" | "metadata";

export interface AiPaperContextItem {
  uid: string;
  itemID: number;
  regularItemID?: number;
  regularItemKey?: string;
  title: string;
  authors: string;
  year: string;
  publication: string;
  doi: string;
  abstract: string;
  tags: string[];
  sourceKind: AiPaperSourceKind;
  sourceLabel: string;
  extractedText: string;
  memorySummary?: string;
  memoryFacetCount?: number;
}

export interface ParsedEasyReadPaper {
  titleZh: string;
  titleEn: string;
  authors: string;
  year: string;
  venue: string;
  text: string;
  translatedBlockCount: number;
  totalBlockCount: number;
}

/**
 * Parses an EasyRead `paper.json` document (schema v1/v2) into clean readable Markdown text,
 * prioritizing translated Chinese blocks (`zh`) and falling back to original (`en`) when needed,
 * plus key glossary entries.
 */
export function extractTextFromEasyReadPaperJson(
  rawJson: string,
  maxChars = 18000,
): ParsedEasyReadPaper | null {
  try {
    const data = JSON.parse(rawJson);
    if (!data || typeof data !== "object") return null;

    const meta = data.meta || {};
    const titleZh = String(meta.title_zh || "").trim();
    const titleEn = String(meta.title_en || "").trim();
    const authors = String(meta.authors || "").trim();
    const year = String(meta.year || meta.date || "").trim();
    const venue = String(meta.venue || "").trim();

    const blocks: any[] = Array.isArray(data.blocks) ? data.blocks : [];
    const lines: string[] = [];
    let translatedBlockCount = 0;
    let totalChars = 0;

    const pushLine = (line: string): boolean => {
      const clean = line.trim();
      if (!clean) return true;
      if (totalChars + clean.length + 2 > maxChars) {
        const remaining = maxChars - totalChars;
        if (remaining > 120) {
          lines.push(`${clean.slice(0, remaining)}…（已按长度截断）`);
          totalChars = maxChars;
        }
        return false;
      }
      lines.push(clean);
      totalChars += clean.length + 2;
      return true;
    };

    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      const type = String(block.type || "").toLowerCase();
      if (type === "reference" || type === "references" || type === "footer" || type === "header") {
        continue;
      }
      const zh = String(block.zh || "").trim();
      const en = String(block.en || "").trim();
      if (zh) translatedBlockCount += 1;
      const body = zh || en;
      if (!body) continue;

      let formatted = body;
      if (type === "heading") {
        const level = Math.max(1, Math.min(4, Number(block.level) || 2));
        const numPrefix = block.num ? `${String(block.num).trim()} ` : "";
        formatted = `${"#".repeat(level)} ${numPrefix}${body}`;
      } else if (type === "equation" || type === "math") {
        formatted = `$$${body}$$`;
      } else if (type === "caption") {
        formatted = `[图表说明] ${body}`;
      }

      if (!pushLine(formatted)) break;
    }

    // Append concise glossary if space remains
    const glossary: any[] = Array.isArray(data.glossary) ? data.glossary : [];
    if (glossary.length > 0 && totalChars + 200 < maxChars) {
      const terms = glossary
        .slice(0, 25)
        .map((g) => {
          const en = String(g?.en || "").trim();
          const zh = String(g?.zh || "").trim();
          return en && zh ? `${en} = ${zh}` : "";
        })
        .filter(Boolean);
      if (terms.length) {
        pushLine(`## 术语表\n${terms.join("；")}`);
      }
    }

    return {
      titleZh,
      titleEn,
      authors,
      year,
      venue,
      text: lines.join("\n\n").trim(),
      translatedBlockCount,
      totalBlockCount: blocks.length,
    };
  } catch {
    return null;
  }
}

/**
 * Formats one or more selected Zotero literature items / attachments into structured
 * prompt context with fair per-paper budget allocation.
 */
export function formatPaperContextsForAi(
  items: readonly AiPaperContextItem[],
  maxTotalChars = 32000,
): string {
  if (!items.length) return "";
  const perItemTextBudget = Math.max(
    2400,
    Math.floor((maxTotalChars - items.length * 600) / items.length),
  );

  return items
    .map((item, idx) => {
      const header = [
        `[文献 ${idx + 1}]`,
        item.title || "未命名文献",
        item.year ? `(${item.year})` : "",
        `[${item.sourceLabel}]`,
      ]
        .filter(Boolean)
        .join(" ");

      const parts: string[] = [header];
      if (item.authors) parts.push(`作者：${item.authors}`);
      if (item.publication) parts.push(`期刊/来源：${item.publication}`);
      if (item.doi) parts.push(`DOI：${item.doi}`);
      if (item.tags.length) parts.push(`标签：${item.tags.map((t) => `#${t}`).join(" ")}`);
      if (item.memorySummary?.trim()) {
        parts.push(item.memorySummary.trim());
      }
      if (item.abstract) parts.push(`摘要：${item.abstract}`);
      if (item.extractedText.trim()) {
        const raw = item.extractedText.trim();
        const clipped =
          raw.length > perItemTextBudget
            ? `${raw.slice(0, perItemTextBudget)}\n…（正文已按 ${perItemTextBudget} 字符截断）`
            : raw;
        parts.push(`正文内容（${item.sourceLabel}）：\n${clipped}`);
      }
      return parts.join("\n");
    })
    .join("\n\n====================\n\n");
}
