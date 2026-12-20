/**
 * Pure core helpers for Notes Summary's standalone AI side drawer & AI Translate:
 * - OpenAI-compatible `/chat/completions` endpoint normalization
 * - Academic translation direction detection & prompt construction
 * - Structured note-context formatting for single/multi-card AI discussions
 * - SSE stream delta parsing & reasoning-tag cleanup
 */

import type { SummaryRecord } from "./summary-filter";

export type AiTranslateTarget = "auto" | "zh" | "en";
export type AiQuickAction = "translate" | "summarize" | "critique" | "review" | "deepread";

export interface AiCustomPrompt {
  id: string;
  name: string;
  prompt: string;
}

export const DEFAULT_AI_SHORTCUT = "Shift+A";

export type AiMessageContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface AiApiMessage {
  role: string;
  content: string | AiMessageContentPart[];
}

export interface SummaryAiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  translateTarget: AiTranslateTarget;
  systemPrompt: string;
  /** Optional label when credentials/endpoint are inherited from another installed Zotero AI plugin */
  inheritedFrom?: string;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  mode?: "chat" | "translate";
  targetRecordUid?: string;
  streaming?: boolean;
  error?: boolean;
}

export const DEFAULT_AI_SYSTEM_PROMPT =
  "你是一位严谨、专业的学术研究助手（擅长经济学、金融学与社会科学文献精读）。请基于用户提供的文献摘录与批注，给出清晰、准确、结构化的中文学术回答（如用户指定英文则用英文回答）。保留专业术语与公式符号，不编造原文未给出的结论。";

/**
 * Normalizes an OpenAI-compatible base URL into a `/chat/completions` endpoint URL.
 */
export function normalizeChatCompletionsEndpoint(rawBaseUrl: string): string {
  const cleaned = String(rawBaseUrl ?? "").trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  if (/\/chat\/completions$/i.test(cleaned)) {
    return cleaned;
  }
  if (/\/v\d+(?:beta\d*)?(?:\/openai)?$/i.test(cleaned) || /\/openai$/i.test(cleaned)) {
    return `${cleaned}/chat/completions`;
  }
  return `${cleaned}/v1/chat/completions`;
}

/**
 * Detects whether a passage should be translated into Chinese (`to-zh`) or English (`to-en`).
 * When `target` is `"auto"`, texts with >= 25% CJK characters translate to academic English,
 * otherwise to academic Chinese.
 */
export function detectTranslationDirection(
  text: string,
  target: AiTranslateTarget = "auto",
): "to-zh" | "to-en" {
  if (target === "zh") return "to-zh";
  if (target === "en") return "to-en";
  const compact = String(text ?? "").replace(/\s+/g, "");
  if (!compact) return "to-zh";
  const cjkCount = (compact.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  return cjkCount / compact.length >= 0.25 ? "to-en" : "to-zh";
}

/**
 * Formats one or more SummaryRecords into clean structured context for LLM prompts.
 */
export function formatRecordsAsAiContext(records: readonly SummaryRecord[]): string {
  if (!records.length) return "";
  return records
    .map((rec, idx) => {
      const headerParts = [
        `[${idx + 1}]`,
        rec.parentTitle || "未命名文献",
        rec.authorDisplay || "",
        rec.year ? `(${rec.year})` : "",
        rec.pageLabel ? `p.${rec.pageLabel}` : "",
      ].filter(Boolean);
      const lines: string[] = [headerParts.join(" ")];
      if (rec.imagePath) {
        const imgLabel = rec.annotationType === "ink" ? "墨迹标注截图" : "原文区域截图";
        lines.push(`图片：[已附带${imgLabel}，请直接识别并结合图片内容回答]`);
      }
      if (rec.text.trim()) {
        lines.push(`摘录：${rec.text.trim()}`);
      }
      if (rec.comment.trim()) {
        lines.push(`批注：${rec.comment.trim()}`);
      }
      if (rec.tags.length) {
        lines.push(`标签：${rec.tags.map((t) => `#${t}`).join(" ")}`);
      }
      return lines.join("\n");
    })
    .join("\n\n---\n\n");
}

/**
 * Builds crisp academic translation messages for one or more records.
 * Outputs clean translation directly without conversational filler so it can be
 * written straight into Zotero annotation comments with one click.
 */
export function buildTranslationPrompt(
  records: readonly SummaryRecord[],
  target: AiTranslateTarget = "auto",
): { system: string; user: string; direction: "to-zh" | "to-en" } {
  const combinedSource = records
    .map((r) => r.text.trim() || r.comment.trim())
    .filter(Boolean)
    .join("\n");
  const hasImages = records.some((r) => Boolean(r.imagePath));
  const direction = detectTranslationDirection(combinedSource, target);

  const targetDesc =
    direction === "to-zh"
      ? "准确、流畅、符合学术期刊规范的中文"
      : "accurate, idiomatic academic English";

  const system =
    direction === "to-zh"
      ? "你是一位精通经济学、金融学与社会科学文献的资深学术翻译专家。请将用户提供的文献摘录或图片截图中的学术内容翻译为准确、流畅、符合中文顶刊表达规范的中文。要求：1）若附带图片，请先准确识别图中的英文文字、表格或数学公式再翻译；2）保留专有名词、变量符号、数字与 LaTeX 公式；3）直接输出译文，不要输出寒暄、解释或多余前缀。"
      : "You are an expert academic translator specializing in economics, finance, and social sciences. Translate the provided excerpt or image content into accurate, concise, publication-grade academic English. Preserve technical terms, variable symbols, numbers, and formulas. Output ONLY the translation without preamble or commentary.";

  if (records.length === 1) {
    const rec = records[0];
    const sourceText = rec.text.trim() || rec.comment.trim();
    const userLines = [
      `文献：《${rec.parentTitle || "未命名文献"}》${rec.pageLabel ? ` (p.${rec.pageLabel})` : ""}`,
      rec.imagePath && !sourceText
        ? `请识别附带截图中的全部文字、表格或公式，并翻译为${targetDesc}：`
        : rec.imagePath
          ? `请结合附带截图与以下文字内容，翻译为${targetDesc}：`
          : `请将以下内容翻译为${targetDesc}：`,
    ];
    if (sourceText) {
      userLines.push("", sourceText);
    }
    return { system, user: userLines.join("\n"), direction };
  }

  const numbered = records
    .map((r, idx) => {
      const sourceText = r.text.trim() || r.comment.trim();
      const body = sourceText
        ? r.imagePath
          ? `[附带截图]\n${sourceText}`
          : sourceText
        : r.imagePath
          ? "[请识别对应截图中的文字/表格/公式并翻译]"
          : "(无文字内容)";
      return `[${idx + 1}] 《${r.parentTitle || "未命名文献"}》${r.pageLabel ? ` p.${r.pageLabel}` : ""}\n${body}`;
    })
    .join("\n\n");

  const user = [
    `请将以下 ${records.length} 条文献摘录${hasImages ? "（含附带截图）" : ""}逐条翻译为${targetDesc}，保留 [序号] 编号以便对照：`,
    "",
    numbered,
  ].join("\n");
  return { system, user, direction };
}

/**
 * Builds user-facing quick-action prompts inside the Notes Summary AI side drawer.
 */
export function buildQuickActionPrompt(
  action: AiQuickAction,
  records: readonly SummaryRecord[],
  paperCount = 0,
): string {
  const noteCount = records.length;
  const totalCount = noteCount + paperCount;
  const targetLabel =
    paperCount > 0 && noteCount === 0
      ? paperCount > 1
        ? `这 ${paperCount} 篇文献`
        : "这篇文献"
      : paperCount > 0 && noteCount > 0
        ? `已附带的 ${paperCount} 篇文献与 ${noteCount} 条笔记`
        : noteCount > 1
          ? `这 ${noteCount} 条笔记`
          : "这条摘录";

  switch (action) {
    case "translate":
      return totalCount > 1
        ? `请逐条学术翻译已附带的 ${totalCount} 项内容。`
        : "请学术翻译当前附带内容。";
    case "deepread":
      return `请对${targetLabel}进行结构化深度学术解读，按以下维度清晰输出：1）研究问题与核心边际贡献；2）理论假说/传导机制；3）数据来源、样本与实证识别策略（含内生性处理）；4）核心实证结果与稳健性发现；5）研究局限与可借鉴/可延伸方向。`;
    case "summarize":
      return totalCount > 1
        ? `请提炼${targetLabel}的核心要点、关键结论与共性/差异（用分点列出）。`
        : `请用 3-5 个精炼要点总结${targetLabel}的核心含义与学术价值。`;
    case "critique":
      return totalCount > 1
        ? `请横向对比${targetLabel}之间的论证逻辑、研究设计、识别假设与机制分析，指出关键分歧与值得追问之处。`
        : `请从顶刊审稿人视角分析${targetLabel}的理论机制或实证识别逻辑，指出潜在内生性/局限及可延伸问题。`;
    case "review":
      return totalCount > 1
        ? `请将${targetLabel}整合改写为一段连贯的中文学术文献综述段落，合理衔接各篇文献观点并标注作者与年份。`
        : `请将${targetLabel}改写为可直接用于学术论文文献综述的一段流畅表述，并注明文献出处。`;
  }
}

/**
 * Parses serialized custom prompts JSON safely from Zotero preferences.
 */
export function parseCustomPrompts(raw: string | null | undefined): AiCustomPrompt[] {
  if (!raw || typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: AiCustomPrompt[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const name = String((entry as any).name || "").trim().replace(/^#+/, "");
      const prompt = String((entry as any).prompt || "").trim();
      const id = String((entry as any).id || `cp-${out.length + 1}`).trim();
      if (!name || !prompt || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name, prompt });
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeCustomPrompts(prompts: readonly AiCustomPrompt[]): string {
  return JSON.stringify(
    prompts.map((p) => ({
      id: p.id,
      name: p.name.trim().replace(/^#+/, ""),
      prompt: p.prompt.trim(),
    })),
  );
}

/**
 * Expands Zotero-GPT-style `#PromptName [extra instruction]` input if the leading `#tag`
 * matches a saved custom prompt.
 */
export function resolveCustomPromptInvocation(
  input: string,
  customPrompts: readonly AiCustomPrompt[],
): { matched?: AiCustomPrompt; expandedPrompt: string } {
  const trimmed = String(input ?? "").trim();
  const m = trimmed.match(/^#([^\s]+)(?:\s+([\s\S]+))?$/);
  if (!m) return { expandedPrompt: trimmed };
  const tagName = m[1].toLowerCase();
  const extra = (m[2] || "").trim();
  const found = customPrompts.find((p) => p.name.toLowerCase() === tagName);
  if (!found) return { expandedPrompt: trimmed };
  const expanded = extra ? `${found.prompt}\n\n补充要求：${extra}` : found.prompt;
  return { matched: found, expandedPrompt: expanded };
}

/**
 * Parses a single SSE line from an OpenAI-compatible streaming response.
 */
export function parseSseDeltaChunk(rawLine: string): { content?: string; done?: boolean } {
  const line = String(rawLine ?? "").trim();
  if (!line || line.startsWith(":")) return {};
  if (!line.startsWith("data:")) return {};
  const payload = line.slice(5).trim();
  if (!payload) return {};
  if (payload === "[DONE]") return { done: true };
  try {
    const parsed = JSON.parse(payload);
    const delta = parsed?.choices?.[0]?.delta;
    if (typeof delta?.content === "string" && delta.content.length > 0) {
      return { content: delta.content };
    }
    const msgContent = parsed?.choices?.[0]?.message?.content;
    if (typeof msgContent === "string" && msgContent.length > 0) {
      return { content: msgContent };
    }
  } catch {
    // ignore partial/malformed JSON chunks
  }
  return {};
}

/**
 * Strips `<think>...</think>` (and `<thinking>` / `<thought>` / `<reasoning>`) reasoning blocks,
 * including unclosed trailing blocks while a reasoning model is still streaming.
 */
export function stripThinkTags(text: string): string {
  return String(text ?? "")
    .replace(/<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>\s*/gi, "")
    .replace(/<(think|thinking|thought|reasoning)>[\s\S]*$/gi, "")
    .trim();
}

/**
 * Encodes binary image bytes into a `data:<mime>;base64,...` URI safely in chunks
 * (avoiding call-stack limits on large screenshots).
 */
export function bytesToBase64DataUrl(bytes: Uint8Array, filePath?: string): string {
  const ext = String(filePath || "")
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/)?.[1];
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "webp"
        ? "image/webp"
        : ext === "gif"
          ? "image/gif"
          : "image/png";

  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  const b64 =
    typeof btoa === "function"
      ? btoa(binary)
      : (globalThis as any).Buffer?.from(bytes).toString("base64") || "";
  return `data:${mime};base64,${b64}`;
}

/**
 * Builds either a plain string or an OpenAI-compatible multimodal content array
 * containing text + `image_url` parts when screenshots are attached.
 */
export function buildMultimodalUserContent(
  textPrompt: string,
  imageDataUrls: readonly string[],
): string | AiMessageContentPart[] {
  const validImages = imageDataUrls.filter((u) => /^data:image\/[a-z0-9.+-]+;base64,/i.test(u));
  if (!validImages.length) return textPrompt;
  return [
    { type: "text", text: textPrompt },
    ...validImages.map((url) => ({
      type: "image_url" as const,
      image_url: { url },
    })),
  ];
}
