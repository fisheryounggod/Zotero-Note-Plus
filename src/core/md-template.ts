/**
 * Pure template interpolation, relative path resolution (with subfolder support),
 * filename sanitization, and Obsidian-compatible YAML frontmatter parsing.
 */

export interface TemplateContext {
  title: string;
  creators: string;
  year: string;
  citekey: string;
  doi: string;
  abstract: string;
  itemKey: string;
  selectLink: string;
  date: string;
}

export interface ResolvedMdTemplatePath {
  dirSegments: string[];
  baseName: string;
  filename: string;
  relativePath: string;
}

export const DEFAULT_MD_NOTE_TEMPLATE = `---
title: "{{title}}"
authors: {{creators}}
year: {{year}}
citekey: {{citekey}}
doi: "{{doi}}"
zotero: "{{selectLink}}"
created: {{date}}
tags: [文献笔记]
---

# {{title}}

> [!abstract]- 摘要
> {{abstract}}

## 一句话总结


## 核心观点


## 方法


## 结果


## 可借鉴之处


## 疑问与延伸

`;

/**
 * Normalizes a filesystem path for reliable equality checks across macOS (NFD vs NFC Unicode),
 * Windows/POSIX separators, and redundant trailing slashes.
 */
export function normalizeFsPathForCompare(rawPath: string): string {
  return String(rawPath ?? "")
    .trim()
    .normalize("NFC")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
}

export function renderMdTemplate(template: string, ctx: TemplateContext): string {
  const raw = String(template ?? "");
  // If `{{abstract}}` is placed inside a blockquote line (e.g. `> {{abstract}}`),
  // prefix any continuation lines with the same quote prefix so callouts/quotes stay intact.
  return raw.replace(
    /^([ \t]*>[ \t]*)\{\{\s*abstract\s*\}\}[ \t]*$/gm,
    (_m, quotePrefix: string) => {
      const abs = String(ctx.abstract ?? "").trim();
      if (!abs) return quotePrefix.trimEnd();
      return abs
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => (line.trim() ? `${quotePrefix}${line}` : quotePrefix.trimEnd()))
        .join("\n");
    },
  ).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) => {
    const val = (ctx as unknown as Record<string, string | undefined>)[key];
    return val !== undefined ? String(val) : "";
  });
}

export function sanitizeMdFilename(name: string, fallback = "note"): string {
  const cleaned = String(name ?? "")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+$/, "")
    .slice(0, 120);
  return cleaned || fallback;
}

function stripMdExtension(name: string): string {
  return String(name ?? "").replace(/\.(?:md|markdown)$/i, "");
}

/**
 * Resolves a filename template (optionally containing folder separators like
 * `{{citekey}}/{{title}}` or `{{year}}/{{citekey}}/{{title}}.md`) into safe
 * directory segments and a `.md` filename.
 *
 * Splits the template on `/` and `\` BEFORE interpolating variables so slashes
 * inside metadata values (e.g. a paper title like "US/China Trade") are sanitized
 * inside the filename rather than creating unexpected subfolders.
 */
export function resolveMdTemplatePath(
  template: string,
  ctx: TemplateContext,
  fallbackName?: string,
): ResolvedMdTemplatePath {
  const effectiveTemplate = String(template ?? "").trim() || "{{title}}.md";
  const rawSegments = effectiveTemplate
    .split(/[\\/]+/)
    .map((seg) => seg.trim())
    .filter(Boolean);

  const safeFallback = sanitizeMdFilename(
    stripMdExtension(fallbackName ?? ctx.title ?? ""),
    "note",
  );

  if (!rawSegments.length) {
    const filename = `${safeFallback}.md`;
    return {
      dirSegments: [],
      baseName: safeFallback,
      filename,
      relativePath: filename,
    };
  }

  const rawDirSegments = rawSegments.slice(0, -1);
  const rawFileSegment = rawSegments[rawSegments.length - 1];

  const dirSegments: string[] = [];
  for (const seg of rawDirSegments) {
    if (seg === "." || seg === "..") continue;
    const rendered = renderMdTemplate(seg, ctx).trim();
    if (!rendered || rendered === "." || rendered === "..") continue;
    const clean = sanitizeMdFilename(rendered, "");
    if (clean) dirSegments.push(clean);
  }

  const renderedFile = renderMdTemplate(rawFileSegment, ctx);
  const baseName = sanitizeMdFilename(stripMdExtension(renderedFile), safeFallback);
  const filename = `${baseName}.md`;
  const relativePath = dirSegments.length ? [...dirSegments, filename].join("/") : filename;

  return {
    dirSegments,
    baseName,
    filename,
    relativePath,
  };
}

export interface FrontmatterEntry {
  key: string;
  value: string;
  list?: string[];
}

export interface ParsedFrontmatter {
  entries: FrontmatterEntry[];
  body: string;
  rawBlock: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Extracts a leading YAML frontmatter block (`---\n...\n---`) if present,
 * supporting inline arrays (`tags: [a, b]`), multi-line YAML lists (`- item`),
 * and multi-line block scalars (`|` / `>`).
 */
export function parseYamlFrontmatter(source: string): ParsedFrontmatter | null {
  const normalized = String(source ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx < 0) return null;
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith("\n")) return null;

  const rawYaml = normalized.slice(4, endIdx);
  const body = afterClose.replace(/^\n+/, "");
  const entries: FrontmatterEntry[] = [];
  const yamlLines = rawYaml.split("\n");

  let i = 0;
  while (i < yamlLines.length) {
    const rawLine = yamlLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      i += 1;
      continue;
    }

    const kvMatch = rawLine.match(/^([A-Za-z0-9_\u4e00-\u9fff.-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      i += 1;
      continue;
    }

    const key = kvMatch[1].trim();
    const rawVal = kvMatch[2].trim();
    i += 1;

    // Inline flow array: `[a, b, c]`
    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      const inner = rawVal.slice(1, -1).trim();
      const list = inner
        ? inner
            .split(",")
            .map((part) => unquoteYamlScalar(part))
            .filter(Boolean)
        : [];
      entries.push({ key, value: rawVal, list });
      continue;
    }

    // Multi-line block scalar (`|` or `>`)
    if (rawVal === "|" || rawVal === ">" || rawVal === "|-" || rawVal === ">-") {
      const scalarLines: string[] = [];
      while (i < yamlLines.length && (/^\s+/.test(yamlLines[i]) || !yamlLines[i].trim())) {
        scalarLines.push(yamlLines[i].replace(/^\s{2}/, ""));
        i += 1;
      }
      const joined = rawVal.startsWith(">")
        ? scalarLines.map((l) => l.trim()).filter(Boolean).join(" ")
        : scalarLines.join("\n").trim();
      entries.push({ key, value: joined });
      continue;
    }

    // Empty value followed by indented `- item` list lines
    if (!rawVal) {
      const list: string[] = [];
      while (i < yamlLines.length) {
        const listMatch = yamlLines[i].match(/^\s+-\s+(.*)$/);
        if (listMatch) {
          const item = unquoteYamlScalar(listMatch[1]);
          if (item) list.push(item);
          i += 1;
        } else if (!yamlLines[i].trim()) {
          i += 1;
        } else {
          break;
        }
      }
      if (list.length > 0) {
        entries.push({ key, value: list.join(", "), list });
      } else {
        entries.push({ key, value: "" });
      }
      continue;
    }

    entries.push({ key, value: unquoteYamlScalar(rawVal) });
  }

  return {
    entries,
    body,
    rawBlock: normalized.slice(0, endIdx + 4),
  };
}
