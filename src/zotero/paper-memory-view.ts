/**
 * PaperForge-style Living Paper Memory Card UI for the right-hand global shared dock.
 *
 * Supports:
 * - Overview dashed slot + 5 cognitive facet cards + custom facets
 * - Inline Markdown/KaTeX preview + clickable `[p.X]` PDF page jump chips
 * - In-place editor (Cmd/Ctrl+Enter save, Esc cancel) & draft prefill from annotations
 * - Inline Revision History timeline with line-level diff & one-click restore
 * - Direct AI Refine / Merge proposals with diff confirmation
 * - Automatic or manual Obsidian `.md` mirroring & Zotero Agent handoff
 */

import { formatPaperContextsForAi } from "../core/ai-paper-context";
import { renderMarkdownInto } from "../core/markdown";
import {
  buildMemoryRefinePrompt,
  computeSimpleLineDiff,
  countPopulatedFacets,
  extractPageReferences,
  formatShortDateMd,
  getFacetDisplayLabel,
  getStandardFacetDef,
  getUpdateSourceLabel,
  listOrderedFacets,
  MEMORY_STANDARD_FACETS,
  MemoryFacetProposal,
  MemoryUpdateSource,
  normalizeFacetSlug,
  PaperMemoryCard,
  PaperMemoryFacet,
  parseMemoryRefineProposals,
} from "../core/paper-memory";
import { normalizeChatCompletionsEndpoint, stripThinkTags } from "../core/summary-ai";
import { loadSingleItemContextForAi } from "./ai-context-loader";
import { copyTextToClipboard } from "./annotation-store";
import type { PaperMemoryStore } from "./paper-memory-store";
import { getEffectiveSummaryAiConfig } from "./summary-ai-drawer";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createLayersSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGElement;
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [
    "m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z",
    "m2 12 8.58 3.91a2 2 0 0 0 1.66 0L22 12",
    "m2 17 8.58 3.91a2 2 0 0 0 1.66 0L22 17",
  ]) {
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

export interface PaperMemoryViewCallbacks {
  onToast: (message: string) => void;
  onSendToAi?: (item: any) => Promise<void>;
  onSendToAgent?: (item: any, card: PaperMemoryCard) => Promise<void>;
}

interface PendingUndoState {
  paperKey: string;
  facet: string;
  label: string;
  content: string;
  timer: ReturnType<typeof setTimeout>;
}

interface InlineEditState {
  facet: string;
  label: string;
  draft: string;
  source: MemoryUpdateSource;
  note?: string;
}

export class PaperMemoryView {
  readonly root: HTMLElement;
  private readonly doc: Document;
  private readonly store: PaperMemoryStore;
  private readonly callbacks: PaperMemoryViewCallbacks;

  private currentItem: any | null = null;
  private currentPaperKey: string | null = null;
  private card: PaperMemoryCard | null = null;

  private editState: InlineEditState | null = null;
  private customFormOpen = false;
  private historyFacet: string | null = null;
  private historyDiffRevision: number | null = null;

  private aiBusy = false;
  private aiStatusText = "";
  private aiProposals: Array<MemoryFacetProposal & { selected: boolean }> = [];
  private undoState: PendingUndoState | null = null;

  private unsubscribeStore: (() => void) | null = null;
  private loadToken = 0;

  // DOM refs
  private headerTitleEl!: HTMLElement;
  private headerMetaEl!: HTMLElement;
  private countBadgeEl!: HTMLElement;
  private actionBarEl!: HTMLElement;
  private undoBarEl!: HTMLElement;
  private bodyEl!: HTMLElement;

  constructor(
    doc: Document,
    store: PaperMemoryStore,
    callbacks: PaperMemoryViewCallbacks,
  ) {
    this.doc = doc;
    this.store = store;
    this.callbacks = callbacks;
    this.root = el(doc, "div", "np-mem-view");
    this.buildShell();

    this.unsubscribeStore = this.store.onChange((paperKey, updatedCard) => {
      if (this.currentPaperKey && paperKey === this.currentPaperKey) {
        this.card = updatedCard;
        this.renderBody();
      }
    });
  }

  dispose(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    if (this.undoState) {
      clearTimeout(this.undoState.timer);
      this.undoState = null;
    }
    this.root.remove();
  }

  getActiveItem(): any | null {
    return this.currentItem;
  }

  async setItem(
    itemOrId: any,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const regular = itemOrId ? this.store.resolveRegularItem(itemOrId) : null;
    const meta = regular ? this.store.getItemMeta(regular) : null;

    if (!regular || !meta) {
      this.currentItem = null;
      this.currentPaperKey = null;
      this.card = null;
      this.editState = null;
      this.historyFacet = null;
      this.aiProposals = [];
      this.renderBody();
      return;
    }

    const paperChanged = this.currentPaperKey !== meta.paperKey;
    if (!paperChanged && !options.force && this.card) {
      return;
    }

    this.currentItem = regular;
    this.currentPaperKey = meta.paperKey;
    if (paperChanged) {
      this.editState = null;
      this.customFormOpen = false;
      this.historyFacet = null;
      this.historyDiffRevision = null;
      this.aiProposals = [];
      this.aiStatusText = "";
    }

    const token = ++this.loadToken;
    const loaded = await this.store.getOrCreateCardForItem(regular);
    if (token !== this.loadToken || this.currentPaperKey !== meta.paperKey) {
      return;
    }
    this.card = loaded;
    this.renderBody();
  }

  async openFacetWithDraft(
    itemOrId: any,
    facet: string,
    draftSnippet: string,
    options: {
      source?: MemoryUpdateSource;
      note?: string;
      autoAiMerge?: boolean;
    } = {},
  ): Promise<void> {
    await this.setItem(itemOrId, { force: true });
    if (!this.currentItem || !this.card) return;

    const label = getFacetDisplayLabel(facet);
    if (options.autoAiMerge) {
      await this.runAiRefine({
        targetFacet: facet,
        targetLabel: label,
        annotationSnippet: draftSnippet,
      });
      return;
    }

    const existing = this.card.facets[facet]?.content || "";
    const combined = existing
      ? `${existing}\n\n${draftSnippet.trim()}`
      : draftSnippet.trim();
    this.editState = {
      facet,
      label,
      draft: combined,
      source: options.source ?? "annotation",
      note: options.note,
    };
    this.historyFacet = null;
    this.renderBody();
  }

  private buildShell(): void {
    const doc = this.doc;
    const head = el(doc, "div", "np-mem-header");
    const titleRow = el(doc, "div", "np-mem-title-row");
    const iconWrap = el(doc, "span", "np-mem-title-icon");
    iconWrap.appendChild(createLayersSvg(doc));
    const titleText = el(doc, "span", "np-mem-title-label", "研究记忆");
    this.countBadgeEl = el(doc, "span", "np-mem-count-badge", "0/6");
    titleRow.append(iconWrap, titleText, this.countBadgeEl);

    this.headerTitleEl = el(doc, "div", "np-mem-paper-title", "未选择文献");
    this.headerMetaEl = el(doc, "div", "np-mem-paper-meta");
    this.actionBarEl = el(doc, "div", "np-mem-header-actions");
    head.append(titleRow, this.headerTitleEl, this.headerMetaEl, this.actionBarEl);

    this.undoBarEl = el(doc, "div", "np-mem-undo-bar");
    this.undoBarEl.hidden = true;

    this.bodyEl = el(doc, "div", "np-mem-body");
    this.root.append(head, this.undoBarEl, this.bodyEl);
  }

  private renderHeaderActions(): void {
    const doc = this.doc;
    this.actionBarEl.replaceChildren();
    if (!this.currentItem || !this.card) return;

    const aiRefineAllBtn = el(
      doc,
      "button",
      "np-mem-hdr-btn is-accent",
      this.aiBusy ? "AI 提炼中…" : "✨ AI 提炼",
    );
    aiRefineAllBtn.type = "button";
    aiRefineAllBtn.disabled = this.aiBusy;
    aiRefineAllBtn.title = "基于全文/EasyRead译文与既有记忆，让 AI 生成多维度融合更新提案";
    aiRefineAllBtn.addEventListener("click", () => {
      void this.runAiRefine({});
    });

    const syncMdBtn = el(doc, "button", "np-mem-hdr-btn", "同步 MD");
    syncMdBtn.type = "button";
    syncMdBtn.title = "立即将研究记忆折叠区块镜像写入当前文献的本地 .md 笔记";
    syncMdBtn.addEventListener("click", () => {
      void this.handleManualSyncMd();
    });

    const sendAiBtn = el(doc, "button", "np-mem-hdr-btn", "加入 AI 对话");
    sendAiBtn.type = "button";
    sendAiBtn.title = "切换到 AI 助手并自动附带当前文献与研究记忆";
    sendAiBtn.addEventListener("click", () => {
      if (this.currentItem && this.callbacks.onSendToAi) {
        void this.callbacks.onSendToAi(this.currentItem);
      }
    });

    this.actionBarEl.append(aiRefineAllBtn, syncMdBtn, sendAiBtn);

    if (this.callbacks.onSendToAgent && countPopulatedFacets(this.card) > 0) {
      const agentBtn = el(doc, "button", "np-mem-hdr-btn", "Zotero Agent");
      agentBtn.type = "button";
      agentBtn.title = "将当前研究记忆发送到 Zotero Agent 输入框";
      agentBtn.addEventListener("click", () => {
        if (this.currentItem && this.card) {
          void this.callbacks.onSendToAgent?.(this.currentItem, this.card);
        }
      });
      this.actionBarEl.appendChild(agentBtn);
    }
  }

  private async handleManualSyncMd(): Promise<void> {
    if (!this.currentItem || !this.card) return;
    if (countPopulatedFacets(this.card) === 0) {
      this.callbacks.onToast("请先填写至少一条研究记忆再同步到 Markdown");
      return;
    }
    try {
      const paths = await this.store.syncCardToMarkdown(this.currentItem, {
        createIfMissing: true,
        cardOverride: this.card,
      });
      this.callbacks.onToast(
        paths.length
          ? `已同步研究记忆到 ${paths.length} 份本地 Markdown 笔记`
          : "未找到或未能写入本地 Markdown 笔记（可在设置中配置笔记目录）",
      );
    } catch (err) {
      this.callbacks.onToast(`同步失败：${String((err as Error)?.message || err)}`);
    }
  }

  private renderBody(): void {
    const doc = this.doc;
    this.bodyEl.replaceChildren();

    if (!this.currentItem || !this.card) {
      this.headerTitleEl.textContent = "未选择文献";
      this.headerMetaEl.textContent = "";
      this.countBadgeEl.textContent = "0/6";
      this.renderHeaderActions();
      this.bodyEl.appendChild(
        el(
          doc,
          "div",
          "np-mem-empty-panel",
          "请在 Zotero 文献列表中选中一篇文献，或打开 PDF 阅读器标签页，即可查看与持续迭代该论文的「研究记忆」。",
        ),
      );
      return;
    }

    const populatedCount = countPopulatedFacets(this.card);
    this.headerTitleEl.textContent = this.card.title || "未命名文献";
    this.headerTitleEl.title = this.card.title || "";
    const metaParts = [
      this.card.citekey ? `@${this.card.citekey}` : "",
      this.card.doi ? `DOI: ${this.card.doi}` : "",
    ].filter(Boolean);
    this.headerMetaEl.textContent = metaParts.join(" · ");
    this.countBadgeEl.textContent = `${populatedCount}/6`;
    this.renderHeaderActions();

    if (this.aiStatusText) {
      const banner = el(doc, "div", "np-mem-ai-status", this.aiStatusText);
      this.bodyEl.appendChild(banner);
    }

    // Inline AI Proposals Review Box (if any)
    if (this.aiProposals.length > 0) {
      this.renderProposalsBox(this.bodyEl);
    }

    const ordered = listOrderedFacets(this.card);
    const populatedSet = new Set(ordered.map((f) => f.facet));

    // 1. Overview slot (always pinned on top)
    const overviewFacet = ordered.find((f) => f.facet === "overview");
    if (overviewFacet) {
      this.renderFacetCard(overviewFacet, "is-overview");
    } else {
      this.renderEmptyOverviewSlot();
    }

    // 2. Other populated facets
    for (const facet of ordered) {
      if (facet.facet === "overview") continue;
      this.renderFacetCard(facet, "");
    }

    // 3. If editing a currently-empty facet (not overview), show draft editor here
    if (
      this.editState &&
      this.editState.facet !== "overview" &&
      !populatedSet.has(this.editState.facet)
    ) {
      const draftCard = el(doc, "div", "np-mem-facet is-draft");
      const head = el(doc, "div", "np-mem-facet-head");
      head.appendChild(
        el(doc, "span", "np-mem-facet-label", this.editState.label),
      );
      const body = el(doc, "div", "np-mem-facet-body");
      draftCard.append(head, body);
      this.mountInlineEditor(body, this.editState);
      this.bodyEl.appendChild(draftCard);
    }

    // 4. Bottom chips for remaining standard facets + custom facet
    const remaining = MEMORY_STANDARD_FACETS.filter(
      (def) => def.facet !== "overview" && !populatedSet.has(def.facet),
    );
    const addRow = el(doc, "div", "np-mem-add-row");
    for (const def of remaining) {
      const chip = el(doc, "button", "np-mem-chip", `+ ${def.label}`);
      chip.type = "button";
      chip.title = def.hint;
      chip.addEventListener("click", () => {
        this.editState = {
          facet: def.facet,
          label: def.label,
          draft: "",
          source: "manual",
        };
        this.historyFacet = null;
        this.renderBody();
      });
      addRow.appendChild(chip);
    }

    const customChip = el(doc, "button", "np-mem-chip is-custom", "+ 自定义维度");
    customChip.type = "button";
    customChip.addEventListener("click", () => {
      this.customFormOpen = !this.customFormOpen;
      this.renderBody();
    });
    addRow.appendChild(customChip);
    this.bodyEl.appendChild(addRow);

    if (this.customFormOpen) {
      this.renderCustomFacetForm();
    }
  }

  private renderEmptyOverviewSlot(): void {
    const doc = this.doc;
    const slot = el(doc, "div", "np-mem-facet is-overview is-empty");
    const head = el(doc, "div", "np-mem-facet-head");
    head.appendChild(el(doc, "span", "np-mem-facet-label", "文章概览"));

    const actions = el(doc, "div", "np-mem-facet-actions");
    const aiBtn = el(doc, "button", "np-mem-chip", "✨ AI 生成概览");
    aiBtn.type = "button";
    aiBtn.disabled = this.aiBusy;
    aiBtn.addEventListener("click", () => {
      void this.runAiRefine({ targetFacet: "overview", targetLabel: "文章概览" });
    });

    const addBtn = el(doc, "button", "np-mem-chip", "+ 填写概览");
    addBtn.type = "button";
    addBtn.addEventListener("click", () => {
      this.editState = {
        facet: "overview",
        label: "文章概览",
        draft: "",
        source: "manual",
      };
      this.historyFacet = null;
      this.renderBody();
    });

    actions.append(aiBtn, addBtn);
    head.appendChild(actions);
    slot.appendChild(head);

    if (this.editState?.facet === "overview") {
      const body = el(doc, "div", "np-mem-facet-body");
      slot.appendChild(body);
      this.mountInlineEditor(body, this.editState);
    }

    this.bodyEl.appendChild(slot);
  }

  private renderFacetCard(facet: PaperMemoryFacet, extraCls: string): void {
    const doc = this.doc;
    const label = getFacetDisplayLabel(facet.facet, facet.label);
    const cardEl = el(
      doc,
      "div",
      `np-mem-facet${extraCls ? ` ${extraCls}` : ""}`,
    );
    cardEl.dataset.facet = facet.facet;

    const head = el(doc, "div", "np-mem-facet-head");
    const labelWrap = el(doc, "div", "np-mem-facet-label-wrap");
    labelWrap.appendChild(el(doc, "span", "np-mem-facet-label", label));
    const dateStr = formatShortDateMd(facet.updatedAt);
    labelWrap.appendChild(
      el(
        doc,
        "span",
        "np-mem-facet-rev",
        `r${facet.revision}${dateStr ? ` · ${dateStr}` : ""}`,
      ),
    );
    head.appendChild(labelWrap);

    const actions = el(doc, "div", "np-mem-facet-actions");

    const aiMergeBtn = el(doc, "button", "np-mem-act-btn", "AI深化");
    aiMergeBtn.type = "button";
    aiMergeBtn.disabled = this.aiBusy;
    aiMergeBtn.title = "用 AI 结合原文/批注深化该维度";
    aiMergeBtn.addEventListener("click", () => {
      void this.runAiRefine({ targetFacet: facet.facet, targetLabel: label });
    });

    const editBtn = el(doc, "button", "np-mem-act-btn", "编辑");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
      this.editState = {
        facet: facet.facet,
        label,
        draft: facet.content,
        source: "manual",
      };
      this.historyFacet = null;
      this.renderBody();
    });

    const histCount = this.card?.history?.[facet.facet]?.length ?? 0;
    const histBtn = el(
      doc,
      "button",
      `np-mem-act-btn${this.historyFacet === facet.facet ? " is-active" : ""}`,
      histCount > 1 ? `历史(${histCount})` : "历史",
    );
    histBtn.type = "button";
    histBtn.addEventListener("click", () => {
      this.historyFacet = this.historyFacet === facet.facet ? null : facet.facet;
      this.historyDiffRevision = null;
      this.renderBody();
    });

    const clearBtn = el(doc, "button", "np-mem-act-btn is-danger", "清空");
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => {
      void this.handleClearFacet(facet);
    });

    actions.append(aiMergeBtn, editBtn, histBtn, clearBtn);
    head.appendChild(actions);
    cardEl.appendChild(head);

    const body = el(doc, "div", "np-mem-facet-body np-md");
    if (this.editState?.facet === facet.facet) {
      this.mountInlineEditor(body, this.editState);
    } else {
      renderMarkdownInto(body, facet.content, true, {
        onCopyCode: (code) => {
          copyTextToClipboard(code);
          this.callbacks.onToast("代码已复制");
        },
      });
      const pageRefs = extractPageReferences(facet.content);
      if (pageRefs.length > 0) {
        const refsRow = el(doc, "div", "np-mem-page-refs");
        for (const ref of pageRefs) {
          const jumpBtn = el(
            doc,
            "button",
            "np-mem-page-chip",
            `定位 p.${ref.page}`,
          );
          jumpBtn.type = "button";
          jumpBtn.addEventListener("click", () => {
            if (this.currentItem) {
              void this.store.openPdfAtPage(this.currentItem, ref.page);
            }
          });
          refsRow.appendChild(jumpBtn);
        }
        body.appendChild(refsRow);
      }
    }
    cardEl.appendChild(body);

    if (this.historyFacet === facet.facet) {
      this.renderHistoryPanel(cardEl, facet);
    }

    this.bodyEl.appendChild(cardEl);
  }

  private mountInlineEditor(
    container: HTMLElement,
    state: InlineEditState,
  ): void {
    const doc = this.doc;
    container.replaceChildren();

    const stdDef = getStandardFacetDef(state.facet);
    const textarea = el(doc, "textarea", "np-mem-editor");
    textarea.rows = 4;
    textarea.placeholder =
      stdDef?.placeholder || `填写「${state.label}」（支持 Markdown、LaTeX 与 [p.X] 页码引用）…`;
    textarea.value = state.draft;

    const footer = el(doc, "div", "np-mem-editor-actions");
    const tip = el(doc, "span", "np-mem-editor-tip", "Cmd/Ctrl+Enter 保存 · Esc 取消");

    const btns = el(doc, "div", "np-mem-editor-btns");
    const aiPolishBtn = el(doc, "button", "np-mem-btn", "✨ AI 融合");
    aiPolishBtn.type = "button";
    aiPolishBtn.disabled = this.aiBusy;
    aiPolishBtn.title = "让 AI 将草稿与原文/旧记忆融合成精炼版本";
    aiPolishBtn.addEventListener("click", () => {
      const draft = textarea.value.trim();
      this.editState = null;
      void this.runAiRefine({
        targetFacet: state.facet,
        targetLabel: state.label,
        annotationSnippet: draft || undefined,
      });
    });

    const cancelBtn = el(doc, "button", "np-mem-btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      this.editState = null;
      this.renderBody();
    });

    const saveBtn = el(doc, "button", "np-mem-btn is-primary", "保存");
    saveBtn.type = "button";
    const commitSave = async () => {
      const text = textarea.value.trim();
      if (!text) {
        this.callbacks.onToast("记忆内容不能为空");
        textarea.focus();
        return;
      }
      if (!this.currentItem) return;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      try {
        const res = await this.store.refineFacet(this.currentItem, {
          facet: state.facet,
          label: state.label,
          content: text,
          source: state.source,
          note: state.note,
        });
        this.card = res.card;
        this.editState = null;
        this.renderBody();
        this.callbacks.onToast(
          res.changed
            ? `已保存「${state.label}」(r${res.revision})`
            : "内容未变化",
        );
      } catch (err) {
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        this.callbacks.onToast(`保存失败：${String((err as Error)?.message || err)}`);
      }
    };
    saveBtn.addEventListener("click", () => void commitSave());

    textarea.addEventListener("keydown", (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        void commitSave();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.editState = null;
        this.renderBody();
      }
    });

    btns.append(aiPolishBtn, cancelBtn, saveBtn);
    footer.append(tip, btns);
    container.append(textarea, footer);

    setTimeout(() => {
      textarea.focus();
      const len = textarea.value.length;
      textarea.setSelectionRange?.(len, len);
    }, 0);
  }

  private renderHistoryPanel(cardEl: HTMLElement, facet: PaperMemoryFacet): void {
    const doc = this.doc;
    const history = this.card?.history?.[facet.facet] ?? [];
    const panel = el(doc, "div", "np-mem-history");

    const head = el(doc, "div", "np-mem-history-head");
    head.appendChild(el(doc, "span", "", `修订历史 (${history.length})`));
    const closeBtn = el(doc, "button", "np-mem-act-btn", "收起");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      this.historyFacet = null;
      this.historyDiffRevision = null;
      this.renderBody();
    });
    head.appendChild(closeBtn);
    panel.appendChild(head);

    if (!history.length) {
      panel.appendChild(el(doc, "div", "np-mem-history-empty", "暂无历史版本"));
      cardEl.appendChild(panel);
      return;
    }

    for (const rev of history) {
      const isCurrent = rev.revision === facet.revision;
      const row = el(
        doc,
        "div",
        `np-mem-history-item${isCurrent ? " is-current" : ""}`,
      );
      const rowHead = el(doc, "div", "np-mem-history-row-head");
      const metaLeft = el(
        doc,
        "span",
        "np-mem-history-meta",
        `r${rev.revision} · ${getUpdateSourceLabel(rev.source)} · ${formatShortDateMd(rev.createdAt)}${
          rev.note ? ` · ${rev.note}` : ""
        }`,
      );
      rowHead.appendChild(metaLeft);

      if (!isCurrent) {
        const rowBtns = el(doc, "div", "np-mem-history-btns");
        const diffBtn = el(
          doc,
          "button",
          "np-mem-act-btn",
          this.historyDiffRevision === rev.revision ? "隐藏对比" : "对比",
        );
        diffBtn.type = "button";
        diffBtn.addEventListener("click", () => {
          this.historyDiffRevision =
            this.historyDiffRevision === rev.revision ? null : rev.revision;
          this.renderBody();
        });

        const restoreBtn = el(doc, "button", "np-mem-act-btn is-accent", "恢复");
        restoreBtn.type = "button";
        restoreBtn.addEventListener("click", () => {
          void this.handleRestoreRevision(facet.facet, rev.revision);
        });
        rowBtns.append(diffBtn, restoreBtn);
        rowHead.appendChild(rowBtns);
      } else {
        rowHead.appendChild(el(doc, "span", "np-mem-history-cur-tag", "当前"));
      }

      row.appendChild(rowHead);
      row.appendChild(el(doc, "div", "np-mem-history-preview", rev.content));

      if (this.historyDiffRevision === rev.revision && !isCurrent) {
        const diffBox = el(doc, "div", "np-mem-diff-box");
        const lines = computeSimpleLineDiff(rev.content, facet.content);
        for (const dl of lines) {
          const prefix = dl.type === "added" ? "+ " : dl.type === "removed" ? "- " : "  ";
          diffBox.appendChild(
            el(doc, "div", `np-mem-diff-line is-${dl.type}`, `${prefix}${dl.text}`),
          );
        }
        row.appendChild(diffBox);
      }

      panel.appendChild(row);
    }

    cardEl.appendChild(panel);
  }

  private renderCustomFacetForm(): void {
    const doc = this.doc;
    const form = el(doc, "div", "np-mem-custom-form");
    const labelInput = el(doc, "input", "np-mem-custom-input");
    labelInput.type = "text";
    labelInput.placeholder = "自定义维度名称（如：工具变量与外生性）";

    const slugInput = el(doc, "input", "np-mem-custom-input");
    slugInput.type = "text";
    slugInput.placeholder = "可选英文标识 slug（如 iv_validity，留空自动生成）";

    const btns = el(doc, "div", "np-mem-editor-btns");
    const cancelBtn = el(doc, "button", "np-mem-btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      this.customFormOpen = false;
      this.renderBody();
    });

    const createBtn = el(doc, "button", "np-mem-btn is-primary", "开始填写");
    createBtn.type = "button";
    createBtn.addEventListener("click", () => {
      const displayLabel = labelInput.value.trim();
      const rawSlug = slugInput.value.trim();
      if (!displayLabel && !rawSlug) {
        this.callbacks.onToast("请输入维度名称");
        return;
      }
      const slug =
        normalizeFacetSlug(rawSlug || displayLabel) ||
        `custom_${Date.now().toString(36).slice(-4)}`;
      this.customFormOpen = false;
      this.editState = {
        facet: slug,
        label: displayLabel || slug,
        draft: "",
        source: "manual",
      };
      this.renderBody();
    });

    btns.append(cancelBtn, createBtn);
    form.append(labelInput, slugInput, btns);
    this.bodyEl.appendChild(form);
    setTimeout(() => labelInput.focus(), 0);
  }

  private renderProposalsBox(container: HTMLElement): void {
    const doc = this.doc;
    const box = el(doc, "div", "np-mem-proposal-box");
    const head = el(doc, "div", "np-mem-proposal-head");
    head.appendChild(
      el(doc, "span", "np-mem-proposal-title", `✨ AI 记忆融合提案（${this.aiProposals.length} 项）`),
    );
    const dismissBtn = el(doc, "button", "np-mem-act-btn", "丢弃");
    dismissBtn.type = "button";
    dismissBtn.addEventListener("click", () => {
      this.aiProposals = [];
      this.aiStatusText = "";
      this.renderBody();
    });
    head.appendChild(dismissBtn);
    box.appendChild(head);

    for (const prop of this.aiProposals) {
      const row = el(doc, "div", "np-mem-proposal-item");
      const top = el(doc, "label", "np-mem-proposal-check");
      const cb = el(doc, "input");
      cb.type = "checkbox";
      cb.checked = prop.selected;
      cb.addEventListener("change", () => {
        prop.selected = cb.checked;
      });
      const label = getFacetDisplayLabel(prop.facet, prop.label);
      const revTag = prop.previousRevision > 0 ? `r${prop.previousRevision} → r${prop.previousRevision + 1}` : "新建 r1";
      top.append(cb, el(doc, "strong", "", `${label} (${revTag})`));
      row.appendChild(top);

      if (prop.reason) {
        row.appendChild(el(doc, "div", "np-mem-proposal-reason", `变更说明：${prop.reason}`));
      }
      if (prop.previousContent) {
        row.appendChild(
          el(doc, "div", "np-mem-proposal-prev", `原记忆：${prop.previousContent}`),
        );
      }
      const editor = el(doc, "textarea", "np-mem-editor");
      editor.rows = 3;
      editor.value = prop.content;
      editor.addEventListener("input", () => {
        prop.content = editor.value;
      });
      row.appendChild(editor);
      box.appendChild(row);
    }

    const footer = el(doc, "div", "np-mem-proposal-footer");
    const applyBtn = el(doc, "button", "np-mem-btn is-primary", "确认写入研究记忆");
    applyBtn.type = "button";
    applyBtn.addEventListener("click", async () => {
      const selected = this.aiProposals.filter((p) => p.selected && p.content.trim());
      if (!selected.length || !this.currentItem) {
        this.callbacks.onToast("请至少勾选一条有效提案");
        return;
      }
      applyBtn.disabled = true;
      try {
        const res = await this.store.refineFacetsBatch(
          this.currentItem,
          selected,
          "ai_refine",
        );
        this.card = res.card;
        this.aiProposals = [];
        this.aiStatusText = "";
        this.renderBody();
        this.callbacks.onToast(`已融合更新 ${res.updatedFacets.length} 个记忆维度`);
      } catch (err) {
        applyBtn.disabled = false;
        this.callbacks.onToast(`写入失败：${String((err as Error)?.message || err)}`);
      }
    });
    footer.appendChild(applyBtn);
    box.appendChild(footer);
    container.appendChild(box);
  }

  private async handleClearFacet(facet: PaperMemoryFacet): Promise<void> {
    if (!this.currentItem || !this.card) return;
    const paperKey = this.card.paperKey;
    const label = getFacetDisplayLabel(facet.facet, facet.label);
    const savedContent = facet.content;

    try {
      const res = await this.store.clearFacet(this.currentItem, facet.facet);
      this.card = res.card;
      if (this.editState?.facet === facet.facet) this.editState = null;
      this.renderBody();

      if (this.undoState) clearTimeout(this.undoState.timer);
      const timer = setTimeout(() => {
        this.undoState = null;
        this.undoBarEl.hidden = true;
      }, 6000);
      this.undoState = {
        paperKey,
        facet: facet.facet,
        label,
        content: savedContent,
        timer,
      };
      this.renderUndoBar();
    } catch (err) {
      this.callbacks.onToast(`清空失败：${String((err as Error)?.message || err)}`);
    }
  }

  private renderUndoBar(): void {
    const doc = this.doc;
    this.undoBarEl.replaceChildren();
    if (!this.undoState) {
      this.undoBarEl.hidden = true;
      return;
    }
    const u = this.undoState;
    this.undoBarEl.hidden = false;
    this.undoBarEl.appendChild(
      el(doc, "span", "", `已清空「${u.label}」`),
    );
    const undoBtn = el(doc, "button", "np-mem-act-btn is-accent", "撤销");
    undoBtn.type = "button";
    undoBtn.addEventListener("click", async () => {
      if (!this.currentItem || this.currentPaperKey !== u.paperKey) return;
      clearTimeout(u.timer);
      this.undoState = null;
      this.undoBarEl.hidden = true;
      const res = await this.store.refineFacet(this.currentItem, {
        facet: u.facet,
        label: u.label,
        content: u.content,
        source: "restore",
        note: "撤销清空",
      });
      this.card = res.card;
      this.renderBody();
    });
    this.undoBarEl.appendChild(undoBtn);
  }

  private async handleRestoreRevision(facet: string, revision: number): Promise<void> {
    if (!this.currentItem) return;
    try {
      const res = await this.store.restoreRevision(this.currentItem, facet, revision);
      this.card = res.card;
      this.historyDiffRevision = null;
      this.renderBody();
      this.callbacks.onToast(
        res.changed ? `已恢复至 r${revision}（新版本 r${res.revision}）` : "恢复未产生变化",
      );
    } catch (err) {
      this.callbacks.onToast(`恢复失败：${String((err as Error)?.message || err)}`);
    }
  }

  async runAiRefine(options: {
    targetFacet?: string;
    targetLabel?: string;
    annotationSnippet?: string;
  }): Promise<void> {
    if (!this.currentItem || !this.card || this.aiBusy) return;
    const cfg = getEffectiveSummaryAiConfig();
    const endpoint = normalizeChatCompletionsEndpoint(cfg.baseUrl);
    if (!cfg.apiKey || !endpoint || !cfg.model) {
      this.callbacks.onToast("请先在 AI 助手右上角「配置」中填写 API Key 与模型");
      return;
    }

    const fetchFn = (this.doc.defaultView as any)?.fetch || globalThis.fetch;
    if (typeof fetchFn !== "function") {
      this.callbacks.onToast("当前环境不支持网络请求");
      return;
    }

    this.aiBusy = true;
    this.aiStatusText = options.targetLabel
      ? `正在请求 ${cfg.model} 深化「${options.targetLabel}」…`
      : `正在请求 ${cfg.model} 提炼全维度研究记忆…`;
    this.renderBody();

    try {
      const paperCtx = await loadSingleItemContextForAi(this.currentItem, "auto");
      const paperText = paperCtx ? formatPaperContextsForAi([paperCtx], 18000) : "";
      const prompt = buildMemoryRefinePrompt({
        title: this.card.title,
        card: this.card,
        paperContextText: paperText,
        targetFacet: options.targetFacet,
        targetLabel: options.targetLabel,
        annotationSnippet: options.annotationSnippet,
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
          temperature: 0.3,
        }),
      });

      if (!response.ok) {
        const errText = (await response.text().catch(() => "")).slice(0, 240);
        throw new Error(`HTTP ${response.status}${errText ? `：${errText}` : ""}`);
      }

      const data = await response.json();
      const rawContent = stripThinkTags(
        String(data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? ""),
      );
      const parsed = parseMemoryRefineProposals(rawContent, this.card);
      if (!parsed.length) {
        this.aiStatusText = "AI 认为当前材料未带来需要更新的新增认知（或返回格式未解析出变更）。";
        this.aiProposals = [];
      } else {
        this.aiStatusText = "";
        this.aiProposals = parsed.map((p) => ({ ...p, selected: true }));
      }
    } catch (err) {
      this.aiStatusText = `AI 提炼失败：${String((err as Error)?.message || err)}`;
    } finally {
      this.aiBusy = false;
      this.renderBody();
    }
  }
}
