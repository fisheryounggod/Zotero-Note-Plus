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
import { ReaderEnhancementsController } from "./zotero/reader-enhancements";
import { SummaryTabController } from "./zotero/summary-tab";

export class NotesPlusAddon {
  readonly config = ADDON_CONFIG;
  readonly hooks = hooks;
  readonly store: AnnotationStore;
  readonly mdStore: MdNotesStore;
  readonly mdSidebar: MdSidebarController;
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
    );
    this.globalAiSidebar = new GlobalAiSidebarController(this.mdSidebar, this.summaryTab);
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
      onWriteSelectionToLog: async (_reader, payload) => {
        await this.summaryTab.appendLogEntry(payload);
      },
    });
  }
}

export const addon = new NotesPlusAddon();
