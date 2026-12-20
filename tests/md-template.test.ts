import { describe, expect, it } from "vitest";
import {
  DEFAULT_MD_NOTE_TEMPLATE,
  normalizeFsPathForCompare,
  parseYamlFrontmatter,
  renderMdTemplate,
  resolveMdTemplatePath,
  sanitizeMdFilename,
  TemplateContext,
} from "../src/core/md-template";

const SAMPLE_CTX: TemplateContext = {
  title: "Monetary Policy: Shocks & Channels?",
  creators: "John Doe, Jane Smith",
  year: "2025",
  citekey: "doe2025",
  doi: "10.1257/aer.20250001",
  abstract: "First paragraph of abstract.\nSecond line of abstract.",
  itemKey: "ABCD1234",
  selectLink: "zotero://select/library/items/ABCD1234",
  date: "2026-11-26",
};

describe("md-template", () => {
  it("interpolates template variables including multi-line {{abstract}} cleanly", () => {
    const rendered = renderMdTemplate(DEFAULT_MD_NOTE_TEMPLATE, SAMPLE_CTX);
    expect(rendered).toContain('title: "Monetary Policy: Shocks & Channels?"');
    expect(rendered).toContain("authors: John Doe, Jane Smith");
    expect(rendered).toContain("year: 2025");
    expect(rendered).toContain("citekey: doe2025");
    expect(rendered).toContain('zotero: "zotero://select/library/items/ABCD1234"');
    expect(rendered).toContain("# Monetary Policy: Shocks & Channels?");
    expect(rendered).toContain("> First paragraph of abstract.\n> Second line of abstract.");

    const plainAbstract = renderMdTemplate("## 摘要\n\n{{abstract}}", SAMPLE_CTX);
    expect(plainAbstract).toBe("## 摘要\n\nFirst paragraph of abstract.\nSecond line of abstract.");
  });

  it("sanitizes filenames removing illegal path characters", () => {
    expect(sanitizeMdFilename("A/B:C*D?E<F>G|H")).toBe("A B C D E F G H");
    expect(sanitizeMdFilename("   \n\r  ", "fallback")).toBe("fallback");
    expect(sanitizeMdFilename("...", "fallback")).toBe("fallback");
  });

  it("resolves subfolder filename templates like {{citekey}}/{{title}}", () => {
    const res = resolveMdTemplatePath("{{citekey}}/{{title}}", SAMPLE_CTX);
    expect(res).toEqual({
      dirSegments: ["doe2025"],
      baseName: "Monetary Policy Shocks & Channels",
      filename: "Monetary Policy Shocks & Channels.md",
      relativePath: "doe2025/Monetary Policy Shocks & Channels.md",
    });

    // Trailing .md is not duplicated
    const withExt = resolveMdTemplatePath("{{citekey}}/{{title}}.md", SAMPLE_CTX);
    expect(withExt).toEqual(res);
  });

  it("keeps slashes inside metadata values from creating unintended subfolders", () => {
    const slashCtx: TemplateContext = {
      ...SAMPLE_CTX,
      title: "US/China Trade & FX",
    };
    const res = resolveMdTemplatePath("{{citekey}}/{{title}}", slashCtx);
    expect(res.dirSegments).toEqual(["doe2025"]);
    expect(res.filename).toBe("US China Trade & FX.md");
    expect(res.relativePath).toBe("doe2025/US China Trade & FX.md");
  });

  it("skips empty or unsafe path segments in multi-level templates", () => {
    const noYearCtx: TemplateContext = { ...SAMPLE_CTX, year: "" };
    const res = resolveMdTemplatePath("/../{{year}}/{{citekey}}/notes/{{title}}.md", noYearCtx);
    expect(res.dirSegments).toEqual(["doe2025", "notes"]);
    expect(res.relativePath).toBe("doe2025/notes/Monetary Policy Shocks & Channels.md");
  });

  it("parses YAML frontmatter into key-value entries, lists, and body", () => {
    const md = [
      "---",
      'title: "Test Paper"',
      "year: 2025",
      "# comment line",
      "tags: [macro, finance]",
      "keywords:",
      "  - capital flows",
      "  - GPR",
      "---",
      "",
      "# Body Heading",
    ].join("\n");
    const parsed = parseYamlFrontmatter(md);
    expect(parsed).not.toBeNull();
    expect(parsed?.entries).toEqual([
      { key: "title", value: "Test Paper" },
      { key: "year", value: "2025" },
      { key: "tags", value: "[macro, finance]", list: ["macro", "finance"] },
      { key: "keywords", value: "capital flows, GPR", list: ["capital flows", "GPR"] },
    ]);
    expect(parsed?.body).toBe("# Body Heading");
  });

  it("normalizes filesystem paths consistently across NFC/NFD Unicode, slashes, and trailing separators", () => {
    const nfc = "/Users/mac/Vault/文献精读/Bénétrix2025/Bénétrix2025.md";
    const nfd = "/Users/mac/Vault/文献精读/B\u0065\u0301n\u0065\u0301trix2025//B\u0065\u0301n\u0065\u0301trix2025.md/";
    expect(normalizeFsPathForCompare(nfd)).toBe(normalizeFsPathForCompare(nfc));
    expect(normalizeFsPathForCompare("C:\\Vault\\Notes\\paper.md")).toBe("C:/Vault/Notes/paper.md");
  });
});
