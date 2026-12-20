import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bindPreferencesWindow,
  getNormalizedTagName,
} from "../src/zotero/preferences-pane";

type Listener = (ev?: any) => void;

class MockXmlElement {
  tagName: string;
  localName: string;
  id = "";
  type = "";
  min = "";
  max = "";
  value = "";
  checked = false;
  dataset: Record<string, string> = {};
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();

  constructor(prefixedTag: string, attrs: Record<string, string> = {}) {
    this.tagName = prefixedTag;
    const colon = prefixedTag.indexOf(":");
    this.localName = colon >= 0 ? prefixedTag.slice(colon + 1) : prefixedTag;
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, v);
      if (k === "id") this.id = v;
      if (k === "type") this.type = v;
      if (k === "min") this.min = v;
      if (k === "max") this.max = v;
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(event: string, fn: Listener): void {
    const list = this.listeners.get(event) || [];
    list.push(fn);
    this.listeners.set(event, list);
  }

  dispatch(event: string): void {
    for (const fn of this.listeners.get(event) || []) {
      fn({ target: this });
    }
  }
}

describe("preferences-pane XHTML namespace binding", () => {
  const prefStore = new Map<string, unknown>();
  const origZotero = (globalThis as any).Zotero;

  beforeEach(() => {
    prefStore.clear();
    (globalThis as any).Zotero = {
      Prefs: {
        get(key: string) {
          return prefStore.get(key);
        },
        set(key: string, val: unknown) {
          prefStore.set(key, val);
        },
      },
    };
  });

  afterEach(() => {
    (globalThis as any).Zotero = origZotero;
  });

  it("normalizes XML-prefixed tag names like html:input, html:select, html:textarea", () => {
    expect(getNormalizedTagName({ tagName: "html:input", localName: "input" })).toBe("input");
    expect(getNormalizedTagName({ tagName: "html:select", localName: "select" })).toBe("select");
    expect(getNormalizedTagName({ tagName: "html:textarea", localName: "textarea" })).toBe("textarea");
    expect(getNormalizedTagName({ tagName: "HTML:INPUT" })).toBe("input");
  });

  it("loads and persists prefs for XML-namespaced controls on input and change events", () => {
    const folderInput = new MockXmlElement("html:input", {
      id: "np-pref-md-folder",
      type: "text",
      "data-np-pref": "md.folder",
    });
    const templateInput = new MockXmlElement("html:input", {
      id: "np-pref-md-filename",
      type: "text",
      "data-np-pref": "md.filenameTemplate",
    });
    const checkboxInput = new MockXmlElement("html:input", {
      type: "checkbox",
      "data-np-pref": "md.autoLinkDefaultNote",
    });
    const numInput = new MockXmlElement("html:input", {
      type: "number",
      min: "9",
      max: "26",
      "data-np-pref": "md.fontSize",
    });
    const selectInput = new MockXmlElement("html:select", {
      "data-np-pref": "summary.pageSize",
    });
    const textareaInput = new MockXmlElement("html:textarea", {
      "data-np-pref": "md.noteTemplate",
    });
    const shortcutInput = new MockXmlElement("html:input", {
      type: "text",
      "data-np-pref": "library.pinShortcut",
    });

    const allPrefEls = [
      folderInput,
      templateInput,
      checkboxInput,
      numInput,
      selectInput,
      textareaInput,
      shortcutInput,
    ];

    const root = new MockXmlElement("vbox", { id: "notesplus-preferences-root" }) as any;
    root.querySelectorAll = (selector: string) => {
      if (selector === "[data-np-pref]") return allPrefEls;
      return [];
    };

    const mockWin = {
      document: {
        getElementById(id: string) {
          if (id === "notesplus-preferences-root") return root;
          if (id === "np-pref-md-folder") return folderInput;
          return null;
        },
      },
    } as unknown as Window;

    bindPreferencesWindow(mockWin);

    // Defaults populated
    expect(checkboxInput.checked).toBe(true);
    expect(numInput.value).toBe("13");
    expect(selectInput.value).toBe("50");
    expect(shortcutInput.value).toBe("Shift+P");

    // Typing into text / textarea saves immediately on `input` (without requiring blur/`change`)
    folderInput.value = "/Users/mac/Vault/Papers";
    folderInput.dispatch("input");
    expect(prefStore.get("extensions.zotero.notesplus.md.folder")).toBe("/Users/mac/Vault/Papers");

    templateInput.value = "{{citekey}}/{{title}}";
    templateInput.dispatch("input");
    expect(prefStore.get("extensions.zotero.notesplus.md.filenameTemplate")).toBe("{{citekey}}/{{title}}");

    textareaInput.value = "# {{title}}\n\nNotes";
    textareaInput.dispatch("input");
    expect(prefStore.get("extensions.zotero.notesplus.md.noteTemplate")).toBe("# {{title}}\n\nNotes");

    checkboxInput.checked = false;
    checkboxInput.dispatch("change");
    expect(prefStore.get("extensions.zotero.notesplus.md.autoLinkDefaultNote")).toBe(false);

    numInput.value = "16";
    numInput.dispatch("input");
    expect(prefStore.get("extensions.zotero.notesplus.md.fontSize")).toBe(16);

    selectInput.value = "100";
    selectInput.dispatch("change");
    expect(prefStore.get("extensions.zotero.notesplus.summary.pageSize")).toBe(100);

    shortcutInput.value = "alt+p";
    shortcutInput.dispatch("change");
    expect(shortcutInput.value).toBe("Alt+P");
    expect(prefStore.get("extensions.zotero.notesplus.library.pinShortcut")).toBe("Alt+P");
  });

  it("keeps addon/content/preferences.xhtml free of unescaped XML characters in attributes", async () => {
    const fsSpecifier = "node:fs";
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (fileUrl: URL, encoding: string) => string;
    };
    const xhtmlUrl = new URL("../addon/content/preferences.xhtml", import.meta.url);
    const content = fsMod.readFileSync(xhtmlUrl, "utf8");
    // In strict XML/XHTML (Gecko/Zotero preferences), `<` or unescaped `&` inside attribute values aborts parsing.
    const attrMatches = [...content.matchAll(/\s[a-zA-Z0-9:_-]+="([^"]*)"/g)];
    expect(attrMatches.length).toBeGreaterThan(10);
    for (const m of attrMatches) {
      const val = m[1];
      expect(val).not.toContain("<");
      expect(val).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/);
    }
  });
});
