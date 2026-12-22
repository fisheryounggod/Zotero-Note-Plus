/**
 * Standalone resizable side-by-side AI Drawer for both Zotero Main Window (Global AI Sidebar)
 * and Notes Summary tab.
 *
 * Capabilities:
 * - Multi-select Zotero items / PDF full-text / EasyRead translated docs (`~/EasyRead/library/<sha12>/paper.json`)
 * - Single/multi Notes Summary annotations + multimodal Vision screenshot recognition
 * - Built-in academic quick actions (AI Translate, Deep Read, Summarize, Critique, Review)
 * - Zotero-GPT-inspired Custom Prompt Manager (`#PromptName` quick buttons & inline `#Tag` invocation)
 * - OpenAI-compatible SSE streaming with `<think>` filtering, Markdown + KaTeX math rendering,
 *   and one-click "写入批注" / "复制".
 */

import { AiPaperContextItem, formatPaperContextsForAi } from "../core/ai-paper-context";
import { renderMarkdownInto } from "../core/markdown";
import {
  buildMemoryRefinePrompt,
  countPopulatedFacets,
  formatMemoryCardForAiContext,
  getFacetDisplayLabel,
  MemoryFacetProposal,
  PaperMemoryCard,
  parseMemoryRefineProposals,
} from "../core/paper-memory";
import { getRawPref, onPrefChange, setRawPref } from "../core/prefs";
import {
  AiApiMessage,
  AiChatMessage,
  AiCustomPrompt,
  AiQuickAction,
  AiTranslateTarget,
  buildMultimodalUserContent,
  buildQuickActionPrompt,
  buildTranslationPrompt,
  bytesToBase64DataUrl,
  DEFAULT_AI_SYSTEM_PROMPT,
  formatRecordsAsAiContext,
  normalizeChatCompletionsEndpoint,
  parseCustomPrompts,
  parseSseDeltaChunk,
  resolveCustomPromptInvocation,
  serializeCustomPrompts,
  stripThinkTags,
  SummaryAiConfig,
} from "../core/summary-ai";
import type { SummaryRecord } from "../core/summary-filter";
import {
  AiContextLoadMode,
  loadSelectedZoteroItemsForAi,
  loadSingleItemContextForAi,
} from "./ai-context-loader";
import { copyTextToClipboard } from "./annotation-store";
import type { PaperMemoryStore } from "./paper-memory-store";

const HTML_NS = "http://www.w3.org/1999/xhtml";

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  return node;
}

function readZoteroGlobalPref(fullPrefKey: string): string {
  try {
    if (typeof Zotero !== "undefined" && Zotero.Prefs?.get) {
      const val = Zotero.Prefs.get(fullPrefKey, true);
      if (typeof val === "string") return val.trim();
    }
  } catch {
    // ignore outside Zotero
  }
  return "";
}

/**
 * Resolves the effective AI configuration for Notes-Plus AI drawers.
 * Uses Notes-Plus's own `ai.*` preferences when set, or falls back to already-configured
 * OpenAI-compatible credentials in Zotero (e.g. AI4Paper) at runtime.
 */
export function getEffectiveSummaryAiConfig(): SummaryAiConfig {
  const ownBaseUrl = String(getRawPref("ai.baseUrl", "") || "").trim();
  const ownApiKey = String(getRawPref("ai.apiKey", "") || "").trim();
  const ownModel = String(getRawPref("ai.model", "") || "").trim();
  const rawTarget = String(getRawPref("ai.translateTarget", "auto") || "auto").trim();
  const translateTarget: AiTranslateTarget =
    rawTarget === "zh" || rawTarget === "en" ? rawTarget : "auto";
  const systemPrompt =
    String(getRawPref("ai.systemPrompt", "") || "").trim() || DEFAULT_AI_SYSTEM_PROMPT;

  if (ownBaseUrl && ownApiKey && ownModel) {
    return {
      baseUrl: ownBaseUrl,
      apiKey: ownApiKey,
      model: ownModel,
      translateTarget,
      systemPrompt,
    };
  }

  const fallbackBaseUrl = readZoteroGlobalPref("extensions.zotero.ai4paper.aiBaseUrl");
  const fallbackApiKey = readZoteroGlobalPref("extensions.zotero.ai4paper.aiApiKey");
  const fallbackModel = readZoteroGlobalPref("extensions.zotero.ai4paper.aiModel");

  const useFallback = Boolean(!ownApiKey && fallbackBaseUrl && fallbackApiKey && fallbackModel);
  return {
    baseUrl: ownBaseUrl || fallbackBaseUrl || "https://api.openai.com/v1",
    apiKey: ownApiKey || fallbackApiKey,
    model: ownModel || fallbackModel || "gpt-4o-mini",
    translateTarget,
    systemPrompt,
    inheritedFrom: useFallback ? "AI4Paper" : undefined,
  };
}

export interface SummaryAiDrawerCallbacks {
  hostWindow?: Window | null;
  memoryStore?: PaperMemoryStore;
  onApplyToComment: (record: SummaryRecord, text: string) => Promise<boolean>;
  onToast: (message: string) => void;
  onVisibilityChange?: (open: boolean) => void;
}

export class SummaryAiDrawer {
  readonly root: HTMLElement;
  private readonly doc: Document;
  private readonly callbacks: SummaryAiDrawerCallbacks;
  private prefUnsub: (() => void) | undefined;

  private isOpen = false;
  private settingsOpen = false;
  private promptManagerOpen = false;
  private editingPromptId: string | null = null;
  private busy = false;
  private loadingSelection = false;
  private abortController: AbortController | null = null;

  private attachedRecords: SummaryRecord[] = [];
  private attachedPapers: AiPaperContextItem[] = [];
  private customPrompts: AiCustomPrompt[] = [];
  private contextMode: AiContextLoadMode = "auto";
  private messages: AiChatMessage[] = [];
  private lastUserPrompt = "";
  private lastMode: "chat" | "translate" = "chat";

  // DOM refs
  private modelBadgeEl!: HTMLElement;
  private settingsBtn!: HTMLButtonElement;
  private settingsPanelEl!: HTMLElement;
  private baseUrlInput!: HTMLInputElement;
  private apiKeyInput!: HTMLInputElement;
  private modelInput!: HTMLInputElement;
  private targetSelect!: HTMLSelectElement;
  private inheritHintEl!: HTMLElement;
  private promptPanelEl!: HTMLElement;
  private promptListEl!: HTMLElement;
  private promptNameInput!: HTMLInputElement;
  private promptBodyInput!: HTMLTextAreaElement;
  private promptSaveBtn!: HTMLButtonElement;
  private contextBarEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private memoryRefinePanelEl!: HTMLElement;
  private quickBarEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private sendBtn!: HTMLButtonElement;
  private widthPx = 420;
  private memoryProposals: Array<MemoryFacetProposal & { selected: boolean }> = [];
  private memoryProposalTargetItem: any = null;
  private memoryRefining = false;

  constructor(doc: Document, callbacks: SummaryAiDrawerCallbacks) {
    this.doc = doc;
    this.callbacks = callbacks;
    const savedWidth = Number(getRawPref("summary.aiDrawerWidth", 420));
    this.widthPx = Number.isFinite(savedWidth)
      ? Math.max(300, Math.min(760, Math.round(savedWidth)))
      : 420;
    const rawMode = String(getRawPref("ai.contextMode", "auto") || "auto");
    this.contextMode = rawMode === "metadata" ? "metadata" : "auto";
    this.customPrompts = parseCustomPrompts(String(getRawPref("ai.customPrompts", "[]") || "[]"));

    this.root = el(doc, "aside", "np-ai-drawer");
    this.root.hidden = true;
    this.applyDrawerWidth(this.widthPx);
    this.buildDOM();
    this.refreshHeaderModel();
    this.renderContextBar();
    this.renderQuickBar();
    this.renderMessages();

    this.prefUnsub = onPrefChange((key) => {
      if (key === "ai.customPrompts") {
        this.customPrompts = parseCustomPrompts(
          String(getRawPref("ai.customPrompts", "[]") || "[]"),
        );
        this.renderQuickBar();
        if (this.promptManagerOpen) this.renderPromptManagerList();
      } else if (key.startsWith("ai.")) {
        this.refreshHeaderModel();
      }
    });
  }

  get width(): number {
    return this.widthPx;
  }

  setWidth(px: number): void {
    this.applyDrawerWidth(px);
  }

  private applyDrawerWidth(px: number): void {
    const parentWidth = this.root.parentElement?.getBoundingClientRect?.().width || 0;
    const maxAllowed = parentWidth > 620 ? Math.min(760, Math.round(parentWidth * 0.62)) : 760;
    const clamped = Math.max(300, Math.min(maxAllowed, Math.round(px)));
    this.widthPx = clamped;
    this.root.style.width = `${clamped}px`;
    this.root.style.flex = `0 0 ${clamped}px`;
  }

  get openState(): boolean {
    return this.isOpen;
  }

  open(): void {
    this.isOpen = true;
    this.root.hidden = false;
    this.applyDrawerWidth(this.widthPx);
    this.refreshHeaderModel();
    this.callbacks.onVisibilityChange?.(true);
    this.inputEl.focus();
  }

  close(): void {
    this.isOpen = false;
    this.root.hidden = true;
    this.callbacks.onVisibilityChange?.(false);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  dispose(): void {
    this.prefUnsub?.();
    this.prefUnsub = undefined;
    this.stopGeneration();
    this.root.remove();
  }

  openWithRecords(records: readonly SummaryRecord[], options: { replace?: boolean } = {}): void {
    if (options.replace) {
      this.attachedRecords = [...records];
    } else {
      const existing = new Set(this.attachedRecords.map((r) => r.uid));
      for (const r of records) {
        if (!existing.has(r.uid)) {
          this.attachedRecords.push(r);
          existing.add(r.uid);
        }
      }
    }
    this.renderContextBar();
    this.open();
    if (records.length === 1) {
      this.callbacks.onToast("已加入 AI 侧边上下文");
    } else if (records.length > 1) {
      this.callbacks.onToast(`已将 ${records.length} 条笔记加入 AI 侧边上下文`);
    }
  }

  /**
   * Loads currently selected Zotero library items / PDFs / EasyRead translations into AI context.
   */
  async loadSelectedZoteroItems(
    options: { replace?: boolean; silentIfEmpty?: boolean } = {},
  ): Promise<number> {
    if (this.loadingSelection) return 0;
    this.loadingSelection = true;
    this.renderContextBar();
    try {
      const loaded = await loadSelectedZoteroItemsForAi(
        this.callbacks.hostWindow || this.doc.defaultView,
        this.contextMode,
        this.callbacks.memoryStore,
      );
      if (!loaded.length) {
        if (!options.silentIfEmpty) {
          this.callbacks.onToast("未检测到选中的 Zotero 文献条目或附件");
        }
        return 0;
      }

      if (options.replace) {
        this.attachedPapers = [...loaded];
      } else {
        const existingMap = new Map(this.attachedPapers.map((p) => [p.uid, p]));
        for (const p of loaded) {
          existingMap.set(p.uid, p);
        }
        this.attachedPapers = [...existingMap.values()];
      }

      const easyReadCount = loaded.filter((p) => p.sourceKind === "easyread").length;
      const pdfCount = loaded.filter((p) => p.sourceKind === "pdf").length;
      const sourceSummary = [
        easyReadCount ? `${easyReadCount} 篇 EasyRead 译文` : "",
        pdfCount ? `${pdfCount} 篇 PDF 全文` : "",
      ]
        .filter(Boolean)
        .join("、");
      this.callbacks.onToast(
        sourceSummary
          ? `已载入 ${loaded.length} 项文献（含 ${sourceSummary}）`
          : `已载入 ${loaded.length} 项文献元数据`,
      );
      return loaded.length;
    } catch (error) {
      Zotero?.logError?.(error);
      this.callbacks.onToast(`读取选中文献失败：${String((error as Error)?.message || error)}`);
      return 0;
    } finally {
      this.loadingSelection = false;
      this.renderContextBar();
    }
  }

  /**
   * Loads a single specific Zotero item or attachment (including its Living Memory)
   * into the AI context, replacing previously attached papers.
   */
  async loadSpecificItem(itemOrId: any): Promise<number> {
    if (this.loadingSelection) return 0;
    this.loadingSelection = true;
    this.renderContextBar();
    try {
      const ctx = await loadSingleItemContextForAi(
        itemOrId,
        this.contextMode,
        this.callbacks.memoryStore,
      );
      if (!ctx) return 0;
      this.attachedPapers = [ctx];
      return 1;
    } catch (error) {
      Zotero?.logError?.(error);
      return 0;
    } finally {
      this.loadingSelection = false;
      this.renderContextBar();
    }
  }

  async translateRecords(records: readonly SummaryRecord[]): Promise<void> {
    if (!records.length) {
      this.callbacks.onToast("没有可翻译的笔记内容");
      return;
    }
    this.attachedRecords = [...records];
    this.renderContextBar();
    this.open();
    await this.runTranslation(records);
  }

  async triggerQuickAction(action: AiQuickAction): Promise<void> {
    await this.handleQuickAction(action);
  }

  private buildDOM(): void {
    const doc = this.doc;

    // Left-edge drag resizer for side-by-side split pane
    const resizer = el(doc, "div", "np-ai-drawer-resizer");
    resizer.title = "拖动调整右侧 AI 窗口宽度";
    let dragging = false;
    let startX = 0;
    let startWidth = this.widthPx;
    const win = doc.defaultView;
    const onMove = (ev: MouseEvent) => {
      if (!dragging) return;
      ev.preventDefault();
      const delta = startX - ev.clientX;
      this.applyDrawerWidth(startWidth + delta);
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("is-dragging");
      if (doc.body?.style) doc.body.style.userSelect = "";
      win?.removeEventListener("mousemove", onMove, true);
      win?.removeEventListener("mouseup", onUp, true);
      setRawPref("summary.aiDrawerWidth", this.widthPx);
    };
    resizer.addEventListener("mousedown", (ev: MouseEvent) => {
      ev.preventDefault();
      dragging = true;
      startX = ev.clientX;
      startWidth = this.root.getBoundingClientRect().width || this.widthPx;
      resizer.classList.add("is-dragging");
      if (doc.body?.style) doc.body.style.userSelect = "none";
      win?.addEventListener("mousemove", onMove, true);
      win?.addEventListener("mouseup", onUp, true);
    });

    // 1. Header
    const header = el(doc, "div", "np-ai-header");
    const titleWrap = el(doc, "div", "np-ai-title-wrap");
    const title = el(doc, "span", "np-ai-title");
    title.textContent = "✦ AI 学术助手";
    this.modelBadgeEl = el(doc, "span", "np-ai-model-badge");
    titleWrap.append(title, this.modelBadgeEl);

    const headerActions = el(doc, "div", "np-ai-header-actions");
    this.settingsBtn = el(doc, "button", "np-ai-icon-btn");
    this.settingsBtn.type = "button";
    this.settingsBtn.textContent = "配置";
    this.settingsBtn.title = "配置 AI 接口地址、密钥与模型";
    this.settingsBtn.addEventListener("click", () => this.toggleSettings());

    const clearBtn = el(doc, "button", "np-ai-icon-btn");
    clearBtn.type = "button";
    clearBtn.textContent = "清空";
    clearBtn.title = "清空当前对话历史";
    clearBtn.addEventListener("click", () => {
      this.stopGeneration();
      this.messages = [];
      this.renderMessages();
    });

    const closeBtn = el(doc, "button", "np-ai-icon-btn");
    closeBtn.type = "button";
    closeBtn.textContent = "✕";
    closeBtn.title = "关闭 AI 侧边栏";
    closeBtn.addEventListener("click", () => this.close());

    headerActions.append(this.settingsBtn, clearBtn, closeBtn);
    header.append(titleWrap, headerActions);

    // 2. Inline Settings Panel (collapsible)
    this.settingsPanelEl = el(doc, "div", "np-ai-settings");
    this.settingsPanelEl.hidden = true;

    const addField = (labelText: string, control: HTMLElement) => {
      const row = el(doc, "label", "np-ai-setting-row");
      const lbl = el(doc, "span");
      lbl.textContent = labelText;
      row.append(lbl, control);
      this.settingsPanelEl.appendChild(row);
    };

    this.baseUrlInput = el(doc, "input");
    this.baseUrlInput.type = "text";
    this.baseUrlInput.placeholder = "例如 https://api.deepseek.com/v1";
    addField("Base URL", this.baseUrlInput);

    this.apiKeyInput = el(doc, "input");
    this.apiKeyInput.type = "password";
    this.apiKeyInput.placeholder = "sk-...（留空自动沿用 Zotero 已有配置）";
    addField("API Key", this.apiKeyInput);

    this.modelInput = el(doc, "input");
    this.modelInput.type = "text";
    this.modelInput.placeholder = "例如 gemini-2.5-flash / deepseek-chat";
    addField("模型名称", this.modelInput);

    this.targetSelect = el(doc, "select");
    for (const [val, lbl] of [
      ["auto", "自动中英互译（英→中 / 中→英）"],
      ["zh", "始终翻译为学术中文"],
      ["en", "始终翻译为学术英文"],
    ]) {
      const opt = el(doc, "option");
      opt.value = val;
      opt.textContent = lbl;
      this.targetSelect.appendChild(opt);
    }
    addField("翻译目标", this.targetSelect);

    this.inheritHintEl = el(doc, "div", "np-ai-setting-hint");
    const settingsFooter = el(doc, "div", "np-ai-setting-actions");
    const saveSettingsBtn = el(doc, "button", "np-ai-btn-primary");
    saveSettingsBtn.type = "button";
    saveSettingsBtn.textContent = "保存配置";
    saveSettingsBtn.addEventListener("click", () => {
      setRawPref("ai.baseUrl", this.baseUrlInput.value.trim());
      setRawPref("ai.apiKey", this.apiKeyInput.value.trim());
      setRawPref("ai.model", this.modelInput.value.trim());
      setRawPref("ai.translateTarget", this.targetSelect.value);
      this.settingsOpen = false;
      this.settingsPanelEl.hidden = true;
      this.settingsBtn.classList.remove("is-active");
      this.refreshHeaderModel();
      this.callbacks.onToast("AI 配置已保存");
    });
    settingsFooter.appendChild(saveSettingsBtn);
    this.settingsPanelEl.append(this.inheritHintEl, settingsFooter);

    // 2b. Inline Custom Prompt Manager Panel (Zotero GPT style)
    this.promptPanelEl = el(doc, "div", "np-ai-prompt-panel");
    this.promptPanelEl.hidden = true;

    const promptHead = el(doc, "div", "np-ai-prompt-head");
    const promptTitle = el(doc, "span");
    promptTitle.textContent = "自定义 Prompt 指令（支持点击或输入 #名称 调用）";
    const promptClose = el(doc, "button", "np-ai-link-btn");
    promptClose.type = "button";
    promptClose.textContent = "收起";
    promptClose.addEventListener("click", () => this.togglePromptManager(false));
    promptHead.append(promptTitle, promptClose);

    this.promptListEl = el(doc, "div", "np-ai-prompt-list");

    const promptForm = el(doc, "div", "np-ai-prompt-form");
    this.promptNameInput = el(doc, "input");
    this.promptNameInput.type = "text";
    this.promptNameInput.placeholder = "指令名称（如：实证识别、文献对比、审稿意见）";
    this.promptBodyInput = el(doc, "textarea");
    this.promptBodyInput.rows = 3;
    this.promptBodyInput.placeholder =
      "输入 Prompt 提示词（将自动基于当前附带的文献 / PDF / EasyRead 译文 / 笔记执行）…";

    const formActions = el(doc, "div", "np-ai-setting-actions");
    formActions.style.gap = "6px";
    const resetFormBtn = el(doc, "button", "np-ai-icon-btn");
    resetFormBtn.type = "button";
    resetFormBtn.textContent = "重置";
    resetFormBtn.addEventListener("click", () => {
      this.editingPromptId = null;
      this.promptNameInput.value = "";
      this.promptBodyInput.value = "";
      this.promptSaveBtn.textContent = "添加 Prompt";
    });

    this.promptSaveBtn = el(doc, "button", "np-ai-btn-primary");
    this.promptSaveBtn.type = "button";
    this.promptSaveBtn.textContent = "添加 Prompt";
    this.promptSaveBtn.addEventListener("click", () => this.saveCustomPromptFromForm());
    formActions.append(resetFormBtn, this.promptSaveBtn);
    promptForm.append(this.promptNameInput, this.promptBodyInput, formActions);

    this.promptPanelEl.append(promptHead, this.promptListEl, promptForm);

    // 3. Attached Papers & Notes Context Bar
    this.contextBarEl = el(doc, "div", "np-ai-context-bar");

    // 4. Messages Scroll Area
    this.messagesEl = el(doc, "div", "np-ai-messages");

    // 4b. Inline AI Memory Refine Proposals Panel
    this.memoryRefinePanelEl = el(doc, "div", "np-ai-memory-proposals");
    this.memoryRefinePanelEl.hidden = true;

    // 5. Quick Actions + Custom Prompts Bar
    this.quickBarEl = el(doc, "div", "np-ai-quick-bar");

    // 6. Composer
    const composer = el(doc, "div", "np-ai-composer");
    this.inputEl = el(doc, "textarea", "np-ai-input");
    this.inputEl.rows = 3;
    this.inputEl.placeholder =
      "输入问题、或 #自定义Prompt名 快捷执行（Enter 发送，Shift+Enter 换行）…";
    this.inputEl.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.close();
        return;
      }
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        void this.handleSubmitInput();
      }
    });

    const composerFooter = el(doc, "div", "np-ai-composer-footer");
    const tip = el(doc, "span", "np-ai-composer-tip");
    tip.textContent = "支持 EasyRead 译文 / PDF 全文 / 截图识别 / 公式渲染";

    this.sendBtn = el(doc, "button", "np-ai-btn-primary");
    this.sendBtn.type = "button";
    this.sendBtn.textContent = "发送";
    this.sendBtn.addEventListener("click", () => {
      if (this.busy) {
        this.stopGeneration();
      } else {
        void this.handleSubmitInput();
      }
    });
    composerFooter.append(tip, this.sendBtn);
    composer.append(this.inputEl, composerFooter);

    this.root.append(
      resizer,
      header,
      this.settingsPanelEl,
      this.promptPanelEl,
      this.contextBarEl,
      this.messagesEl,
      this.memoryRefinePanelEl,
      this.quickBarEl,
      composer,
    );
  }

  private toggleSettings(forceOpen?: boolean): void {
    this.settingsOpen = forceOpen !== undefined ? forceOpen : !this.settingsOpen;
    this.settingsPanelEl.hidden = !this.settingsOpen;
    this.settingsBtn.classList.toggle("is-active", this.settingsOpen);
    if (this.settingsOpen) {
      this.promptManagerOpen = false;
      this.promptPanelEl.hidden = true;
      this.baseUrlInput.value = String(getRawPref("ai.baseUrl", "") || "");
      this.apiKeyInput.value = String(getRawPref("ai.apiKey", "") || "");
      this.modelInput.value = String(getRawPref("ai.model", "") || "");
      const target = String(getRawPref("ai.translateTarget", "auto") || "auto");
      this.targetSelect.value = target === "zh" || target === "en" ? target : "auto";
      const eff = getEffectiveSummaryAiConfig();
      this.inheritHintEl.textContent = eff.inheritedFrom
        ? `当前自动沿用 ${eff.inheritedFrom} 配置（${eff.model}），如需独立设置请直接填写上方字段。`
        : eff.apiKey
          ? `当前生效模型：${eff.model}`
          : "请填写 OpenAI 兼容接口地址、API Key 与模型名称。";
    }
  }

  private togglePromptManager(forceOpen?: boolean): void {
    this.promptManagerOpen = forceOpen !== undefined ? forceOpen : !this.promptManagerOpen;
    this.promptPanelEl.hidden = !this.promptManagerOpen;
    if (this.promptManagerOpen) {
      this.settingsOpen = false;
      this.settingsPanelEl.hidden = true;
      this.settingsBtn.classList.remove("is-active");
      this.renderPromptManagerList();
      this.promptNameInput.focus();
    }
  }

  private renderPromptManagerList(): void {
    const doc = this.doc;
    this.promptListEl.replaceChildren();
    if (!this.customPrompts.length) {
      const empty = el(doc, "div", "np-ai-setting-hint");
      empty.textContent = "暂无自定义 Prompt，可在下方添加常用科研分析模板。";
      this.promptListEl.appendChild(empty);
      return;
    }
    for (const cp of this.customPrompts) {
      const row = el(doc, "div", "np-ai-prompt-row");
      const info = el(doc, "div", "np-ai-prompt-row-info");
      const nameEl = el(doc, "strong");
      nameEl.textContent = `#${cp.name}`;
      const previewEl = el(doc, "span");
      previewEl.textContent = cp.prompt.replace(/\s+/g, " ").slice(0, 48);
      info.append(nameEl, previewEl);

      const btns = el(doc, "div", "np-ai-prompt-row-btns");
      const editBtn = el(doc, "button", "np-ai-link-btn");
      editBtn.type = "button";
      editBtn.textContent = "编辑";
      editBtn.addEventListener("click", () => {
        this.editingPromptId = cp.id;
        this.promptNameInput.value = cp.name;
        this.promptBodyInput.value = cp.prompt;
        this.promptSaveBtn.textContent = "更新 Prompt";
        this.promptNameInput.focus();
      });

      const delBtn = el(doc, "button", "np-ai-link-btn is-danger");
      delBtn.type = "button";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        const next = this.customPrompts.filter((p) => p.id !== cp.id);
        this.customPrompts = next;
        setRawPref("ai.customPrompts", serializeCustomPrompts(next));
        if (this.editingPromptId === cp.id) {
          this.editingPromptId = null;
          this.promptNameInput.value = "";
          this.promptBodyInput.value = "";
          this.promptSaveBtn.textContent = "添加 Prompt";
        }
        this.renderPromptManagerList();
        this.renderQuickBar();
        this.callbacks.onToast(`已删除自定义 Prompt #${cp.name}`);
      });

      btns.append(editBtn, delBtn);
      row.append(info, btns);
      this.promptListEl.appendChild(row);
    }
  }

  private saveCustomPromptFromForm(): void {
    const name = this.promptNameInput.value.trim().replace(/^#+/, "");
    const prompt = this.promptBodyInput.value.trim();
    if (!name || !prompt) {
      this.callbacks.onToast("请填写 Prompt 名称与提示词内容");
      return;
    }
    const next = [...this.customPrompts];
    if (this.editingPromptId) {
      const idx = next.findIndex((p) => p.id === this.editingPromptId);
      if (idx >= 0) {
        next[idx] = { id: this.editingPromptId, name, prompt };
      } else {
        next.push({ id: this.editingPromptId, name, prompt });
      }
    } else {
      next.push({
        id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        prompt,
      });
    }
    this.customPrompts = next;
    setRawPref("ai.customPrompts", serializeCustomPrompts(next));
    this.editingPromptId = null;
    this.promptNameInput.value = "";
    this.promptBodyInput.value = "";
    this.promptSaveBtn.textContent = "添加 Prompt";
    this.renderPromptManagerList();
    this.renderQuickBar();
    this.callbacks.onToast(`已保存自定义 Prompt #${name}`);
  }

  private renderQuickBar(): void {
    const doc = this.doc;
    this.quickBarEl.replaceChildren();

    const quickDefs: Array<{ action: AiQuickAction; label: string; primary?: boolean }> = [
      { action: "translate", label: "AI 翻译", primary: true },
      { action: "deepread", label: "全文精读" },
      { action: "summarize", label: "提炼要点" },
      { action: "critique", label: "逻辑批判" },
      { action: "review", label: "综述改写" },
    ];
    for (const q of quickDefs) {
      const btn = el(doc, "button", `np-ai-quick-btn${q.primary ? " is-primary" : ""}`);
      btn.type = "button";
      btn.textContent = q.label;
      btn.addEventListener("click", () => {
        void this.handleQuickAction(q.action);
      });
      this.quickBarEl.appendChild(btn);
    }

    for (const cp of this.customPrompts) {
      const btn = el(doc, "button", "np-ai-quick-btn is-custom");
      btn.type = "button";
      btn.textContent = `#${cp.name}`;
      btn.title = cp.prompt;
      btn.addEventListener("click", () => {
        void this.handleCustomPromptClick(cp);
      });
      this.quickBarEl.appendChild(btn);
    }

    const addPromptBtn = el(doc, "button", "np-ai-quick-btn is-add");
    addPromptBtn.type = "button";
    addPromptBtn.textContent = "＋ Prompt";
    addPromptBtn.title = "添加或管理自定义 Prompt 指令";
    addPromptBtn.addEventListener("click", () => this.togglePromptManager());
    this.quickBarEl.appendChild(addPromptBtn);

    if (this.callbacks.memoryStore) {
      const refineMemBtn = el(
        doc,
        "button",
        `np-ai-quick-btn is-memory${this.memoryRefining ? " is-busy" : ""}`,
      );
      refineMemBtn.type = "button";
      refineMemBtn.disabled = this.memoryRefining;
      refineMemBtn.textContent = this.memoryRefining ? "提炼中…" : "✨ 演化记忆";
      refineMemBtn.title = "基于当前文献上下文与讨论记录，生成结构化研究记忆融合提案";
      refineMemBtn.addEventListener("click", () => {
        void this.runMemoryRefineProposal();
      });
      this.quickBarEl.appendChild(refineMemBtn);
    }
  }

  private refreshHeaderModel(): void {
    const cfg = getEffectiveSummaryAiConfig();
    if (cfg.apiKey) {
      this.modelBadgeEl.textContent = cfg.inheritedFrom
        ? `${cfg.model} · ${cfg.inheritedFrom}`
        : cfg.model;
      this.modelBadgeEl.classList.remove("is-missing");
    } else {
      this.modelBadgeEl.textContent = "未配置 API";
      this.modelBadgeEl.classList.add("is-missing");
    }
  }

  private renderContextBar(): void {
    const doc = this.doc;
    this.contextBarEl.replaceChildren();

    const totalCount = this.attachedPapers.length + this.attachedRecords.length;

    const head = el(doc, "div", "np-ai-context-head");
    const leftGroup = el(doc, "div", "np-ai-context-head-left");
    const loadSelBtn = el(doc, "button", "np-ai-context-load-btn");
    loadSelBtn.type = "button";
    loadSelBtn.disabled = this.loadingSelection;
    loadSelBtn.textContent = this.loadingSelection ? "载入中…" : "载入选中条目";
    loadSelBtn.title = "读取 Zotero 当前多选的文献条目、PDF 全文或 EasyRead 译文";
    loadSelBtn.addEventListener("click", () => {
      void this.loadSelectedZoteroItems({ replace: true });
    });

    const modeSel = el(doc, "select", "np-ai-context-mode");
    modeSel.title = "选择读取选中条目时的内容深度";
    for (const [val, lbl] of [
      ["auto", "优先 EasyRead/PDF"],
      ["metadata", "仅条目信息"],
    ]) {
      const opt = el(doc, "option");
      opt.value = val;
      opt.textContent = lbl;
      if (val === this.contextMode) opt.selected = true;
      modeSel.appendChild(opt);
    }
    modeSel.addEventListener("change", () => {
      this.contextMode = modeSel.value === "metadata" ? "metadata" : "auto";
      setRawPref("ai.contextMode", this.contextMode);
    });
    leftGroup.append(loadSelBtn, modeSel);

    const rightGroup = el(doc, "div", "np-ai-context-head-right");
    const countLbl = el(doc, "span");
    countLbl.textContent = totalCount ? `已附带 ${totalCount} 项` : "未附带上下文";
    rightGroup.appendChild(countLbl);

    if (totalCount > 0) {
      const clearCtxBtn = el(doc, "button", "np-ai-link-btn");
      clearCtxBtn.type = "button";
      clearCtxBtn.textContent = "清空";
      clearCtxBtn.addEventListener("click", () => {
        this.attachedPapers = [];
        this.attachedRecords = [];
        this.renderContextBar();
      });
      rightGroup.appendChild(clearCtxBtn);
    }

    head.append(leftGroup, rightGroup);
    this.contextBarEl.appendChild(head);

    if (totalCount === 0) return;

    const chips = el(doc, "div", "np-ai-context-chips");

    for (const paper of this.attachedPapers) {
      const chip = el(doc, "span", `np-ai-context-chip is-paper is-${paper.sourceKind}`);
      const badge = el(doc, "span", "np-ai-source-pill");
      badge.textContent = paper.sourceLabel;
      const text = el(doc, "span", "np-ai-context-chip-text");
      text.textContent = `${paper.title.slice(0, 26)}${paper.year ? ` (${paper.year})` : ""}`;
      text.title = `${paper.title}\n来源：${paper.sourceLabel}${paper.extractedText ? `（约 ${paper.extractedText.length} 字）` : ""}${paper.memoryFacetCount ? `\n研究记忆：${paper.memoryFacetCount}/6 维已载入` : ""}`;

      const rm = el(doc, "button", "np-ai-context-chip-rm");
      rm.type = "button";
      rm.textContent = "×";
      rm.title = "移除此文献上下文";
      rm.addEventListener("click", () => {
        this.attachedPapers = this.attachedPapers.filter((p) => p.uid !== paper.uid);
        this.renderContextBar();
      });
      chip.append(badge, text);
      if (paper.memoryFacetCount && paper.memoryFacetCount > 0) {
        const memPill = el(doc, "span", "np-ai-memory-pill");
        memPill.textContent = `记忆 ${paper.memoryFacetCount}/6`;
        memPill.title = "已自动注入该文献的研究记忆卡作为对话基线";
        chip.appendChild(memPill);
      }
      chip.appendChild(rm);
      chips.appendChild(chip);
    }

    for (const rec of this.attachedRecords) {
      const chip = el(doc, "span", "np-ai-context-chip");
      const text = el(doc, "span", "np-ai-context-chip-text");
      const imgPrefix = rec.imagePath ? "🖼 " : "";
      const snippet = (
        rec.text ||
        rec.comment ||
        (rec.imagePath ? "区域截图" : rec.parentTitle)
      )
        .replace(/\s+/g, " ")
        .slice(0, 28);
      text.textContent = `${imgPrefix}${rec.parentTitle.slice(0, 14)}${rec.pageLabel ? ` p.${rec.pageLabel}` : ""} · ${snippet}`;
      text.title = `${rec.parentTitle}\n${rec.imagePath ? "[含截图] " : ""}${rec.text || rec.comment}`;

      const rm = el(doc, "button", "np-ai-context-chip-rm");
      rm.type = "button";
      rm.textContent = "×";
      rm.title = "移除此条上下文";
      rm.addEventListener("click", () => {
        this.attachedRecords = this.attachedRecords.filter((r) => r.uid !== rec.uid);
        this.renderContextBar();
      });
      chip.append(text, rm);
      chips.appendChild(chip);
    }

    this.contextBarEl.appendChild(chips);
  }

  private renderMessages(): void {
    const doc = this.doc;
    this.messagesEl.replaceChildren();

    if (!this.messages.length) {
      const welcome = el(doc, "div", "np-ai-welcome");
      const title = el(doc, "div", "np-ai-welcome-title");
      title.textContent = "Notes-Plus AI 学术解读助手";
      const sub = el(doc, "div", "np-ai-welcome-sub");
      sub.textContent =
        "点击「载入选中条目」可读取 Zotero 多选文献、PDF 全文或 EasyRead 译文；也可点击笔记卡片的「AI / AI翻译」，或点击「＋ Prompt」添加自定义指令。";
      welcome.append(title, sub);
      this.messagesEl.appendChild(welcome);
      return;
    }

    for (const msg of this.messages) {
      const item = el(
        doc,
        "div",
        `np-ai-msg np-ai-msg-${msg.role}${msg.error ? " is-error" : ""}`,
      );

      const roleBar = el(doc, "div", "np-ai-msg-role");
      roleBar.textContent =
        msg.role === "user"
          ? msg.mode === "translate"
            ? "你 · AI 翻译"
            : "你"
          : msg.streaming
            ? "AI · 生成中…"
            : msg.mode === "translate"
              ? "AI · 学术译文"
              : "AI 助手";

      const body = el(doc, "div", "np-ai-msg-body np-md");
      if (msg.role === "assistant") {
        const cleaned = msg.error ? msg.content : stripThinkTags(msg.content);
        const displayContent = cleaned || (msg.streaming ? "正在生成结果…" : "");
        renderMarkdownInto(body, displayContent, true, {
          onCopyCode: (code) => {
            copyTextToClipboard(code);
            this.callbacks.onToast("代码已复制");
          },
        });
      } else {
        body.textContent = msg.content;
      }

      item.append(roleBar, body);

      if (msg.role === "assistant" && !msg.streaming && stripThinkTags(msg.content) && !msg.error) {
        const actions = el(doc, "div", "np-ai-msg-actions");
        const cleanReply = stripThinkTags(msg.content);

        const copyBtn = el(doc, "button", "np-ai-msg-btn");
        copyBtn.type = "button";
        copyBtn.textContent = "复制";
        copyBtn.addEventListener("click", () => {
          const ok = copyTextToClipboard(cleanReply);
          this.callbacks.onToast(ok ? "已复制 AI 内容" : "复制失败");
        });
        actions.appendChild(copyBtn);

        const targetRec =
          (msg.targetRecordUid
            ? this.attachedRecords.find((r) => r.uid === msg.targetRecordUid)
            : undefined) ||
          (this.attachedRecords.length === 1 ? this.attachedRecords[0] : undefined);

        if (targetRec && !targetRec.readOnly) {
          const writeCommentBtn = el(doc, "button", "np-ai-msg-btn is-accent");
          writeCommentBtn.type = "button";
          writeCommentBtn.textContent = "写入批注";
          writeCommentBtn.title = "将此内容追加写入对应标注的批注中";
          writeCommentBtn.addEventListener("click", async () => {
            writeCommentBtn.disabled = true;
            const ok = await this.callbacks.onApplyToComment(targetRec, cleanReply);
            writeCommentBtn.disabled = false;
            if (ok) {
              writeCommentBtn.textContent = "已写入 ✓";
              setTimeout(() => {
                writeCommentBtn.textContent = "写入批注";
              }, 2000);
            }
          });
          actions.appendChild(writeCommentBtn);
        }

        if (this.callbacks.memoryStore) {
          const mergeMemBtn = el(doc, "button", "np-ai-msg-btn is-accent");
          mergeMemBtn.type = "button";
          mergeMemBtn.textContent = "融入记忆";
          mergeMemBtn.title = "将此条 AI 洞察融合到对应论文的研究记忆卡（Refine-Don't-Append）";
          mergeMemBtn.addEventListener("click", () => {
            void this.runMemoryRefineProposal(cleanReply);
          });
          actions.appendChild(mergeMemBtn);
        }

        if (msg === this.messages[this.messages.length - 1] && this.lastUserPrompt) {
          const regenBtn = el(doc, "button", "np-ai-msg-btn");
          regenBtn.type = "button";
          regenBtn.textContent = "重新生成";
          regenBtn.addEventListener("click", () => {
            if (this.lastMode === "translate" && this.attachedRecords.length) {
              void this.runTranslation(this.attachedRecords);
            } else {
              void this.runChatTurn(this.lastUserPrompt);
            }
          });
          actions.appendChild(regenBtn);
        }

        item.appendChild(actions);
      }

      this.messagesEl.appendChild(item);
    }

    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private setBusy(nextBusy: boolean): void {
    this.busy = nextBusy;
    this.sendBtn.textContent = nextBusy ? "停止" : "发送";
    this.sendBtn.classList.toggle("is-danger", nextBusy);
  }

  private stopGeneration(): void {
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }
    this.setBusy(false);
  }

  private async ensureAnyContextLoadedIfEmpty(): Promise<boolean> {
    if (this.attachedRecords.length > 0 || this.attachedPapers.length > 0) return true;
    const count = await this.loadSelectedZoteroItems({ replace: true, silentIfEmpty: true });
    return count > 0;
  }

  private async handleCustomPromptClick(cp: AiCustomPrompt): Promise<void> {
    if (this.busy) {
      this.callbacks.onToast("AI 正在生成中，请稍候或先点击停止");
      return;
    }
    await this.ensureAnyContextLoadedIfEmpty();
    await this.runChatTurn(cp.prompt, `#${cp.name}`);
  }

  private async handleQuickAction(action: AiQuickAction): Promise<void> {
    if (this.busy) {
      this.callbacks.onToast("AI 正在生成中，请稍候或先点击停止");
      return;
    }
    if (action === "translate") {
      if (this.attachedRecords.length) {
        await this.runTranslation(this.attachedRecords);
        return;
      }
      const typed = this.inputEl.value.trim();
      if (typed) {
        this.inputEl.value = "";
        await this.runFreeTextTranslation(typed);
        return;
      }
      if (await this.ensureAnyContextLoadedIfEmpty()) {
        const prompt = buildQuickActionPrompt("translate", this.attachedRecords, this.attachedPapers.length);
        await this.runChatTurn(prompt);
        return;
      }
      this.callbacks.onToast("请先载入选中条目、点击笔记卡片的「AI翻译」，或在下方输入文字");
      this.inputEl.focus();
      return;
    }

    const hasCtx = await this.ensureAnyContextLoadedIfEmpty();
    if (!hasCtx) {
      this.callbacks.onToast("请先在 Zotero 中选中至少一篇文献，或点击笔记卡片加入上下文");
      return;
    }
    const prompt = buildQuickActionPrompt(action, this.attachedRecords, this.attachedPapers.length);
    await this.runChatTurn(prompt);
  }

  private async handleSubmitInput(): Promise<void> {
    const rawInput = this.inputEl.value.trim();
    if (!rawInput || this.busy) return;
    this.inputEl.value = "";

    const resolved = resolveCustomPromptInvocation(rawInput, this.customPrompts);
    if (resolved.matched) {
      await this.ensureAnyContextLoadedIfEmpty();
      await this.runChatTurn(resolved.expandedPrompt, rawInput);
      return;
    }
    await this.runChatTurn(rawInput);
  }

  private ensureConfigOrOpenSettings(): SummaryAiConfig | null {
    const cfg = getEffectiveSummaryAiConfig();
    const endpoint = normalizeChatCompletionsEndpoint(cfg.baseUrl);
    if (!cfg.apiKey || !endpoint || !cfg.model) {
      this.toggleSettings(true);
      this.callbacks.onToast("请先在侧边栏中配置 API Key 与模型");
      return null;
    }
    return cfg;
  }

  private async readRecordImagesAsDataUrls(records: readonly SummaryRecord[]): Promise<string[]> {
    const dataUrls: string[] = [];
    const MAX_IMAGES = 6;
    for (const rec of records) {
      if (dataUrls.length >= MAX_IMAGES) break;
      const candidates: string[] = [];
      if (rec.imagePath) {
        const stripped = rec.imagePath.replace(/^file:\/\//i, "");
        candidates.push(stripped);
        try {
          const decoded = decodeURI(stripped);
          if (decoded !== stripped) candidates.push(decoded);
        } catch {
          // ignore
        }
      }
      if (rec.key && (rec.annotationType === "image" || rec.annotationType === "ink")) {
        try {
          const dataDir = String(Zotero?.DataDirectory?.dir || "");
          if (dataDir) {
            const lib = Zotero.Libraries?.get?.(rec.libraryID);
            const libFolder =
              lib && lib.libraryType === "group" && lib.groupID
                ? `group_${lib.groupID}`
                : "library";
            const fallback = PathUtils.join(dataDir, "cache", libFolder, `${rec.key}.png`);
            if (!candidates.includes(fallback)) candidates.push(fallback);
          }
        } catch {
          // ignore
        }
      }

      for (const filePath of candidates) {
        try {
          if (typeof IOUtils?.exists !== "function" || typeof IOUtils?.read !== "function") break;
          if (!(await IOUtils.exists(filePath))) continue;
          const bytes: Uint8Array = await IOUtils.read(filePath);
          if (bytes && bytes.length > 0) {
            dataUrls.push(bytesToBase64DataUrl(bytes, filePath));
            break;
          }
        } catch {
          // try next candidate
        }
      }
    }
    return dataUrls;
  }

  private async runFreeTextTranslation(rawText: string): Promise<void> {
    const cfg = this.ensureConfigOrOpenSettings();
    if (!cfg) return;

    const fakeRecord = {
      uid: "free-text",
      parentTitle: "自定义文本",
      text: rawText,
      comment: "",
      pageLabel: "",
    } as SummaryRecord;
    const built = buildTranslationPrompt([fakeRecord], cfg.translateTarget);

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: rawText,
      createdAt: Date.now(),
      mode: "translate",
    };
    const assistantMsg: AiChatMessage = {
      id: `a-${Date.now() + 1}`,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      mode: "translate",
      streaming: true,
    };
    this.messages.push(userMsg, assistantMsg);
    this.lastUserPrompt = rawText;
    this.lastMode = "translate";
    this.renderMessages();

    await this.executeCompletion(
      cfg,
      [
        { role: "system", content: built.system },
        { role: "user", content: built.user },
      ],
      assistantMsg,
      false,
    );
  }

  private async runTranslation(records: readonly SummaryRecord[]): Promise<void> {
    const cfg = this.ensureConfigOrOpenSettings();
    if (!cfg) return;

    const built = buildTranslationPrompt(records, cfg.translateTarget);
    const dirLabel = built.direction === "to-zh" ? "译为学术中文" : "译为学术英文";
    const imgCount = records.filter((r) => Boolean(r.imagePath)).length;
    const singleSnippet = (
      records[0]?.text ||
      records[0]?.comment ||
      (records[0]?.imagePath ? `[区域截图 · ${records[0].parentTitle}]` : "")
    )
      .replace(/\s+/g, " ")
      .slice(0, 100);
    const previewTitle =
      records.length === 1
        ? `翻译（${dirLabel}）：${singleSnippet}`
        : `批量翻译 ${records.length} 条笔记${imgCount ? `（含 ${imgCount} 张截图）` : ""}（${dirLabel}）`;

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: previewTitle,
      createdAt: Date.now(),
      mode: "translate",
    };
    const assistantMsg: AiChatMessage = {
      id: `a-${Date.now() + 1}`,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      mode: "translate",
      targetRecordUid: records.length === 1 ? records[0].uid : undefined,
      streaming: true,
    };
    this.messages.push(userMsg, assistantMsg);
    this.lastUserPrompt = previewTitle;
    this.lastMode = "translate";
    this.renderMessages();

    const imageDataUrls = await this.readRecordImagesAsDataUrls(records);
    await this.executeCompletion(
      cfg,
      [
        { role: "system", content: built.system },
        { role: "user", content: buildMultimodalUserContent(built.user, imageDataUrls) },
      ],
      assistantMsg,
      imageDataUrls.length > 0,
    );
  }

  private buildCombinedContextBlock(): string {
    const sections: string[] = [];
    if (this.attachedPapers.length) {
      sections.push(
        `【已选 Zotero 文献 / 附件（共 ${this.attachedPapers.length} 项）】\n\n${formatPaperContextsForAi(this.attachedPapers)}`,
      );
    }
    if (this.attachedRecords.length) {
      sections.push(
        `【已附带笔记摘录（共 ${this.attachedRecords.length} 条）】\n\n${formatRecordsAsAiContext(this.attachedRecords)}`,
      );
    }
    return sections.join("\n\n====================\n\n");
  }

  private async runChatTurn(userPrompt: string, displayPrompt?: string): Promise<void> {
    const cfg = this.ensureConfigOrOpenSettings();
    if (!cfg) return;

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: displayPrompt || userPrompt,
      createdAt: Date.now(),
      mode: "chat",
    };
    const assistantMsg: AiChatMessage = {
      id: `a-${Date.now() + 1}`,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      mode: "chat",
      targetRecordUid: this.attachedRecords.length === 1 ? this.attachedRecords[0].uid : undefined,
      streaming: true,
    };

    const historyMsgs: AiApiMessage[] = this.messages
      .filter((m) => !m.error && !m.streaming && m.content.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, content: stripThinkTags(m.content) }));

    const contextBlock = this.buildCombinedContextBlock();
    const systemContent = contextBlock
      ? `${cfg.systemPrompt}\n\n以下是用户当前附带的文献与笔记上下文：\n\n${contextBlock}`
      : cfg.systemPrompt;

    this.messages.push(userMsg, assistantMsg);
    this.lastUserPrompt = userPrompt;
    this.lastMode = "chat";
    this.renderMessages();

    const imageDataUrls = await this.readRecordImagesAsDataUrls(this.attachedRecords);
    await this.executeCompletion(
      cfg,
      [
        { role: "system", content: systemContent },
        ...historyMsgs,
        { role: "user", content: buildMultimodalUserContent(userPrompt, imageDataUrls) },
      ],
      assistantMsg,
      imageDataUrls.length > 0,
    );
  }

  private async executeCompletion(
    cfg: SummaryAiConfig,
    apiMessages: AiApiMessage[],
    assistantMsg: AiChatMessage,
    hasImages = false,
  ): Promise<void> {
    const endpoint = normalizeChatCompletionsEndpoint(cfg.baseUrl);
    const fetchFn = (this.doc.defaultView as any)?.fetch || globalThis.fetch;
    if (typeof fetchFn !== "function") {
      assistantMsg.streaming = false;
      assistantMsg.error = true;
      assistantMsg.content = "当前环境不支持 fetch 网络请求";
      this.renderMessages();
      return;
    }

    const AbortCtor = (this.doc.defaultView as any)?.AbortController || AbortController;
    this.abortController = new AbortCtor();
    this.setBusy(true);

    let renderScheduled = false;
    const scheduleRender = () => {
      if (renderScheduled) return;
      renderScheduled = true;
      setTimeout(() => {
        renderScheduled = false;
        this.renderMessages();
      }, 60);
    };

    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: apiMessages,
          stream: true,
          temperature: assistantMsg.mode === "translate" ? 0.2 : 0.6,
        }),
        signal: this.abortController?.signal,
      });

      if (!response.ok) {
        const errText = (await response.text().catch(() => "")).slice(0, 320);
        const visionHint =
          hasImages && (response.status === 400 || response.status === 422)
            ? `\n\n提示：当前模型（${cfg.model}）可能不支持图片/视觉识别，请点击右上角「配置」切换支持视觉的多模态模型（如 gemini-2.5-flash / gpt-4o / qwen-vl 等）。`
            : "";
        throw new Error(`HTTP ${response.status}${errText ? `：${errText}` : ""}${visionHint}`);
      }

      const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
      if (contentType.includes("text/event-stream") && response.body?.getReader) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const parsed = parseSseDeltaChunk(line);
            if (parsed.content) {
              assistantMsg.content += parsed.content;
              scheduleRender();
            }
          }
        }
        if (buffer.trim()) {
          const parsed = parseSseDeltaChunk(buffer);
          if (parsed.content) assistantMsg.content += parsed.content;
        }
      } else {
        const data = await response.json();
        const text =
          data?.choices?.[0]?.message?.content ??
          data?.choices?.[0]?.text ??
          "";
        assistantMsg.content = String(text || "");
      }

      assistantMsg.content = stripThinkTags(assistantMsg.content);
      if (!assistantMsg.content.trim()) {
        assistantMsg.content = "（模型未返回内容）";
      }
    } catch (error) {
      const isAbort = (error as Error)?.name === "AbortError";
      if (isAbort) {
        assistantMsg.content = stripThinkTags(assistantMsg.content) || "（已停止生成）";
      } else {
        assistantMsg.error = true;
        assistantMsg.content = `请求失败：${String((error as Error)?.message || error)}`;
      }
    } finally {
      assistantMsg.streaming = false;
      this.abortController = null;
      this.setBusy(false);
      this.renderMessages();
    }
  }

  private resolveActiveMemoryTarget(): any | null {
    const memoryStore = this.callbacks.memoryStore;
    if (!memoryStore) return null;

    for (const p of this.attachedPapers) {
      const id = p.regularItemID || p.itemID;
      if (!id) continue;
      const item = Zotero.Items.get(id);
      const reg = memoryStore.resolveRegularItem(item);
      if (reg) return reg;
    }

    for (const rec of this.attachedRecords) {
      const id = rec.parentItemID || rec.attachmentID;
      if (!id) continue;
      const item = Zotero.Items.get(id);
      const reg = memoryStore.resolveRegularItem(item);
      if (reg) return reg;
    }

    try {
      const win = (this.callbacks.hostWindow || this.doc.defaultView || Zotero?.getMainWindow?.()) as any;
      const selectedTabID = String(win?.Zotero_Tabs?.selectedID || "");
      const activeReader = selectedTabID ? Zotero?.Reader?.getByTabID?.(selectedTabID) : null;
      if (activeReader?.itemID) {
        const reg = memoryStore.resolveRegularItem(activeReader.itemID);
        if (reg) return reg;
      }
      const pane = win?.ZoteroPane || Zotero?.getActiveZoteroPane?.();
      const picked = pane?.getSelectedItems?.() || [];
      if (picked.length) {
        const reg = memoryStore.resolveRegularItem(picked[0]);
        if (reg) return reg;
      }
    } catch {
      // ignore
    }
    return null;
  }

  async runMemoryRefineProposal(focusAssistantText?: string): Promise<void> {
    const memoryStore = this.callbacks.memoryStore;
    if (!memoryStore) {
      this.callbacks.onToast("研究记忆服务尚未初始化");
      return;
    }
    if (this.memoryRefining) return;

    let targetItem = this.resolveActiveMemoryTarget();
    if (!targetItem) {
      await this.loadSelectedZoteroItems({ replace: true, silentIfEmpty: true });
      targetItem = this.resolveActiveMemoryTarget();
    }
    if (!targetItem) {
      this.callbacks.onToast("请先选中一篇文献，或点击「载入选中条目」后再提炼研究记忆");
      return;
    }

    const cfg = this.ensureConfigOrOpenSettings();
    if (!cfg) return;
    const endpoint = normalizeChatCompletionsEndpoint(cfg.baseUrl);
    const fetchFn = (this.doc.defaultView as any)?.fetch || globalThis.fetch;
    if (!endpoint || typeof fetchFn !== "function") {
      this.callbacks.onToast("当前环境无法发起 AI 请求");
      return;
    }

    this.memoryRefining = true;
    this.memoryProposals = [];
    this.renderQuickBar();
    this.renderMemoryRefinePanel();

    try {
      const existingCard: PaperMemoryCard | null = await memoryStore.getCardForItem(targetItem);
      const title =
        this.attachedPapers.find((p) => p.regularItemID === targetItem.id || p.itemID === targetItem.id)?.title ||
        String(targetItem.getDisplayTitle?.() || targetItem.getField?.("title") || "未命名文献");

      const chatTranscript = focusAssistantText
        ? focusAssistantText
        : this.messages
            .filter((m) => !m.error && !m.streaming && m.content.trim())
            .slice(-6)
            .map((m) => `${m.role === "user" ? "用户" : "AI"}: ${stripThinkTags(m.content)}`)
            .join("\n\n");

      const prompt = buildMemoryRefinePrompt({
        title,
        card: existingCard,
        paperContextText: this.attachedPapers.length
          ? formatPaperContextsForAi(this.attachedPapers)
          : undefined,
        recordsContextText: this.attachedRecords.length
          ? formatRecordsAsAiContext(this.attachedRecords)
          : undefined,
        chatTranscript: chatTranscript || undefined,
      });

      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
          stream: false,
          temperature: 0.25,
        }),
      });

      if (!response.ok) {
        const errText = (await response.text().catch(() => "")).slice(0, 260);
        throw new Error(`HTTP ${response.status}${errText ? `：${errText}` : ""}`);
      }

      const data = await response.json();
      const rawText = String(data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? "");
      const proposals = parseMemoryRefineProposals(rawText, existingCard);
      if (!proposals.length) {
        this.callbacks.onToast("AI 认为当前对话暂无需要新增或修订的记忆维度");
        return;
      }

      this.memoryProposalTargetItem = targetItem;
      this.memoryProposals = proposals.map((p) => ({ ...p, selected: true }));
    } catch (error) {
      Zotero?.logError?.(error);
      this.callbacks.onToast(`提炼研究记忆失败：${String((error as Error)?.message || error)}`);
    } finally {
      this.memoryRefining = false;
      this.renderQuickBar();
      this.renderMemoryRefinePanel();
    }
  }

  private renderMemoryRefinePanel(): void {
    const doc = this.doc;
    this.memoryRefinePanelEl.replaceChildren();

    if (this.memoryRefining) {
      this.memoryRefinePanelEl.hidden = false;
      const status = el(doc, "div", "np-ai-memory-proposal-status");
      status.textContent = "⏳ 正在结合既有记忆与当前讨论提炼结构化认知更新…";
      this.memoryRefinePanelEl.appendChild(status);
      return;
    }

    if (!this.memoryProposals.length) {
      this.memoryRefinePanelEl.hidden = true;
      return;
    }

    this.memoryRefinePanelEl.hidden = false;
    const head = el(doc, "div", "np-mem-proposal-head");
    const titleEl = el(doc, "span", "np-mem-proposal-title");
    titleEl.textContent = `✨ 研究记忆融合提案（${this.memoryProposals.length} 项）`;
    const dismissBtn = el(doc, "button", "np-mem-act-btn");
    dismissBtn.type = "button";
    dismissBtn.textContent = "取消";
    dismissBtn.addEventListener("click", () => {
      this.memoryProposals = [];
      this.memoryProposalTargetItem = null;
      this.renderMemoryRefinePanel();
    });
    head.append(titleEl, dismissBtn);
    this.memoryRefinePanelEl.appendChild(head);

    const list = el(doc, "div", "np-ai-memory-proposal-list");
    for (const prop of this.memoryProposals) {
      const itemBox = el(doc, "div", "np-mem-proposal-item");
      const checkRow = el(doc, "label", "np-mem-proposal-check");
      const cb = el(doc, "input");
      cb.type = "checkbox";
      cb.checked = prop.selected;
      cb.addEventListener("change", () => {
        prop.selected = cb.checked;
      });
      const label = getFacetDisplayLabel(prop.facet, prop.label);
      const revTag =
        prop.previousRevision > 0
          ? `r${prop.previousRevision} → r${prop.previousRevision + 1}`
          : "新建 r1";
      const strong = el(doc, "strong");
      strong.textContent = `${label} (${revTag})`;
      checkRow.append(cb, strong);
      itemBox.appendChild(checkRow);

      if (prop.reason) {
        const reasonEl = el(doc, "div", "np-mem-proposal-reason");
        reasonEl.textContent = `变更说明：${prop.reason}`;
        itemBox.appendChild(reasonEl);
      }
      if (prop.previousContent) {
        const prevEl = el(doc, "div", "np-mem-proposal-prev");
        prevEl.textContent = `原记忆：${prop.previousContent}`;
        itemBox.appendChild(prevEl);
      }

      const textarea = el(doc, "textarea", "np-mem-editor");
      textarea.rows = 3;
      textarea.value = prop.content;
      textarea.addEventListener("input", () => {
        prop.content = textarea.value;
      });
      itemBox.appendChild(textarea);
      list.appendChild(itemBox);
    }
    this.memoryRefinePanelEl.appendChild(list);

    const footer = el(doc, "div", "np-mem-proposal-footer");
    const applyBtn = el(doc, "button", "np-mem-btn is-primary");
    applyBtn.type = "button";
    applyBtn.textContent = "确认写入研究记忆";
    applyBtn.addEventListener("click", async () => {
      const memoryStore = this.callbacks.memoryStore;
      const targetItem = this.memoryProposalTargetItem;
      const selected = this.memoryProposals.filter((p) => p.selected && p.content.trim());
      if (!memoryStore || !targetItem || !selected.length) {
        this.callbacks.onToast("请至少勾选一条有效提案");
        return;
      }
      applyBtn.disabled = true;
      try {
        const res = await memoryStore.refineFacetsBatch(targetItem, selected, "ai_refine");
        const count = countPopulatedFacets(res.card);
        const summary = formatMemoryCardForAiContext(res.card);
        this.attachedPapers = this.attachedPapers.map((p) =>
          p.regularItemID === targetItem.id || p.itemID === targetItem.id
            ? { ...p, memoryFacetCount: count, memorySummary: summary }
            : p,
        );
        this.memoryProposals = [];
        this.memoryProposalTargetItem = null;
        this.renderMemoryRefinePanel();
        this.renderContextBar();
        this.callbacks.onToast(`已融合更新 ${res.updatedFacets.length} 个记忆维度`);
      } catch (err) {
        applyBtn.disabled = false;
        this.callbacks.onToast(`写入研究记忆失败：${String((err as Error)?.message || err)}`);
      }
    });
    footer.appendChild(applyBtn);
    this.memoryRefinePanelEl.appendChild(footer);
  }
}
