import { addon } from "./addon";
import { ADDON_CONFIG } from "./core/constants";
import { bindPreferencesWindow } from "./zotero/preferences-pane";
import {
  insertExcalidrawToolbarButton,
  removeExcalidrawToolbarButton,
} from "./zotero/excalidraw-tab";
import {
  insertSummaryToolbarButton,
  removeSummaryToolbarButton,
} from "./zotero/summary-tab";

const STYLESHEET_ID = `${ADDON_CONFIG.addonRef}-stylesheet`;
const HTML_NS = "http://www.w3.org/1999/xhtml";

let preferencePaneID: string | undefined;
const windowKeyHandlers = new Map<Window, (ev: KeyboardEvent) => void>();

function promiseLike(value: unknown): Promise<void> {
  if (value && typeof (value as PromiseLike<unknown>).then === "function") {
    return Promise.resolve(value as PromiseLike<unknown>).then(() => undefined);
  }
  return Promise.resolve();
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return Boolean(el.isContentEditable || tag === "input" || tag === "textarea" || tag === "select");
}

function insertStylesheet(win: Window): void {
  const doc = win.document;
  doc.getElementById(STYLESHEET_ID)?.remove();
  const link = doc.createElementNS(HTML_NS, "link") as unknown as HTMLLinkElement;
  link.id = STYLESHEET_ID;
  link.rel = "stylesheet";
  link.href = `${rootURI}content/notesPlus.css?v=${encodeURIComponent(ADDON_CONFIG.version)}`;
  doc.documentElement?.appendChild(link as unknown as Node);
}

function removeStylesheet(win: Window): void {
  win.document.getElementById(STYLESHEET_ID)?.remove();
}

function registerMenus(): void {
  if (!Zotero.MenuManager?.registerMenu) return;

  // Library Item Context Menu > Pin / Unpin Item(s)
  Zotero.MenuManager.registerMenu({
    menuID: `${ADDON_CONFIG.addonRef}-item-pin`,
    pluginID: ADDON_CONFIG.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        label: "钉住到列表顶部 (Shift+P)",
        onShowing: (ev: any, context: any) => {
          const win = ev?.target?.ownerGlobal || Zotero.getMainWindow?.();
          const state = addon.itemPinning.getSelectionPinState(win);
          if (!state.supportedView || !state.pinnableKeys.length) {
            context?.setVisible?.(false);
            return;
          }
          context?.setVisible?.(true);
          const count = state.pinnableKeys.length;
          const label = state.allPinned
            ? count > 1
              ? `取消钉住选中项 (${count}) (${state.shortcut})`
              : `取消钉住 (${state.shortcut})`
            : count > 1
              ? `钉住选中项到列表顶部 (${count}) (${state.shortcut})`
              : `钉住到列表顶部 (${state.shortcut})`;
          context?.menuElem?.setAttribute?.("label", label);
        },
        onCommand: (ev: any) => {
          const win = ev?.target?.ownerGlobal || Zotero.getMainWindow?.();
          void addon.itemPinning.toggleSelectedItems(win);
        },
      },
    ],
  });

  // Library Item Context Menu > AI Interpret selected item(s) / PDF / EasyRead translation
  Zotero.MenuManager.registerMenu({
    menuID: `${ADDON_CONFIG.addonRef}-item-ai-interpret`,
    pluginID: ADDON_CONFIG.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        label: "Notes-Plus：AI 解读选中条目 / 附件 (Shift+A)",
        onShowing: (_ev: any, context: any) => {
          const shortcut = addon.globalAiSidebar.getShortcut();
          context?.menuElem?.setAttribute?.(
            "label",
            `Notes-Plus：AI 解读选中条目 / 附件 (${shortcut})`,
          );
        },
        onCommand: (ev: any) => {
          const win = ev?.target?.ownerGlobal || Zotero.getMainWindow?.();
          void addon.globalAiSidebar.openAndInterpretSelection(win);
        },
      },
    ],
  });

  // Library Item Context Menu > Excalidraw viewer/editor & send selected items/notes to Excalidraw
  Zotero.MenuManager.registerMenu({
    menuID: `${ADDON_CONFIG.addonRef}-item-excalidraw-open`,
    pluginID: ADDON_CONFIG.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        label: "Notes-Plus：打开 / 查看 Excalidraw 白板",
        onCommand: (ev: any) => {
          const win = ev?.target?.ownerGlobal || Zotero.getMainWindow?.();
          void addon.excalidrawTab.openForSelectedLibraryItems(win);
        },
      },
      {
        menuType: "menuitem",
        label: "Notes-Plus：将选中条目 / 笔记加入 Excalidraw",
        onCommand: (ev: any) => {
          const win = ev?.target?.ownerGlobal || Zotero.getMainWindow?.();
          void addon.excalidrawTab.sendSelectedLibraryItemsToExcalidraw(win);
        },
      },
    ],
  });

  // Tools Menu > Excalidraw Whiteboard
  Zotero.MenuManager.registerMenu({
    menuID: `${ADDON_CONFIG.addonRef}-tools-excalidraw`,
    pluginID: ADDON_CONFIG.addonID,
    target: "main/menubar/tools",
    menus: [
      {
        menuType: "menuitem",
        label: "Notes-Plus：打开 Excalidraw 白板 (Shift+E)",
        onCommand: () => {
          void addon.excalidrawTab.openCanvas();
        },
      },
    ],
  });
}

async function onStartup(): Promise<void> {
  await Promise.all([
    promiseLike(Zotero.initializationPromise),
    promiseLike(Zotero.unlockPromise),
    promiseLike(Zotero.uiReadyPromise),
  ]);

  if (Zotero.PreferencePanes?.register) {
    preferencePaneID = await Zotero.PreferencePanes.register({
      pluginID: ADDON_CONFIG.addonID,
      id: `${ADDON_CONFIG.addonRef}-preferences`,
      src: `${rootURI}content/preferences.xhtml`,
      label: "笔记加强 (Notes-Plus)",
      image: `${rootURI}content/icons/notesplus.svg`,
      stylesheets: [`${rootURI}content/preferences.css`],
    });
  }

  registerMenus();
  addon.marginComments.start();
  addon.readerEnhancements.start();
  addon.mdSidebar.start();
  addon.itemPinning.start();
  addon.collectionCounts.start();

  for (const win of Zotero.getMainWindows?.() ?? []) {
    await onMainWindowLoad(win);
  }

  addon.initialized = true;
}

async function onMainWindowLoad(win: Window): Promise<void> {
  try {
    (win as any).MozXULElement?.insertFTLIfNeeded?.("notesplus.ftl");
  } catch {
    // ignore
  }
  insertStylesheet(win);
  insertSummaryToolbarButton(win, () => {
    void addon.globalAiSidebar.showSummaryForWindow(win);
  });
  insertExcalidrawToolbarButton(win, () => {
    void addon.excalidrawTab.openCanvas();
  });
  addon.itemPinning.attachWindow(win);
  addon.collectionCounts.attachWindow(win);
  addon.globalAiSidebar.attachWindow(win);

  if (!windowKeyHandlers.has(win)) {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        !isEditableTarget(ev.target)
      ) {
        const key = ev.key.toLowerCase();
        if (key === "n") {
          ev.preventDefault();
          void addon.globalAiSidebar.showSummaryForWindow(win);
        } else if (key === "e") {
          ev.preventDefault();
          void addon.excalidrawTab.openCanvas();
        }
      }
    };
    win.addEventListener("keydown", onKeyDown, false);
    windowKeyHandlers.set(win, onKeyDown);
  }
}

async function onMainWindowUnload(win: Window): Promise<void> {
  addon.globalAiSidebar.detachWindow(win);
  addon.collectionCounts.detachWindow(win);
  addon.itemPinning.detachWindow(win);
  removeExcalidrawToolbarButton(win);
  removeSummaryToolbarButton(win);
  removeStylesheet(win);
  const handler = windowKeyHandlers.get(win);
  if (handler) {
    win.removeEventListener("keydown", handler, false);
    windowKeyHandlers.delete(win);
  }
}

async function onShutdown(): Promise<void> {
  addon.globalAiSidebar.stop();
  addon.summaryTab.unmount();
  addon.excalidrawTab.closeAll();
  addon.collectionCounts.stop();
  addon.itemPinning.stop();
  addon.mdSidebar.stop();
  addon.readerEnhancements.stop();
  addon.marginComments.stop();

  for (const win of Zotero.getMainWindows?.() ?? []) {
    await onMainWindowUnload(win);
  }

  if (preferencePaneID) {
    try {
      Zotero.PreferencePanes?.unregister?.(preferencePaneID);
    } catch {
      // ignore
    }
    preferencePaneID = undefined;
  }

  try {
    Zotero.MenuManager?.unregisterAll?.(ADDON_CONFIG.addonID);
  } catch {
    // ignore
  }

  addon.alive = false;
  addon.initialized = false;
  delete Zotero[ADDON_CONFIG.addonInstance];
}

function onPrefsLoad(win: Window): void {
  bindPreferencesWindow(win);
}

export default {
  onStartup,
  onMainWindowLoad,
  onMainWindowUnload,
  onShutdown,
  onPrefsLoad,
};
