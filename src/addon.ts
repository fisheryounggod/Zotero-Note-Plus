import { ADDON_CONFIG } from "./core/constants";
import hooks from "./hooks";
import { AnnotationStore } from "./zotero/annotation-store";
import { CollectionCountsController } from "./zotero/collection-counts";
import { ExcalidrawTabController } from "./zotero/excalidraw-tab";
import { GlobalAiSidebarController } from "./zotero/global-ai-sidebar";
import { ItemPinningController } from "./zotero/item-pinning";
import { MarginCommentsController } from "./zotero/margin-comments";
import { MdNotesStore } from "./zotero/md-notes-store";
import { MdSidebarController } from "./zotero/md-sidebar-pane";
import { PaperMemoryStore } from "./zotero/paper-memory-store";
import { ReaderEnhancementsController } from "./zotero/reader-enhancements";
import { SummaryTabController } from "./zotero/summary-tab";

export class NotesPlusAddon {
  readonly config = ADDON_CONFIG;
  readonly hooks = hooks;
  readonly store: AnnotationStore;
  readonly mdStore: MdNotesStore;
  readonly mdSidebar: MdSidebarController;
  readonly paperMemory: PaperMemoryStore;
  readonly marginComments: MarginCommentsController;
  readonly excalidrawTab: ExcalidrawTabController;
  readonly summaryTab: SummaryTabController;
  readonly readerEnhancements: ReaderEnhancementsController;
  readonly itemPinning: ItemPinningController;
  readonly collectionCounts: CollectionCountsController;
  readonly globalAiSidebar: GlobalAiSidebarController;
  alive = true;
  initialized = false;

  get excalidrawBridge() {
    return this.excalidrawTab.bridge;
  }

  constructor() {
    this.store = new AnnotationStore();
    this.mdStore = new MdNotesStore();
    this.mdSidebar = new MdSidebarController(this.mdStore);
    this.paperMemory = new PaperMemoryStore(this.mdStore, (mdPath) => {
      this.mdSidebar.refreshForPath(mdPath);
    });
    this.marginComments = new MarginCommentsController(this.store);
    this.excalidrawTab = new ExcalidrawTabController(this.store);
    this.itemPinning = new ItemPinningController();
    this.collectionCounts = new CollectionCountsController();
    this.summaryTab = new SummaryTabController(
      this.store,
      this.mdStore,
      (mdPath) => {
        this.mdSidebar.refreshForPath(mdPath);
      },
      this.excalidrawTab,
      this.paperMemory,
      (record) => {
        const snippet = [
          record.text ? `> ${record.text.replace(/\n+/g, " ").trim()}` : "",
          record.comment ? `思考：${record.comment.trim()}` : "",
          record.pageLabel ? `[p.${record.pageLabel}]` : "",
        ]
          .filter(Boolean)
          .join("\n");
        const targetId = record.parentItemID || record.attachmentID;
        void this.globalAiSidebar.openFacetDraftInMemory(
          undefined,
          targetId,
          "idea_logic",
          snippet,
          { source: "annotation", note: "从笔记汇总引用" },
        );
      },
    );
    this.globalAiSidebar = new GlobalAiSidebarController(
      this.mdSidebar,
      this.summaryTab,
      this.paperMemory,
    );
    this.readerEnhancements = new ReaderEnhancementsController(this.store, {
      onMarginModeChanged: () => this.marginComments.notifyPreferencesChanged(),
      onRevealInMargin: (reader, keys) => this.marginComments.revealInMargin(reader, keys),
      onOpenSummaryForAttachment: (attachmentID) =>
        this.globalAiSidebar.showSummaryForWindow(Zotero.getMainWindow?.(), { attachmentID }),
      onToggleMdPane: (reader) => this.globalAiSidebar.toggleMarkdownForReader(reader),
      isMdPaneOpen: () => this.globalAiSidebar.isMarkdownOpen(),
      onInsertMarkdownToMdPane: (reader, markdown) =>
        this.globalAiSidebar.appendMarkdownForReader(reader, markdown),
      onInsertRecordsToMdPane: (reader, records) =>
        this.globalAiSidebar.appendRecordsForReader(reader, records),
      onSendToMemory: async (reader, facet, payload) => {
        const win = Zotero?.getMainWindow?.();
        const snippetParts = [
          payload.snippet ? payload.snippet.trim() : "",
          payload.pageLabel ? `[p.${payload.pageLabel}]` : "",
          payload.note ? `批注：${payload.note.trim()}` : "",
        ].filter(Boolean);
        await this.globalAiSidebar.openFacetDraftInMemory(
          win,
          reader?.itemID,
          facet,
          snippetParts.join(" "),
          {
            source: "annotation",
            note: payload.pageLabel ? `PDF p.${payload.pageLabel}` : undefined,
            autoAiMerge: payload.autoAiMerge,
          },
        );
      },
      onWriteSelectionToLog: async (_reader, payload) => {
        await this.summaryTab.appendLogEntry(payload);
      },
    });
  }
}

export const addon = new NotesPlusAddon();
