import { DEFAULT_COLLECTION_COUNT_MODE } from "../core/collection-counts";
import { DEFAULT_PREFS } from "../core/constants";
import {
  DEFAULT_PIN_SHORTCUT,
  normalizeShortcut,
  parseShortcut,
} from "../core/pinned-items";
import {
  getMdNotesPreferences,
  getRawPref,
  getToolAutoTags,
  setRawPref,
  setToolAutoTags,
} from "../core/prefs";
import { MdNotesStore } from "./md-notes-store";

const PREF_ROOT_ID = "notesplus-preferences-root";

const MD_PREF_MAP: Record<string, keyof ReturnType<typeof getMdNotesPreferences>> = {
  "md.folder": "folder",
  "md.filenameTemplate": "filenameTemplate",
  "md.noteTemplate": "noteTemplate",
  "md.autoLinkDefaultNote": "autoLinkDefaultNote",
  "md.splitPreview": "splitPreview",
  "md.fontSize": "fontSize",
  "md.readerPane": "readerPane",
  "md.readerPaneWidth": "readerPaneWidth",
};

const KNOWN_DEFAULTS: Record<string, string | number | boolean> = {
  "margin.mode": DEFAULT_PREFS.marginMode,
  "margin.leftPercent": DEFAULT_PREFS.marginLeftPercent,
  "margin.rightPercent": DEFAULT_PREFS.marginRightPercent,
  "margin.fontSize": DEFAULT_PREFS.marginFontSize,
  "margin.showEmptyCards": DEFAULT_PREFS.marginShowEmptyCards,
  "margin.types.highlight": DEFAULT_PREFS.marginTypes.highlight,
  "margin.types.underline": DEFAULT_PREFS.marginTypes.underline,
  "margin.types.note": DEFAULT_PREFS.marginTypes.note,
  "margin.types.text": DEFAULT_PREFS.marginTypes.text,
  "margin.types.image": DEFAULT_PREFS.marginTypes.image,
  "margin.types.ink": DEFAULT_PREFS.marginTypes.ink,
  "annotation.autoDisableNoteImageText": DEFAULT_PREFS.autoDisableNoteImageText,
  "annotation.hideSidebarInk": DEFAULT_PREFS.hideSidebarInk,
  "annotation.straightInkDefault": DEFAULT_PREFS.straightInkDefault,
  "annotation.inkMarkerDefault": DEFAULT_PREFS.inkMarkerDefault,
  "annotation.inkMarkerOpacity": DEFAULT_PREFS.inkMarkerOpacity,
  "annotation.markdownPreview": DEFAULT_PREFS.markdownPreview,
  "summary.pageSize": DEFAULT_PREFS.summaryPageSize,
  "summary.includeEasyRead": true,
  "summary.easyReadIncludeDiscussions": true,
  "ai.translateTarget": "auto",
  "ai.shortcut": "Shift+A",
  "library.pinShortcut": DEFAULT_PIN_SHORTCUT,
  "collectionCount.enabled": true,
  "collectionCount.mode": DEFAULT_COLLECTION_COUNT_MODE,
  "excalidraw.obsidianVault": "llm-wiki",
  "memory.autoMirrorToMd": true,
  "memory.shortcut": "Shift+M",
};

/**
 * In Zotero's XHTML preference fragments (`<html:input>`, `<html:select>`,
 * `<html:textarea>`), `el.tagName` retains the XML namespace prefix
 * (`"html:input"`), whereas `el.localName` is the unprefixed element name (`"input"`).
 */
export function getNormalizedTagName(el: { localName?: string; tagName?: string }): string {
  const raw = el.localName || el.tagName || "";
  const lower = raw.toLowerCase();
  const colonIdx = lower.indexOf(":");
  return colonIdx >= 0 ? lower.slice(colonIdx + 1) : lower;
}

export function bindPreferencesWindow(win: Window): void {
  const doc = win?.document;
  if (!doc) return;
  const root = doc.getElementById(PREF_ROOT_ID);
  if (!root) return;

  if (root.dataset?.npShowingBound !== "1") {
    if (root.dataset) root.dataset.npShowingBound = "1";
    root.addEventListener("showing", () => {
      bindPreferencesWindow(win);
    });
  }

  const effectiveMd = getMdNotesPreferences();
  const readEffective = <T>(key: string, fallback: T): T => {
    const mapped = MD_PREF_MAP[key];
    if (mapped) {
      return effectiveMd[mapped] as unknown as T;
    }
    const defaultVal = Object.prototype.hasOwnProperty.call(KNOWN_DEFAULTS, key)
      ? (KNOWN_DEFAULTS[key] as unknown as T)
      : fallback;
    return getRawPref(key, defaultVal);
  };

  root.querySelectorAll<HTMLElement>("[data-np-pref]").forEach((el) => {
    const key = el.getAttribute("data-np-pref");
    if (!key) return;
    const tag = getNormalizedTagName(el);

    if (tag === "input") {
      const input = el as HTMLInputElement;
      const inputType = (input.getAttribute?.("type") || input.type || "text").toLowerCase();

      if (inputType === "checkbox") {
        input.checked = Boolean(readEffective(key, input.checked));
        if (input.dataset.npBound === "1") return;
        input.dataset.npBound = "1";
        input.addEventListener("change", () => {
          setRawPref(key, Boolean(input.checked));
        });
      } else if (inputType === "number") {
        input.value = String(readEffective(key, Number(input.value) || 0));
        if (input.dataset.npBound === "1") return;
        input.dataset.npBound = "1";
        const commitNumber = (clampDisplay: boolean) => {
          const raw = input.value.trim();
          if (!raw) return;
          const min = input.min !== "" ? Number(input.min) : NaN;
          const max = input.max !== "" ? Number(input.max) : NaN;
          let num = Number(raw);
          if (!Number.isFinite(num)) return;
          if (Number.isFinite(min) && num < min) {
            if (!clampDisplay) return;
            num = min;
          }
          if (Number.isFinite(max) && num > max) {
            if (!clampDisplay) return;
            num = max;
          }
          const rounded = Math.round(num);
          if (clampDisplay) input.value = String(rounded);
          setRawPref(key, rounded);
        };
        input.addEventListener("input", () => commitNumber(false));
        input.addEventListener("change", () => commitNumber(true));
      } else if (inputType === "text" || inputType === "password") {
        const isShortcutPref = key === "library.pinShortcut" || key === "ai.shortcut";
        const shortcutFallback = key === "ai.shortcut" ? "Shift+A" : DEFAULT_PIN_SHORTCUT;
        const initialVal = isShortcutPref
          ? normalizeShortcut(String(readEffective(key, shortcutFallback)), shortcutFallback)
          : String(readEffective(key, ""));
        input.value = initialVal;
        if (input.dataset.npBound === "1") return;
        input.dataset.npBound = "1";
        input.addEventListener("input", () => {
          if (isShortcutPref) {
            const parsed = parseShortcut(input.value);
            if (parsed) setRawPref(key, parsed.canonical);
            return;
          }
          setRawPref(key, input.value.trim());
        });
        input.addEventListener("change", () => {
          if (isShortcutPref) {
            const nextValue = normalizeShortcut(input.value, shortcutFallback);
            input.value = nextValue;
            setRawPref(key, nextValue);
            return;
          }
          setRawPref(key, input.value.trim());
        });
      }
    } else if (tag === "textarea") {
      const ta = el as HTMLTextAreaElement;
      ta.value = String(readEffective(key, ""));
      if (ta.dataset.npBound === "1") return;
      ta.dataset.npBound = "1";
      const commitText = () => {
        setRawPref(key, ta.value);
      };
      ta.addEventListener("input", commitText);
      ta.addEventListener("change", commitText);
    } else if (tag === "select") {
      const select = el as HTMLSelectElement;
      select.value = String(readEffective(key, select.value));
      if (select.dataset.npBound === "1") return;
      select.dataset.npBound = "1";
      const commitSelect = () => {
        const raw = select.value;
        const asNum = Number(raw);
        setRawPref(key, key.endsWith("pageSize") && Number.isFinite(asNum) ? asNum : raw);
      };
      select.addEventListener("change", commitSelect);
      select.addEventListener("input", commitSelect);
    }
  });

  // Folder browse button for md.folder
  const pickBtn = doc.getElementById("np-btn-pick-md-folder") as HTMLButtonElement | null;
  const folderInput = doc.getElementById("np-pref-md-folder") as HTMLInputElement | null;
  if (pickBtn && folderInput && pickBtn.dataset.npBound !== "1") {
    pickBtn.dataset.npBound = "1";
    const mdStore = new MdNotesStore();
    pickBtn.addEventListener("click", async () => {
      const picked = await mdStore.pickFolder(win);
      if (picked) {
        folderInput.value = picked;
        setRawPref("md.folder", picked);
      }
    });
  }

  // Folder browse button for excalidraw.folder
  const pickExBtn = doc.getElementById("np-btn-pick-excalidraw-folder") as HTMLButtonElement | null;
  const exFolderInput = doc.getElementById("np-pref-excalidraw-folder") as HTMLInputElement | null;
  if (pickExBtn && exFolderInput && pickExBtn.dataset.npBound !== "1") {
    pickExBtn.dataset.npBound = "1";
    const mdStore = new MdNotesStore();
    pickExBtn.addEventListener("click", async () => {
      const picked = await mdStore.pickFolder(win);
      if (picked) {
        exFolderInput.value = picked;
        setRawPref("excalidraw.folder", picked);
      }
    });
  }

  const autoTags = getToolAutoTags();
  root.querySelectorAll<HTMLInputElement>("[data-np-tool-tag]").forEach((input) => {
    const tool = input.getAttribute("data-np-tool-tag");
    if (!tool) return;
    input.value = (autoTags[tool] || []).join(", ");
    if (input.dataset.npBound === "1") return;
    input.dataset.npBound = "1";
    const commitTags = () => {
      setToolAutoTags(tool, input.value);
    };
    input.addEventListener("input", commitTags);
    input.addEventListener("change", commitTags);
  });
}
