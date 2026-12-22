/**
 * Pure core logic for Living Paper Memory Card (研究记忆):
 * - 6 standard cognitive facets (aligned with PaperForge) + custom facets
 * - Refine-Don't-Append revision management & rollback history
 * - Cross-session AI prior memory formatting & incremental refine proposal parsing
 * - Line-level diffing for revision comparison & AI proposal review
 * - Idempotent Obsidian-compatible Markdown Callout mirroring (preserving YAML & <!--SR:...-->)
 */

export type MemoryStandardFacetKey =
  | "overview"
  | "idea_logic"
  | "methods_params"
  | "research_craft"
  | "critique_limits"
  | "my_connection";

export type MemoryUpdateSource =
  | "manual"
  | "ai_refine"
  | "annotation"
  | "md_sync"
  | "restore";

export interface MemoryFacetDef {
  facet: MemoryStandardFacetKey;
  label: string;
  placeholder: string;
  hint: string;
}

export const MEMORY_STANDARD_FACETS: readonly MemoryFacetDef[] = [
  {
    facet: "overview",
    label: "文章概览",
    placeholder: "用 1–3 句话高密度概括本文核心科学问题、研究路径与主要结论…",
    hint: "核心研究问题、方法路径与主结论（1–3 句话）",
  },
  {
    facet: "idea_logic",
    label: "研究思路与逻辑链",
    placeholder: "记录核心假说、理论推导/论证骨架、关键机制跃迁与主结论…",
    hint: "核心假说、论证骨架与关键机制跃迁",
  },
  {
    facet: "methods_params",
    label: "实验技术与关键参数",
    placeholder: "记录模型设定、样本/识别策略、关键参数、实验条件与复现坑点…",
    hint: "模型/样本、关键参数、识别策略与对照设定",
  },
  {
    facet: "research_craft",
    label: "研究技巧与巧思",
    placeholder: "记录巧妙的研究设计、安慰剂/稳健性检验思路或图表呈现技巧…",
    hint: "设计巧思、稳健性检验思路与图表技巧",
  },
  {
    facet: "critique_limits",
    label: "硬伤、边界与存疑",
    placeholder: "记录样本/机制适用边界、逻辑跳跃、内生性漏洞与待核查疑问…",
    hint: "假设边界、逻辑漏洞与审稿级质疑点",
  },
  {
    facet: "my_connection",
    label: "课题迁移与灵感",
    placeholder: "记录与当前研究课题、论文框架、实证方案或潜在引用的具体关联…",
    hint: "与个人研究课题、方法迁移或引用的具体关联",
  },
];

export const MEMORY_MAX_CONTENT_CHARS = 4000;
export const MEMORY_MAX_HISTORY_PER_FACET = 30;
export const MEMORY_MD_START_MARKER = "<!-- notesplus-memory:start -->";
export const MEMORY_MD_END_MARKER = "<!-- notesplus-memory:end -->";

export interface PaperMemoryFacet {
  facet: string;
  label?: string;
  content: string;
  revision: number;
  updatedAt: number;
  source: MemoryUpdateSource;
}

export interface PaperMemoryRevision {
  revision: number;
  content: string;
  createdAt: number;
  source: MemoryUpdateSource;
  note?: string;
}

export interface PaperMemoryCard {
  paperKey: string;
  itemKey: string;
  libraryID: number;
  doi?: string;
  citekey?: string;
  title: string;
  facets: Record<string, PaperMemoryFacet>;
  history: Record<string, PaperMemoryRevision[]>;
  updatedAt: number;
}

export interface MemoryCardMetaInput {
  paperKey: string;
  itemKey: string;
  libraryID: number;
  doi?: string;
  citekey?: string;
  title: string;
}

export interface MemoryFacetProposal {
  facet: string;
  label?: string;
  content: string;
  reason?: string;
  previousContent: string;
  previousRevision: number;
}

export interface DiffLine {
  type: "same" | "added" | "removed";
  text: string;
}

export function normalizeFacetSlug(raw: string): string {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  return cleaned.slice(0, 32);
}

export function getStandardFacetDef(facet: string): MemoryFacetDef | undefined {
  return MEMORY_STANDARD_FACETS.find((f) => f.facet === facet);
}

export function getFacetDisplayLabel(facet: string, customLabel?: string): string {
  const std = getStandardFacetDef(facet);
  if (std) return std.label;
  if (customLabel?.trim()) return customLabel.trim();
  return facet;
}

export function getUpdateSourceLabel(source: MemoryUpdateSource): string {
  switch (source) {
    case "ai_refine":
      return "AI 融合";
    case "annotation":
      return "批注提炼";
    case "md_sync":
      return "MD 同步";
    case "restore":
      return "版本恢复";
    case "manual":
    default:
      return "手动编辑";
  }
}

export function createEmptyMemoryCard(
  meta: MemoryCardMetaInput,
  now = Date.now(),
): PaperMemoryCard {
  return {
    paperKey: meta.paperKey,
    itemKey: meta.itemKey,
    libraryID: meta.libraryID,
    doi: meta.doi?.trim() || undefined,
    citekey: meta.citekey?.trim() || undefined,
    title: meta.title?.trim() || "未命名文献",
    facets: {},
    history: {},
    updatedAt: now,
  };
}

export function countPopulatedFacets(card: PaperMemoryCard | null | undefined): number {
  if (!card?.facets) return 0;
  let count = 0;
  for (const f of Object.values(card.facets)) {
    if (f?.content?.trim()) count += 1;
  }
  return count;
}

export function listOrderedFacets(card: PaperMemoryCard | null | undefined): PaperMemoryFacet[] {
  if (!card?.facets) return [];
  const ordered: PaperMemoryFacet[] = [];
  const seen = new Set<string>();
  for (const def of MEMORY_STANDARD_FACETS) {
    const entry = card.facets[def.facet];
    if (entry?.content?.trim()) {
      ordered.push(entry);
      seen.add(def.facet);
    }
  }
  const customs = Object.values(card.facets)
    .filter((f) => f && !seen.has(f.facet) && f.content?.trim())
    .sort((a, b) => b.updatedAt - a.updatedAt);
  ordered.push(...customs);
  return ordered;
}

function getNextRevisionNumber(card: PaperMemoryCard, facet: string): number {
  const curRev = card.facets[facet]?.revision ?? 0;
  const histMax = (card.history[facet] ?? []).reduce(
    (max, item) => Math.max(max, Number(item.revision) || 0),
    0,
  );
  return Math.max(curRev, histMax) + 1;
}

export function applyFacetUpdate(
  card: PaperMemoryCard,
  input: {
    facet: string;
    label?: string;
    content: string;
    source: MemoryUpdateSource;
    note?: string;
    now?: number;
  },
): { card: PaperMemoryCard; changed: boolean; revision: number } {
  const now = input.now ?? Date.now();
  const facetKey = getStandardFacetDef(input.facet)
    ? input.facet
    : normalizeFacetSlug(input.facet) || input.facet.trim();
  const normalizedContent = String(input.content ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, MEMORY_MAX_CONTENT_CHARS);

  if (!facetKey || !normalizedContent) {
    return { card, changed: false, revision: card.facets[facetKey]?.revision ?? 0 };
  }

  const prev = card.facets[facetKey];
  if (
    prev &&
    prev.content.trim() === normalizedContent &&
    (input.label === undefined || prev.label === input.label)
  ) {
    return { card, changed: false, revision: prev.revision };
  }

  const nextRev = getNextRevisionNumber(card, facetKey);
  const stdDef = getStandardFacetDef(facetKey);
  const resolvedLabel = stdDef
    ? stdDef.label
    : input.label?.trim() || prev?.label || facetKey;

  const nextFacet: PaperMemoryFacet = {
    facet: facetKey,
    label: stdDef ? undefined : resolvedLabel,
    content: normalizedContent,
    revision: nextRev,
    updatedAt: now,
    source: input.source,
  };

  const prevHistory = card.history[facetKey] ?? [];
  const nextHistory: PaperMemoryRevision[] = [
    {
      revision: nextRev,
      content: normalizedContent,
      createdAt: now,
      source: input.source,
      note: input.note?.trim() || undefined,
    },
    ...prevHistory,
  ].slice(0, MEMORY_MAX_HISTORY_PER_FACET);

  const nextCard: PaperMemoryCard = {
    ...card,
    facets: {
      ...card.facets,
      [facetKey]: nextFacet,
    },
    history: {
      ...card.history,
      [facetKey]: nextHistory,
    },
    updatedAt: now,
  };

  return { card: nextCard, changed: true, revision: nextRev };
}

export function clearFacetFromCard(
  card: PaperMemoryCard,
  facet: string,
  now = Date.now(),
): { card: PaperMemoryCard; changed: boolean } {
  if (!card.facets[facet]) {
    return { card, changed: false };
  }
  const nextFacets = { ...card.facets };
  delete nextFacets[facet];
  return {
    card: {
      ...card,
      facets: nextFacets,
      updatedAt: now,
    },
    changed: true,
  };
}

export function restoreFacetRevision(
  card: PaperMemoryCard,
  facet: string,
  targetRevision: number,
  now = Date.now(),
): { card: PaperMemoryCard; changed: boolean; revision: number } {
  const hist = card.history[facet] ?? [];
  const target = hist.find((h) => h.revision === targetRevision);
  if (!target) {
    return { card, changed: false, revision: card.facets[facet]?.revision ?? 0 };
  }
  return applyFacetUpdate(card, {
    facet,
    label: card.facets[facet]?.label,
    content: target.content,
    source: "restore",
    note: `恢复至 r${targetRevision}`,
    now,
  });
}

export function formatMemoryCardForAiContext(
  card: PaperMemoryCard | null | undefined,
): string {
  if (!card) return "";
  const ordered = listOrderedFacets(card);
  if (!ordered.length) return "";
  const lines = [
    `【该文献既有研究记忆（${ordered.length}/6 维 · 请在此认知基线上深化，若发现原文反例请明确纠偏）】`,
  ];
  for (const item of ordered) {
    const label = getFacetDisplayLabel(item.facet, item.label);
    lines.push(`- **${label}** (r${item.revision}): ${item.content}`);
  }
  return lines.join("\n");
}

export function buildMemoryRefinePrompt(params: {
  title: string;
  card: PaperMemoryCard | null | undefined;
  paperContextText?: string;
  recordsContextText?: string;
  chatTranscript?: string;
  targetFacet?: string;
  targetLabel?: string;
  annotationSnippet?: string;
  focusInstruction?: string;
}): { system: string; user: string } {
  const system = [
    "你是学术文献「研究记忆（Living Paper Memory Card）」提炼专家。",
    "严格遵循 Refine-Don't-Append（融合演化，而非追加聊天流水账）原则：",
    "1. 如果目标维度已有旧记忆，必须将「旧记忆 + 本次新增发现/纠偏」重写融合成一段高信息密度摘要（建议 2–6 句中文，上限 1500 字），自然承接既有认知并修正过时判断；",
    "2. 仅输出在本次材料/讨论中真正有实质增益或纠偏的维度；没有新增信息且无须更新的维度不要输出；",
    "3. 关键数据、参数、页码或图表来源务必保留或标注来源，如 [p.12] 或 [Sec. 3 / Fig. 2]；严禁编造原文未给出的结论；",
    "4. 必须严格输出合法 JSON（不要附加解释性前后缀），格式为：",
    '{"proposals":[{"facet":"overview|idea_logic|methods_params|research_craft|critique_limits|my_connection","content":"融合后的完整文本","reason":"本次新增/修正了什么（1句话）"}]}',
  ].join("\n");

  const existingOrdered = listOrderedFacets(params.card);
  const existingBlock = existingOrdered.length
    ? existingOrdered
        .map(
          (f) =>
            `- \`${f.facet}\` (${getFacetDisplayLabel(f.facet, f.label)}, r${f.revision}): ${f.content}`,
        )
        .join("\n")
    : "（暂无任何已记录维度）";

  const sections: string[] = [
    `目标文献：《${params.title || params.card?.title || "未命名文献"}》`,
    `### 既有研究记忆\n${existingBlock}`,
  ];

  if (params.targetFacet) {
    const label = getFacetDisplayLabel(params.targetFacet, params.targetLabel);
    sections.push(
      `### 本次指定聚焦维度\n请仅围绕 \`${params.targetFacet}\`（${label}）生成一条融合提案。`,
    );
  }
  if (params.annotationSnippet?.trim()) {
    sections.push(`### 新增批注 / 原文摘录\n${params.annotationSnippet.trim()}`);
  }
  if (params.recordsContextText?.trim()) {
    sections.push(`### 已附带批注记录\n${params.recordsContextText.trim().slice(0, 8000)}`);
  }
  if (params.paperContextText?.trim()) {
    sections.push(`### 文献原文 / 译文背景\n${params.paperContextText.trim().slice(0, 14000)}`);
  }
  if (params.chatTranscript?.trim()) {
    sections.push(`### 本次 AI 讨论要点\n${params.chatTranscript.trim().slice(0, 10000)}`);
  }
  if (params.focusInstruction?.trim()) {
    sections.push(`### 用户补充要求\n${params.focusInstruction.trim()}`);
  }

  return { system, user: sections.join("\n\n") };
}

function extractJsonTextCandidate(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>/gi, "")
    .trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const objStart = cleaned.indexOf("{");
  const arrStart = cleaned.indexOf("[");
  const start =
    objStart >= 0 && arrStart >= 0
      ? Math.min(objStart, arrStart)
      : Math.max(objStart, arrStart);
  if (start >= 0) {
    const endObj = cleaned.lastIndexOf("}");
    const endArr = cleaned.lastIndexOf("]");
    const end = Math.max(endObj, endArr);
    if (end > start) {
      return cleaned.slice(start, end + 1);
    }
  }
  return cleaned;
}

export function parseMemoryRefineProposals(
  rawAiText: string,
  card: PaperMemoryCard | null | undefined,
): MemoryFacetProposal[] {
  const candidate = extractJsonTextCandidate(rawAiText);
  if (!candidate) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return [];
  }

  const list: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.proposals)
      ? parsed.proposals
      : Array.isArray(parsed?.facets)
        ? parsed.facets
        : parsed && typeof parsed === "object" && parsed.facet && parsed.content
          ? [parsed]
          : [];

  const proposals: MemoryFacetProposal[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rawFacet = String(item.facet || "").trim();
    if (!rawFacet) continue;
    const facet = getStandardFacetDef(rawFacet)
      ? rawFacet
      : normalizeFacetSlug(rawFacet);
    if (!facet || seen.has(facet)) continue;

    const content = String(item.content || "")
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, MEMORY_MAX_CONTENT_CHARS);
    if (!content) continue;

    const existing = card?.facets?.[facet];
    if (existing && existing.content.trim() === content) continue;

    seen.add(facet);
    proposals.push({
      facet,
      label: item.label ? String(item.label).trim() : existing?.label,
      content,
      reason: item.reason ? String(item.reason).trim() : undefined,
      previousContent: existing?.content || "",
      previousRevision: existing?.revision || 0,
    });
  }

  return proposals;
}

export function computeSimpleLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = String(oldText ?? "").split("\n");
  const newLines = String(newText ?? "").split("\n");
  if (!oldText.trim()) {
    return newLines.filter((l) => l.length > 0).map((text) => ({ type: "added", text }));
  }
  if (!newText.trim()) {
    return oldLines.filter((l) => l.length > 0).map((text) => ({ type: "removed", text }));
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      diff.push({ type: "same", text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: "removed", text: oldLines[i] });
      i++;
    } else {
      diff.push({ type: "added", text: newLines[j] });
      j++;
    }
  }
  while (i < m) {
    diff.push({ type: "removed", text: oldLines[i++] });
  }
  while (j < n) {
    diff.push({ type: "added", text: newLines[j++] });
  }
  return diff;
}

export interface PageRefMatch {
  raw: string;
  page: string;
}

export function extractPageReferences(text: string): PageRefMatch[] {
  const seen = new Set<string>();
  const matches: PageRefMatch[] = [];
  const re =
    /\[p\.?\s*(\d{1,4})(?:\s*\/[^\]]*)?\]|(?:^|[\s(（])p\.?\s*(\d{1,4})(?=$|[\s.,;:)）\]，。；：、])|第\s*(\d{1,4})\s*页/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(text ?? ""))) !== null) {
    const page = m[1] || m[2] || m[3];
    if (!page || seen.has(page)) continue;
    seen.add(page);
    matches.push({ raw: m[0].trim(), page });
  }
  return matches;
}

function formatDateYmd(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatShortDateMd(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function linkifyPageRefsForMarkdown(
  content: string,
  pdfOpenBaseLink?: string,
): string {
  if (!pdfOpenBaseLink) return content;
  return content.replace(
    /\[p\.?\s*(\d{1,4})(\s*\/[^\]]*)?\]/gi,
    (_full, page: string, extra?: string) => {
      const label = extra ? `p.${page}${extra}` : `p.${page}`;
      const sep = pdfOpenBaseLink.includes("?") ? "&" : "?";
      return `[${label}](${pdfOpenBaseLink}${sep}page=${encodeURIComponent(page)})`;
    },
  );
}

export function renderMemoryMarkdownBlock(
  card: PaperMemoryCard,
  options: { pdfOpenBaseLink?: string } = {},
): string {
  const ordered = listOrderedFacets(card);
  if (!ordered.length) return "";
  const updatedStr = formatDateYmd(card.updatedAt || Date.now());
  const lines: string[] = [
    MEMORY_MD_START_MARKER,
    `> [!abstract]- 研究记忆 · Living Memory (${ordered.length}/6 · 更新于 ${updatedStr})`,
  ];

  for (const facet of ordered) {
    const label = getFacetDisplayLabel(facet.facet, facet.label);
    const body = linkifyPageRefsForMarkdown(
      facet.content.replace(/\n+/g, " "),
      options.pdfOpenBaseLink,
    );
    lines.push(`> - **${label} (r${facet.revision})**：${body}`);
  }
  lines.push(MEMORY_MD_END_MARKER);
  return lines.join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Idempotently injects or updates the controlled Living Memory callout block
 * inside a Markdown file, right after YAML frontmatter (if any) without
 * disturbing any user headings, prose, or `<!--SR:...-->` spaced-repetition lines.
 */
export function injectMemoryBlockIntoMarkdown(
  rawMarkdown: string,
  card: PaperMemoryCard,
  options: { pdfOpenBaseLink?: string } = {},
): string {
  const normalized = String(rawMarkdown ?? "").replace(/\r\n?/g, "\n");
  const block = renderMemoryMarkdownBlock(card, options);

  const markerRe = new RegExp(
    `\\n?${escapeRegExp(MEMORY_MD_START_MARKER)}[\\s\\S]*?${escapeRegExp(MEMORY_MD_END_MARKER)}\\n?`,
    "m",
  );

  if (!block) {
    if (!markerRe.test(normalized)) return normalized;
    return normalized.replace(markerRe, "\n").replace(/\n{3,}/g, "\n\n").trimStart();
  }

  if (markerRe.test(normalized)) {
    return normalized.replace(markerRe, (matched) => {
      const prefix = matched.startsWith("\n") ? "\n" : "";
      const suffix = matched.endsWith("\n") ? "\n" : "";
      return `${prefix}${block}${suffix}`;
    });
  }

  // Insert right after YAML frontmatter if present
  const fmMatch = normalized.match(/^---\n[\s\S]*?\n---\n?/);
  if (fmMatch) {
    const fm = fmMatch[0].endsWith("\n") ? fmMatch[0] : `${fmMatch[0]}\n`;
    const rest = normalized.slice(fmMatch[0].length).replace(/^\n+/, "");
    return rest ? `${fm}\n${block}\n\n${rest}` : `${fm}\n${block}\n`;
  }

  const trimmed = normalized.replace(/^\n+/, "");
  return trimmed ? `${block}\n\n${trimmed}` : `${block}\n`;
}
