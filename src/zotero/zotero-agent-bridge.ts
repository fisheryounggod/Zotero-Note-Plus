/**
 * Bridge for sending selected Notes-Plus summary records into Zotero Agent
 * (`chat@zotero-mcp`) via its native Composer drop (`zotero/annotation`) and
 * input (`textarea.cin`) interfaces.
 */

import { formatSingleRecordMarkdown } from "../core/export";
import type { SummaryRecord } from "../core/summary-filter";

export const ZOTERO_AGENT_DROP_CHUNK_SIZE = 10;

export interface ZoteroAgentAnnotationPayload {
  attachmentItemID: number;
  id: string;
  type: string;
  pageLabel: string;
  text: string;
  comment: string;
}

export interface PreparedAgentPayload {
  annotationChunks: ZoteroAgentAnnotationPayload[][];
  annotationCount: number;
  fallbackText: string;
  fallbackCount: number;
}

export function prepareRecordsForZoteroAgent(
  records: readonly SummaryRecord[],
): PreparedAgentPayload {
  const annotations: ZoteroAgentAnnotationPayload[] = [];
  const fallbackRecords: SummaryRecord[] = [];

  for (const rec of records) {
    if (rec.annotationType !== "zotero-note" && rec.annotationType !== "log" && rec.attachmentID) {
      annotations.push({
        attachmentItemID: rec.attachmentID,
        id: rec.key || "",
        type: rec.annotationType,
        pageLabel: rec.pageLabel || "",
        text: rec.text || "",
        comment: rec.comment || "",
      });
    } else {
      fallbackRecords.push(rec);
    }
  }

  const annotationChunks: ZoteroAgentAnnotationPayload[][] = [];
  for (let i = 0; i < annotations.length; i += ZOTERO_AGENT_DROP_CHUNK_SIZE) {
    annotationChunks.push(annotations.slice(i, i + ZOTERO_AGENT_DROP_CHUNK_SIZE));
  }

  const fallbackText = fallbackRecords.length
    ? fallbackRecords.map((r) => formatSingleRecordMarkdown(r)).join("\n\n---\n\n")
    : "";

  return {
    annotationChunks,
    annotationCount: annotations.length,
    fallbackText,
    fallbackCount: fallbackRecords.length,
  };
}

export interface SendToZoteroAgentResult {
  ok: boolean;
  message: string;
  attachedChips: number;
  insertedTextCount: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getMainDocWindow(win?: Window | null): Window | null {
  const candidate = win || Zotero?.getMainWindow?.();
  if (candidate?.document?.getElementById("zmc-root")) return candidate;
  for (const w of Zotero?.getMainWindows?.() ?? []) {
    if (w?.document?.getElementById("zmc-root")) return w;
  }
  return candidate || null;
}

function getComposerElements(doc: Document): {
  composer: HTMLElement | null;
  textarea: HTMLTextAreaElement | null;
} {
  const rootHost = doc.getElementById("zmc-root") as HTMLElement | null;
  const shadow = rootHost?.shadowRoot;
  if (!shadow) return { composer: null, textarea: null };
  const composer = shadow.querySelector(".composer") as HTMLElement | null;
  const textarea = shadow.querySelector("textarea.cin") as HTMLTextAreaElement | null;
  return { composer, textarea };
}

function dispatchSyntheticAnnotationDrop(
  win: Window,
  composer: HTMLElement,
  chunk: ZoteroAgentAnnotationPayload[],
): void {
  const payload = JSON.stringify(chunk);
  const EventCtor = (win as any).Event || Event;
  const dropEv = new EventCtor("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(dropEv, "dataTransfer", {
    configurable: true,
    value: {
      files: [],
      items: [],
      types: ["zotero/annotation"],
      getData(type: string) {
        return type === "zotero/annotation" ? payload : "";
      },
    },
  });
  composer.dispatchEvent(dropEv);
}

/**
 * Opens Zotero Agent panel if hidden, attaches selected annotations as native
 * Zotero Agent context chips via its `zotero/annotation` drop interface, and
 * inserts any non-annotation notes directly into Zotero Agent's chat composer.
 */
export async function sendRecordsToZoteroAgent(
  records: readonly SummaryRecord[],
  preferredWin?: Window | null,
): Promise<SendToZoteroAgentResult> {
  if (!records.length) {
    return { ok: false, message: "请先选择要发送的笔记", attachedChips: 0, insertedTextCount: 0 };
  }

  const win = getMainDocWindow(preferredWin);
  const doc = win?.document;
  if (!win || !doc) {
    return { ok: false, message: "未找到 Zotero 主窗口", attachedChips: 0, insertedTextCount: 0 };
  }

  const rootHost = doc.getElementById("zmc-root");
  const panel = doc.getElementById("zmc-panel");
  const toggleBtn = doc.getElementById("zmc-toggle");

  if (!rootHost || !panel || !toggleBtn) {
    return {
      ok: false,
      message: "未检测到 Zotero Agent 插件，请先安装并启用 Zotero Agent",
      attachedChips: 0,
      insertedTextCount: 0,
    };
  }

  // Open Zotero Agent sidebar if currently closed
  const isOpen = !panel.hidden && toggleBtn.getAttribute("open") === "true";
  if (!isOpen) {
    const EventCtor = (win as any).Event || Event;
    toggleBtn.dispatchEvent(new EventCtor("command", { bubbles: true }));
  }

  // Wait for Zotero Agent's Shadow DOM composer to mount
  let { composer, textarea } = getComposerElements(doc);
  for (let attempt = 0; attempt < 60 && !composer; attempt += 1) {
    await sleep(50);
    ({ composer, textarea } = getComposerElements(doc));
  }

  if (!composer) {
    return {
      ok: false,
      message: "Zotero Agent 面板加载超时，请先手动打开一次 Zotero Agent 聊天栏",
      attachedChips: 0,
      insertedTextCount: 0,
    };
  }

  const prepared = prepareRecordsForZoteroAgent(records);

  // Dispatch chunks of up to 10 annotations through Zotero Agent's native drop interface
  for (let i = 0; i < prepared.annotationChunks.length; i += 1) {
    dispatchSyntheticAnnotationDrop(win, composer, prepared.annotationChunks[i]);
    if (i + 1 < prepared.annotationChunks.length) {
      await sleep(30);
    }
  }

  // Append any standalone/non-annotation notes into Zotero Agent's composer textarea
  if (prepared.fallbackText && textarea) {
    const existing = textarea.value.trim();
    textarea.value = existing
      ? `${existing}\n\n${prepared.fallbackText}`
      : prepared.fallbackText;
    const EventCtor = (win as any).Event || Event;
    textarea.dispatchEvent(new EventCtor("input", { bubbles: true }));
  }

  textarea?.focus?.();

  const total = prepared.annotationCount + (textarea ? prepared.fallbackCount : 0);
  return {
    ok: total > 0,
    message:
      total > 0
        ? `已发送 ${total} 条笔记到 Zotero Agent 聊天`
        : "未能写入 Zotero Agent 输入框",
    attachedChips: prepared.annotationCount,
    insertedTextCount: textarea ? prepared.fallbackCount : 0,
  };
}

/**
 * Inserts formatted text (such as a paper's Living Memory summary) into Zotero Agent's composer.
 */
export async function sendTextToZoteroAgent(
  text: string,
  preferredWin?: Window | null,
): Promise<{ ok: boolean; message: string }> {
  const clean = String(text ?? "").trim();
  if (!clean) {
    return { ok: false, message: "没有可发送的内容" };
  }
  const win = getMainDocWindow(preferredWin);
  const doc = win?.document;
  if (!win || !doc) {
    return { ok: false, message: "未找到 Zotero 主窗口" };
  }

  const rootHost = doc.getElementById("zmc-root");
  const panel = doc.getElementById("zmc-panel");
  const toggleBtn = doc.getElementById("zmc-toggle");
  if (!rootHost || !panel || !toggleBtn) {
    return { ok: false, message: "未检测到 Zotero Agent 插件" };
  }

  const isOpen = !panel.hidden && toggleBtn.getAttribute("open") === "true";
  if (!isOpen) {
    const EventCtor = (win as any).Event || Event;
    toggleBtn.dispatchEvent(new EventCtor("command", { bubbles: true }));
  }

  let { textarea } = getComposerElements(doc);
  for (let attempt = 0; attempt < 60 && !textarea; attempt += 1) {
    await sleep(50);
    ({ textarea } = getComposerElements(doc));
  }
  if (!textarea) {
    return { ok: false, message: "Zotero Agent 输入框未就绪" };
  }

  const existing = textarea.value.trim();
  textarea.value = existing ? `${existing}\n\n${clean}` : clean;
  const EventCtor = (win as any).Event || Event;
  textarea.dispatchEvent(new EventCtor("input", { bubbles: true }));
  textarea.focus();
  return { ok: true, message: "已将研究记忆发送到 Zotero Agent 输入框" };
}
