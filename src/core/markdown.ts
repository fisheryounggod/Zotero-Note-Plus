/**
 * Rich, XSS-safe, 100% offline Obsidian-compatible Markdown renderer for Notes-Plus.
 *
 * Supports:
 * - YAML frontmatter rendered as Obsidian-style collapsible Properties (tag pills, links, lists)
 * - Headings, paragraphs, bold, italic (* and _), strikethrough, ==highlight==, ^sup^, ~sub~
 * - Obsidian inline tags (#tag, #nested/tag) and hidden comments (%%...%%)
 * - Obsidian [[Wikilinks]], [[Note#Heading|Alias]], ![[image.png|320]], ![alt](url "title")
 * - Code blocks with syntax highlighting + language badge + copy button
 * - Inline & display LaTeX math ($...$, $$...$$, \(...\), \[...\], ```math/latex) via KaTeX -> MathML
 * - Mermaid diagrams (```mermaid) rendered offline to SVG with Source/Diagram toggle
 * - GFM Tables with column alignment
 * - All Obsidian Callout types + foldable `+` / `-` callouts with crisp icons
 * - Nested ordered/unordered lists & interactive task checkboxes (- [ ] / - [x] / - [-] / - [/] / - [?] / - [!])
 * - Footnotes ([^1] and [^1]: definition)
 */

import katex from "katex";
import { highlightCode } from "./code-highlight";
import { parseYamlFrontmatter } from "./md-template";
import { renderMermaidToSvg } from "./mermaid-svg";

export interface MarkdownRenderOptions {
  /** Directory path of the current Markdown file for resolving relative image paths */
  baseDir?: string;
  /** When true, task checkboxes are rendered interactive (enabled) with `data-np-task-index` */
  interactiveTasks?: boolean;
  /** Internal footnote map collected at document level */
  _footnotes?: Map<string, string>;
  /** Internal counter for task checkboxes inside the current render pass */
  _taskCounter?: { count: number };
}

export function escapeHtml(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeImageUrl(rawUrl: string, baseDir?: string): string | null {
  const url = rawUrl.trim().replace(/^<|>$/g, "");
  if (!url) return null;
  if (/^(?:https?:|file:|data:image\/(?:png|jpe?g|gif|webp|svg\+xml|bmp|avif);base64,)/i.test(url)) {
    return url;
  }
  if (url.startsWith("/")) {
    return `file://${encodeURI(url)}`;
  }
  if (baseDir && !url.includes("..")) {
    const cleanBase = baseDir.replace(/\/+$/, "");
    const cleanRel = url.replace(/^\.\//, "");
    return `file://${encodeURI(`${cleanBase}/${cleanRel}`)}`;
  }
  return null;
}

function renderLatex(tex: string, displayMode: boolean): string {
  const clean = tex.trim();
  if (!clean) return "";
  try {
    const mathml = katex.renderToString(clean, {
      displayMode,
      output: "mathml",
      throwOnError: false,
      strict: false,
    });
    return displayMode
      ? `<div class="np-math-block" data-tex="${escapeHtml(clean)}">${mathml}</div>`
      : `<span class="np-math-inline" data-tex="${escapeHtml(clean)}">${mathml}</span>`;
  } catch {
    return displayMode
      ? `<pre class="np-math-fallback"><code>${escapeHtml(clean)}</code></pre>`
      : `<code class="np-math-fallback">${escapeHtml(clean)}</code>`;
  }
}

const CALLOUT_GROUP_MAP: Record<string, string> = {
  note: "note",
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  info: "info",
  todo: "todo",
  tip: "tip",
  hint: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  failure: "danger",
  fail: "danger",
  missing: "danger",
  danger: "danger",
  error: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  cite: "quote",
};

const CALLOUT_ICONS: Record<string, string> = {
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  abstract: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  todo: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  tip: '<path d="M12 2a7 7 0 0 0-4 12.7V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.3A7 7 0 0 0 12 2Z"/><path d="M9 21h6"/>',
  success: '<path d="M20 6 9 17l-5-5"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  warning: '<path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  danger: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  bug: '<path d="M8 2l1.9 1.9M16 2l-1.9 1.9"/><rect x="7" y="7" width="10" height="12" rx="5"/><path d="M4 13h3M17 13h3M5 8l2 1M19 8l-2 1M5 18l2-1M19 18l-2-1"/>',
  example: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  quote: '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.76-2.02-2-2H4c-1.25 0-2 .75-2 1.97V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .01-1 1.03V20c0 1 0 1 1 1Z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.76-2.02-2-2h-4c-1.25 0-2 .75-2 1.97V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1Z"/>',
};

function renderCalloutIcon(rawType: string): string {
  const group = CALLOUT_GROUP_MAP[rawType.toLowerCase()] || "note";
  const paths = CALLOUT_ICONS[group] || CALLOUT_ICONS.note;
  return `<svg class="np-callout-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-z]{3,20}|inherit|transparent|currentcolor)$/i;

function sanitizeSafeInlineStyle(rawStyle: string): string {
  if (!rawStyle) return "";
  const safeDecls: string[] = [];
  for (const part of rawStyle.split(";")) {
    const colonIdx = part.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (!val || /[<>'"\\]/.test(val) || /url\s*\(|expression\s*\(|javascript:/i.test(val)) {
      continue;
    }
    if (
      prop === "background" ||
      prop === "background-color" ||
      prop === "color" ||
      prop === "text-decoration-color" ||
      prop === "border-bottom-color"
    ) {
      if (SAFE_CSS_COLOR_RE.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "text-decoration") {
      if (/^(?:underline|line-through|overline|none|solid|double|dotted|dashed|wavy)(?:\s+(?:underline|line-through|overline|solid|double|dotted|dashed|wavy))*$/i.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "text-decoration-style") {
      if (/^(?:solid|double|dotted|dashed|wavy)$/i.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "text-decoration-thickness" || prop === "text-underline-offset") {
      if (/^\d+(?:\.\d+)?(?:px|em|rem)$/.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "font-weight") {
      if (/^(?:bold|normal|[1-9]00)$/i.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "font-style") {
      if (/^(?:italic|normal)$/i.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "text-align") {
      if (/^(?:left|center|right|justify)$/i.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "font-size") {
      if (
        /^(?:1[0-9]|2[0-9]|3[0-2])px$/.test(val) ||
        /^(?:0\.[6-9]\d?|1(?:\.\d{1,2})?|2(?:\.[0-2])?)(?:em|rem)$/.test(val) ||
        /^(?:[6-9]\d|1\d\d|2[0-2]\d)%$/.test(val)
      ) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "opacity") {
      if (/^(?:0|1|0?\.\d+)$/.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    } else if (prop === "border-radius") {
      if (/^(?:\d|1\d|20)px$/.test(val)) {
        safeDecls.push(`${prop}: ${val}`);
      }
    }
  }
  return safeDecls.join("; ");
}

const SAFE_URL_PROTOCOL_RE = /^(?:https?|zotero|mailto|obsidian|easyread):\/\//i;
const SAFE_A_HREF_RE = /^(?:(?:https?|zotero|obsidian|easyread):\/\/|mailto:)/i;
const SAFE_HTML_ENTITY_RE =
  /&(?:nbsp|rarr|larr|harr|uarr|darr|mdash|ndash|hellip|times|divide|plusmn|le|ge|ne|approx|infin|deg|copy|reg|trade|middot|bull|lsquo|rsquo|ldquo|rdquo|laquo|raquo|#\d{2,6}|#x[0-9a-f]{2,5});/gi;

function replaceInlineDollarMath(
  text: string,
  hold: (html: string) => string,
): string {
  let out = "";
  let i = 0;
  const len = text.length;

  while (i < len) {
    if (text[i] === "$" && (i === 0 || text[i - 1] !== "\\") && text[i + 1] !== "$") {
      // Find matching unescaped closing `$` on the same line (not `$$`)
      let j = i + 1;
      let closeIdx = -1;
      while (j < len && text[j] !== "\n") {
        if (text[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (text[j] === "$") {
          if (text[j + 1] === "$") {
            // Hit display math delimiter; abort this inline match
            break;
          }
          closeIdx = j;
          break;
        }
        j += 1;
      }

      if (closeIdx > i + 1) {
        const rawInner = text.slice(i + 1, closeIdx);
        const trimmed = rawInner.trim();
        const nextChar = text[closeIdx + 1] || "";
        // Reject obvious plain currency ranges like "$5 and $10" or "$100" when inner starts with digits + space + words
        const looksLikeCurrency =
          /^\d+(?:[.,]\d+)?(?:\s|$)/.test(rawInner) &&
          !/[=+\-*/^_\\<>]|\\[a-zA-Z]+/.test(trimmed);
        // Reject if closing `$` is immediately followed by a digit (e.g. "$5 ... $10")
        const followedByDigit = /\d/.test(nextChar);

        if (trimmed && !looksLikeCurrency && !followedByDigit) {
          out += hold(renderLatex(trimmed, false));
          i = closeIdx + 1;
          continue;
        }
      }
    }
    out += text[i];
    i += 1;
  }

  return out;
}

function renderInline(raw: string, opts: MarkdownRenderOptions = {}): string {
  const slots: string[] = [];
  const hold = (html: string): string => {
    const idx = slots.length;
    slots.push(html);
    return `\u0000SLOT${idx}\u0000`;
  };

  let text = String(raw ?? "");

  // 0. Strip Obsidian inline comments %%...%%
  text = text.replace(/%%[^%\n]*%%/g, "");

  // 1. Inline code spans (protect before escaping/math)
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    hold(`<code>${escapeHtml(code)}</code>`),
  );

  // 2. LaTeX math BEFORE backslash-escape stripping so \(...\), \[...\], \{, \}, \_ inside math remain intact!
  // 2a. Inline display math $$...$$ and \[...\]
  text = text.replace(/\$\$([^$\n]+?)\$\$/g, (_m, tex: string) => hold(renderLatex(tex, true)));
  text = text.replace(/\\\[(.+?)\\\]/g, (_m, tex: string) => hold(renderLatex(tex, true)));
  // 2b. Inline \( ... \)
  text = text.replace(/\\\((.+?)\\\)/g, (_m, tex: string) => hold(renderLatex(tex, false)));
  // 2c. Inline $ ... $ (handles single-char, spaced, and consecutive formulas while ignoring plain currency)
  text = replaceInlineDollarMath(text, hold);

  // 2d. Backslash escapes (\*, \#, \$, \[, \], \\) for remaining non-math text
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!~=$])/g, (_m, ch: string) => hold(escapeHtml(ch)));

  // 3. Obsidian-style wiki image embeds: ![[path/image.png]] or ![[image.png|320]] or ![[image.png|320x200]]
  text = text.replace(/!\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
    const [rawTarget, rawSize] = inner.split("|");
    const target = (rawTarget || "").trim();
    const widthMatch = rawSize?.trim().match(/^(\d+)(?:x(\d+))?$/);
    const sizeAttr = widthMatch
      ? widthMatch[2]
        ? ` style="max-width:${widthMatch[1]}px;max-height:${widthMatch[2]}px"`
        : ` style="max-width:${widthMatch[1]}px"`
      : "";
    const resolved = normalizeImageUrl(target, opts.baseDir);
    if (resolved) {
      return hold(
        `<img class="np-md-img" src="${escapeHtml(resolved)}" alt="${escapeHtml(target)}" loading="lazy"${sizeAttr}/>`,
      );
    }
    return hold(
      `<span class="np-md-img-missing" title="${escapeHtml(target)}">[图片: ${escapeHtml(target)}]</span>`,
    );
  });

  // 3b. Obsidian-style [[Wikilink]], [[Note#Heading]], or [[Target|Alias]]
  text = text.replace(/\[\[([^\]\n]+)\]\]/g, (_m, inner: string) => {
    const [rawTarget, rawAlias] = inner.split("|");
    const target = (rawTarget || "").trim();
    const displayDefault = target.replace(/^#/, "");
    const label = (rawAlias || displayDefault).trim();
    if (!target) return "";
    return hold(
      `<a class="np-wikilink" href="#" data-np-wikilink="${escapeHtml(target)}">${escapeHtml(label)}</a>`,
    );
  });

  // 3c. Footnote references [^id]
  text = text.replace(/\[\^([^\s\]\n]+)\]/g, (_m, fnId: string) => {
    const cleanId = escapeHtml(fnId);
    const tip = opts._footnotes?.get(fnId);
    const titleAttr = tip ? ` title="${escapeHtml(tip)}"` : "";
    return hold(`<sup class="np-fn-ref"${titleAttr}>[${cleanId}]</sup>`);
  });

  // 4. Standard Markdown images: ![alt](url "title")
  text = text.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
    (_m, alt: string, rawUrl: string, title?: string) => {
      const resolved = normalizeImageUrl(rawUrl, opts.baseDir);
      if (!resolved) {
        return hold(`<span class="np-md-img-missing">[图片: ${escapeHtml(alt || rawUrl)}]</span>`);
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return hold(
        `<img class="np-md-img" src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" loading="lazy"${titleAttr}/>`,
      );
    },
  );

  // 5. Standard Markdown links: [label](url) (also supports sibling .md relative links)
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_m, label: string, url: string) => {
      if (SAFE_URL_PROTOCOL_RE.test(url)) {
        return hold(
          `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
        );
      }
      if (/\.md(?:#.*)?$/i.test(url) && !url.includes("..")) {
        return hold(
          `<a class="np-wikilink" href="#" data-np-wikilink="${escapeHtml(url)}">${escapeHtml(label)}</a>`,
        );
      }
      return `[${label}](${url})`;
    },
  );

  // 6. Autolinks: <https://...> and bare URLs
  text = text.replace(
    /<((?:https?|zotero|obsidian|easyread):\/\/[^>\s]+)>/g,
    (_m, url: string) =>
      hold(
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`,
      ),
  );
  text = text.replace(
    /(^|[\s(])((?:https?|zotero|obsidian|easyread):\/\/[^\s<>"')\]]+)/g,
    (_m, prefix: string, url: string) =>
      `${prefix}${hold(
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`,
      )}`,
  );

  // 6b. Safe explicit line breaks & horizontal rules (<br>, <hr>)
  text = text.replace(/<br\s*\/?>/gi, () => hold("<br>"));
  text = text.replace(/<hr\s*\/?>/gi, () => hold("<hr>"));

  // 6c. Safe inline HTML images (<img src="..." ...>) with strict attribute allowlist
  text = text.replace(
    /<img\b((?:\s+(?:src|alt|title|width|height)=(?:"[^"<>]*"|'[^'<>]*'))+)\s*\/?>/gi,
    (fullMatch, attrsStr: string) => {
      const attrs: Record<string, string> = {};
      const attrRe = /(src|alt|title|width|height)=(?:"([^"<>]*)"|'([^'<>]*)')/gi;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrsStr))) {
        attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? "";
      }
      const resolved = attrs.src ? normalizeImageUrl(attrs.src, opts.baseDir) : null;
      if (!resolved) return fullMatch;
      const styleParts: string[] = [];
      if (attrs.width && /^\d{1,4}(?:px|%)?$/.test(attrs.width.trim())) {
        const w = attrs.width.trim();
        styleParts.push(`max-width:${/^\d+$/.test(w) ? `${w}px` : w}`);
      }
      if (attrs.height && /^\d{1,4}(?:px|%)?$/.test(attrs.height.trim())) {
        const h = attrs.height.trim();
        styleParts.push(`max-height:${/^\d+$/.test(h) ? `${h}px` : h}`);
      }
      const styleAttr = styleParts.length ? ` style="${escapeHtml(styleParts.join(";"))}"` : "";
      const titleAttr = attrs.title ? ` title="${escapeHtml(attrs.title)}"` : "";
      const altAttr = escapeHtml(attrs.alt || "");
      return hold(
        `<img class="np-md-img" src="${escapeHtml(resolved)}" alt="${altAttr}" loading="lazy"${titleAttr}${styleAttr}/>`,
      );
    },
  );

  // 6d. Safe HTML links (<a href="...">...</a>) with strict URL protocol check
  text = text.replace(
    /<a\b((?:\s+(?:href|title|target|rel)=(?:"[^"<>]*"|'[^'<>]*'))+)\s*>([\s\S]*?)<\/a>/gi,
    (fullMatch, attrsStr: string, inner: string) => {
      let href = "";
      let title = "";
      const attrRe = /(href|title|target|rel)=(?:"([^"<>]*)"|'([^'<>]*)')/gi;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrsStr))) {
        const k = am[1].toLowerCase();
        const v = (am[2] ?? am[3] ?? "").trim();
        if (k === "href") href = v;
        else if (k === "title") title = v;
      }
      if (!href || !SAFE_A_HREF_RE.test(href)) return fullMatch;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `${hold(
        `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>`,
      )}${inner}${hold("</a>")}`;
    },
  );

  // 6e. Safe <font color="...">...</font> (commonly used in Obsidian/Zotero notes)
  text = text.replace(
    /<font\s+color=(?:"([^"<>]*)"|'([^'<>]*)')\s*>([\s\S]*?)<\/font>/gi,
    (fullMatch, dqColor?: string, sqColor?: string, inner?: string) => {
      const color = (dqColor ?? sqColor ?? "").trim();
      if (!SAFE_CSS_COLOR_RE.test(color)) return fullMatch;
      return `${hold(`<span style="color: ${escapeHtml(color)}">`)}${inner ?? ""}${hold("</span>")}`;
    },
  );

  // 6f. Safe Obsidian/HTML inline formatting & styling tags with strict attribute & CSS sanitization.
  // Runs before Obsidian #tag parsing so hex colors inside `style="..."` (e.g. `#5fb236`) are never treated as #tags.
  // Only opening/closing tags are protected in slots so inner text is still HTML-escaped and Markdown-parsed.
  const safeInlineTagRe =
    /<(b|strong|i|em|u|s|del|ins|mark|sub|sup|small|kbd|abbr|span|center|code)((?:\s+(?:style|title)=(?:"[^"<>]*"|'[^'<>]*'))*)\s*>([\s\S]*?)<\/\1>/gi;
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false;
    text = text.replace(
      safeInlineTagRe,
      (_m, rawTag: string, attrsStr: string, inner?: string) => {
        changed = true;
        const tag = rawTag.toLowerCase();
        let rawStyle = "";
        let rawTitle = "";
        if (attrsStr) {
          const attrRe = /(style|title)=(?:"([^"<>]*)"|'([^'<>]*)')/gi;
          let am: RegExpExecArray | null;
          while ((am = attrRe.exec(attrsStr))) {
            if (am[1].toLowerCase() === "style") rawStyle = am[2] ?? am[3] ?? "";
            else if (am[1].toLowerCase() === "title") rawTitle = am[2] ?? am[3] ?? "";
          }
        }
        const safeStyle = sanitizeSafeInlineStyle(rawStyle);
        const attrOut: string[] = [];
        if (safeStyle) attrOut.push(`style="${escapeHtml(safeStyle)}"`);
        if (rawTitle && (tag === "abbr" || tag === "span")) {
          attrOut.push(`title="${escapeHtml(rawTitle)}"`);
        }
        const openTag = attrOut.length ? `<${tag} ${attrOut.join(" ")}>` : `<${tag}>`;
        return `${hold(openTag)}${inner ?? ""}${hold(`</${tag}>`)}`;
      },
    );
    if (!changed) break;
  }

  // 6g. Preserve common safe HTML entities (e.g. &rarr;, &nbsp;, &mdash;) before escaping
  text = text.replace(SAFE_HTML_ENTITY_RE, (entity) => hold(entity));

  // 6h. Obsidian inline tags: #tag or #nested/tag (not pure numbers like #123 and not hex colors)
  text = text.replace(
    /(^|[\s(（【])#((?![0-9]+(?:$|[\s,.!?;:)）】]))[\p{L}\p{N}_/-]+)/gu,
    (_m, prefix: string, tag: string) =>
      `${prefix}${hold(`<span class="np-md-tag">#${escapeHtml(tag)}</span>`)}`,
  );

  // Escape remaining text before inline styling
  text = escapeHtml(text);

  // 7. Inline formatting
  text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  text = text.replace(/\*\*([^*\n]+(?:\*[^*\n]+\*[^*\n]*)*)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*(?!\*)/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^\w])_([^\s_\n](?:[^_\n]*[^\s_\n])?)_(?!\w)/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/==([^=\n]+)==/g, '<mark class="np-hl">$1</mark>');
  text = text.replace(/\^([^\s^\n]+)\^/g, "<sup>$1</sup>");
  text = text.replace(/(^|[^~])~([^\s~\n]+)~(?!~)/g, "$1<sub>$2</sub>");

  // Restore protected slots
  text = text.replace(/\u0000SLOT(\d+)\u0000/g, (_m, idx: string) => slots[Number(idx)] ?? "");

  return text;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length >= 1 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function parseTableAlignments(sepLine: string): Array<"left" | "center" | "right" | ""> {
  return parseTableCells(sepLine).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
}

function renderCodeOrSpecialBlock(lang: string, code: string): string {
  const normLang = lang.trim().toLowerCase();

  if (normLang === "mermaid") {
    const svg = renderMermaidToSvg(code);
    if (svg) {
      return (
        `<div class="np-mermaid-wrap">` +
        `<div class="np-mermaid-toolbar">` +
        `<span class="np-mermaid-badge">Mermaid</span>` +
        `<button type="button" class="np-mermaid-toggle" data-np-mermaid-toggle="1">源码</button>` +
        `</div>` +
        `<div class="np-mermaid-diagram">${svg}</div>` +
        `<pre class="np-mermaid-source" hidden><code>${escapeHtml(code)}</code></pre>` +
        `</div>`
      );
    }
  }

  if (normLang === "math" || normLang === "latex" || normLang === "tex") {
    return renderLatex(code, true);
  }

  const label = lang.trim() || "code";
  const highlighted = highlightCode(code, normLang);
  return (
    `<div class="np-code-wrap">` +
    `<div class="np-code-header">` +
    `<span class="np-code-lang">${escapeHtml(label)}</span>` +
    `<button type="button" class="np-code-copy" data-np-code-copy="1">复制</button>` +
    `</div>` +
    `<pre class="np-code-pre"><code class="language-${escapeHtml(normLang || "plain")}">${highlighted}</code></pre>` +
    `</div>`
  );
}

interface ParsedListItem {
  indent: number;
  ordered: boolean;
  html: string;
  liClass: string;
}

function getIndentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 2;
    else break;
  }
  return width;
}

function renderNestedList(items: ParsedListItem[], loose = false): string {
  if (!items.length) return "";
  let html = "";
  const stack: Array<{ indent: number; tag: "ul" | "ol" }> = [];
  const rootClass = loose ? ' class="np-list-loose"' : "";

  for (const item of items) {
    const tag: "ul" | "ol" = item.ordered ? "ol" : "ul";
    if (!stack.length) {
      html += `<${tag}${rootClass}>`;
      stack.push({ indent: item.indent, tag });
    } else if (item.indent > stack[stack.length - 1].indent) {
      html += `<${tag}${rootClass}>`;
      stack.push({ indent: item.indent, tag });
    } else {
      while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) {
        const closed = stack.pop()!;
        html += `</li></${closed.tag}>`;
      }
      if (stack[stack.length - 1].tag !== tag && item.indent === stack[stack.length - 1].indent) {
        const closed = stack.pop()!;
        html += `</li></${closed.tag}><${tag}${rootClass}>`;
        stack.push({ indent: item.indent, tag });
      } else {
        html += "</li>";
      }
    }
    const clsAttr = item.liClass ? ` class="${item.liClass}"` : "";
    html += `<li${clsAttr}>${item.html}`;
  }

  while (stack.length) {
    const closed = stack.pop()!;
    html += `</li></${closed.tag}>`;
  }
  return html;
}

function renderFrontmatterHtml(
  entries: Array<{ key: string; value: string; list?: string[] }>,
  opts: MarkdownRenderOptions,
): string {
  const rowsHtml = entries
    .map(({ key, value, list }) => {
      let cellHtml = "";
      if (list && list.length > 0) {
        const isTagKey = /^tags?$/i.test(key);
        cellHtml = `<span class="np-fm-chips">${list
          .map(
            (item) =>
              `<span class="${isTagKey ? "np-md-tag" : "np-fm-chip"}">${isTagKey ? "#" : ""}${escapeHtml(item.replace(/^#/, ""))}</span>`,
          )
          .join("")}</span>`;
      } else if (SAFE_URL_PROTOCOL_RE.test(value.trim())) {
        const url = value.trim();
        cellHtml = `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
      } else {
        cellHtml = renderInline(value, opts);
      }
      return `<tr><th>${escapeHtml(key)}</th><td>${cellHtml}</td></tr>`;
    })
    .join("");
  return `<details class="np-frontmatter"><summary>属性 (${entries.length})</summary><table class="np-fm-table"><tbody>${rowsHtml}</tbody></table></details>`;
}

export function renderMarkdownToHtml(
  source: string,
  opts: MarkdownRenderOptions = {},
): string {
  const input = String(source ?? "").replace(/\r\n?/g, "\n");
  if (!input.trim()) return "";

  const blocks: string[] = [];
  let bodyInput = input;

  // Render YAML Frontmatter as collapsible Obsidian-style Properties card
  const fm = parseYamlFrontmatter(input);
  if (fm && fm.entries.length > 0) {
    blocks.push(renderFrontmatterHtml(fm.entries, opts));
    bodyInput = fm.body;
  }

  // First pass: collect footnote definitions ([^id]: text) outside fenced code blocks
  const footnotes = opts._footnotes ?? new Map<string, string>();
  const taskCounter = opts._taskCounter ?? { count: 0 };
  const innerOpts: MarkdownRenderOptions = {
    ...opts,
    _footnotes: footnotes,
    _taskCounter: taskCounter,
  };

  const rawLines = bodyInput.split("\n");
  const lines: string[] = [];
  let inFence = false;
  let fenceCloseRe: RegExp | null = null;
  let inCommentBlock = false;
  const footnoteOrder: string[] = [];

  for (let k = 0; k < rawLines.length; k += 1) {
    const ln = rawLines[k];
    if (!inFence) {
      const fmFence = ln.match(/^(`{3,}|~{3,})\s*([\w-]*)\s*$/);
      if (fmFence) {
        inFence = true;
        fenceCloseRe = new RegExp(`^${fmFence[1][0]}{${fmFence[1].length},}\\s*$`);
        lines.push(ln);
        continue;
      }
      if (ln.trim() === "%%") {
        inCommentBlock = !inCommentBlock;
        continue;
      }
      if (inCommentBlock) continue;

      const fnDef = ln.match(/^\[\^([^\s\]]+)\]:\s*(.*)$/);
      if (fnDef) {
        const fnId = fnDef[1];
        const parts = [fnDef[2]];
        while (k + 1 < rawLines.length && /^\s{2,}\S/.test(rawLines[k + 1])) {
          k += 1;
          parts.push(rawLines[k].trim());
        }
        if (!footnotes.has(fnId)) footnoteOrder.push(fnId);
        footnotes.set(fnId, parts.join(" ").trim());
        continue;
      }
    } else if (fenceCloseRe && fenceCloseRe.test(ln)) {
      inFence = false;
      fenceCloseRe = null;
    }
    lines.push(ln);
  }

  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      let blankCount = 0;
      while (i < lines.length && !lines[i].trim()) {
        blankCount += 1;
        i += 1;
      }
      if (blankCount >= 2 && blocks.length > 0 && i < lines.length) {
        blocks.push('<div class="np-md-blank-gap" aria-hidden="true"></div>');
      }
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^(`{3,}|~{3,})\s*([\w-]*)\s*$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || "";
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(renderCodeOrSpecialBlock(lang, codeLines.join("\n")));
      continue;
    }

    // Display math block: $$ ... $$ (single-line or multi-line)
    const trimmed = line.trim();
    const singleMath = trimmed.match(/^\$\$(.+)\$\$$/);
    if (singleMath) {
      blocks.push(renderLatex(singleMath[1], true));
      i += 1;
      continue;
    }
    if (trimmed === "$$" || trimmed.startsWith("$$")) {
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2);
      if (firstRest.trim()) mathLines.push(firstRest);
      i += 1;
      while (i < lines.length && !lines[i].trim().endsWith("$$")) {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        const lastRest = lines[i].trim().slice(0, -2);
        if (lastRest.trim()) mathLines.push(lastRest);
        i += 1;
      }
      blocks.push(renderLatex(mathLines.join("\n"), true));
      continue;
    }

    // Display math block: \[ ... \]
    const singleBracketMath = trimmed.match(/^\\\[(.+)\\\]$/);
    if (singleBracketMath) {
      blocks.push(renderLatex(singleBracketMath[1], true));
      i += 1;
      continue;
    }
    if (trimmed === "\\[") {
      const mathLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== "\\]") {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(renderLatex(mathLines.join("\n"), true));
      continue;
    }

    // Horizontal rule (Markdown or <hr>)
    if (/^\s*(?:---+|\*\*\*+|___+|<hr\s*\/?>)\s*$/i.test(line)) {
      blocks.push("<hr>");
      i += 1;
      continue;
    }

    // Safe HTML <details> block (single-line or multi-line, recursively parsing inner Markdown)
    const detailsOpenMatch = trimmed.match(/^<details(\s+open(?:=(?:"open"|'open'|""))?)?\s*>(.*)$/i);
    if (detailsOpenMatch) {
      const isOpen = Boolean(detailsOpenMatch[1]);
      const collected: string[] = [];
      let rest = detailsOpenMatch[2] || "";
      let closed = false;
      const inlineCloseIdx = rest.toLowerCase().indexOf("</details>");
      if (inlineCloseIdx >= 0) {
        collected.push(rest.slice(0, inlineCloseIdx));
        closed = true;
        i += 1;
      } else {
        if (rest.trim()) collected.push(rest);
        i += 1;
        while (i < lines.length) {
          const cur = lines[i];
          const closeIdx = cur.toLowerCase().indexOf("</details>");
          if (closeIdx >= 0) {
            const before = cur.slice(0, closeIdx);
            if (before.trim()) collected.push(before);
            closed = true;
            i += 1;
            break;
          }
          collected.push(cur);
          i += 1;
        }
      }
      if (closed || collected.length) {
        const innerRaw = collected.join("\n").trim();
        let summaryHtml = "详情";
        let bodyRaw = innerRaw;
        const summaryMatch = innerRaw.match(/<summary\s*>([\s\S]*?)<\/summary>/i);
        if (summaryMatch) {
          summaryHtml = renderInline(summaryMatch[1].trim(), innerOpts) || "详情";
          bodyRaw = innerRaw.slice(0, summaryMatch.index) + innerRaw.slice((summaryMatch.index ?? 0) + summaryMatch[0].length);
        }
        const bodyHtml = renderMarkdownToHtml(bodyRaw.trim(), innerOpts);
        blocks.push(
          `<details class="np-html-details"${isOpen ? " open" : ""}><summary>${summaryHtml}</summary><div class="np-html-details-body">${bodyHtml}</div></details>`,
        );
        continue;
      }
    }

    // Safe HTML single-line or multi-line block containers: <p>, <div>, <center>, <blockquote>, <h1>-<h6>
    const htmlBlockOpen = trimmed.match(
      /^<(p|div|center|blockquote|h[1-6])((?:\s+(?:style|align)=(?:"[^"<>]*"|'[^'<>]*'))*)\s*>([\s\S]*)$/i,
    );
    if (htmlBlockOpen) {
      const tag = htmlBlockOpen[1].toLowerCase();
      const attrsStr = htmlBlockOpen[2] || "";
      const closeTag = `</${tag}>`;
      const rest = htmlBlockOpen[3] || "";
      const closeIdx = rest.toLowerCase().lastIndexOf(closeTag);
      if (closeIdx >= 0 && rest.slice(closeIdx + closeTag.length).trim() === "") {
        let styleStr = "";
        let alignStr = "";
        const attrRe = /(style|align)=(?:"([^"<>]*)"|'([^'<>]*)')/gi;
        let am: RegExpExecArray | null;
        while ((am = attrRe.exec(attrsStr))) {
          if (am[1].toLowerCase() === "style") styleStr = am[2] ?? am[3] ?? "";
          else if (am[1].toLowerCase() === "align") alignStr = (am[2] ?? am[3] ?? "").trim().toLowerCase();
        }
        const safeDecls: string[] = [];
        const sanitized = sanitizeSafeInlineStyle(styleStr);
        if (sanitized) safeDecls.push(sanitized);
        if (alignStr && /^(?:left|center|right|justify)$/.test(alignStr)) {
          safeDecls.push(`text-align: ${alignStr}`);
        } else if (tag === "center") {
          safeDecls.push("text-align: center");
        }
        const outTag = tag === "center" ? "div" : tag;
        const styleAttr = safeDecls.length ? ` style="${escapeHtml(safeDecls.join("; "))}"` : "";
        const innerContent = rest.slice(0, closeIdx);
        const renderedInner =
          outTag === "div" || outTag === "blockquote"
            ? renderMarkdownToHtml(innerContent, innerOpts)
            : renderInline(innerContent, innerOpts);
        blocks.push(`<${outTag}${styleAttr}>${renderedInner}</${outTag}>`);
        i += 1;
        continue;
      }
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level}>${renderInline(headingMatch[2].trim(), innerOpts)}</h${level}>`);
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = parseTableCells(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(parseTableCells(lines[i]));
        i += 1;
      }
      const ths = headers
        .map((h, idx) => {
          const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
          return `<th${align}>${renderInline(h, innerOpts)}</th>`;
        })
        .join("");
      const trs = bodyRows
        .map((row) => {
          const tds = headers
            .map((_, idx) => {
              const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
              return `<td${align}>${renderInline(row[idx] ?? "", innerOpts)}</td>`;
            })
            .join("");
          return `<tr>${tds}</tr>`;
        })
        .join("");
      blocks.push(
        `<div class="np-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
      );
      continue;
    }

    // Blockquote / Obsidian Callout (supports foldable > [!type]+ and > [!type]-)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const calloutMatch = quoteLines[0]?.match(/^\[!([a-zA-Z0-9_-]+)\]([+-])?\s*(.*)$/);
      if (calloutMatch) {
        const rawType = calloutMatch[1].toLowerCase();
        const group = CALLOUT_GROUP_MAP[rawType] || rawType;
        const fold = calloutMatch[2] || "";
        const titleText = calloutMatch[3]
          ? renderInline(calloutMatch[3], innerOpts)
          : escapeHtml(calloutMatch[1].charAt(0).toUpperCase() + calloutMatch[1].slice(1));
        const bodyHtml = renderMarkdownToHtml(quoteLines.slice(1).join("\n"), innerOpts);
        const iconHtml = renderCalloutIcon(rawType);

        if (fold === "+" || fold === "-") {
          const openAttr = fold === "+" ? " open" : "";
          blocks.push(
            `<details class="np-callout np-callout-foldable" data-callout="${escapeHtml(rawType)}" data-callout-group="${escapeHtml(group)}"${openAttr}>` +
              `<summary class="np-callout-title">${iconHtml}<span>${titleText}</span></summary>` +
              `<div class="np-callout-body">${bodyHtml}</div>` +
              `</details>`,
          );
        } else {
          blocks.push(
            `<div class="np-callout" data-callout="${escapeHtml(rawType)}" data-callout-group="${escapeHtml(group)}">` +
              `<div class="np-callout-title">${iconHtml}<span>${titleText}</span></div>` +
              `<div class="np-callout-body">${bodyHtml}</div>` +
              `</div>`,
          );
        }
      } else {
        blocks.push(`<blockquote>${renderMarkdownToHtml(quoteLines.join("\n"), innerOpts)}</blockquote>`);
      }
      continue;
    }

    // Nested unordered / ordered lists & Obsidian task checkboxes (supports loose lists with blank lines & wrapped continuations)
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const listItems: ParsedListItem[] = [];
      let isLooseList = false;
      while (i < lines.length) {
        const ln = lines[i];
        if (!ln.trim()) {
          // Peek past a single blank line to see if the list continues (loose nested list)
          if (i + 1 < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i + 1])) {
            isLooseList = true;
            i += 1;
            continue;
          }
          break;
        }
        if (/^\s*(?:[-*+]|\d+\.)\s+/.test(ln)) {
          const indent = getIndentWidth(ln);
          const orderedMatch = ln.match(/^\s*\d+\.\s+(.*)$/);
          if (orderedMatch) {
            listItems.push({
              indent,
              ordered: true,
              html: renderInline(orderedMatch[1], innerOpts),
              liClass: "",
            });
          } else {
            const rawItem = ln.replace(/^\s*[-*+]\s+/, "");
            const taskMatch = rawItem.match(/^\[( |x|X|-|\/|\?|!)\]\s+(.*)$/);
            if (taskMatch) {
              const mark = taskMatch[1];
              const isChecked = mark === "x" || mark === "X";
              const taskIdx = taskCounter.count++;
              const disabledAttr = opts.interactiveTasks ? "" : " disabled";
              const checkedAttr = isChecked ? " checked" : "";
              const stateClass =
                mark === "-"
                  ? " is-cancelled"
                  : mark === "/"
                    ? " is-in-progress"
                    : isChecked
                      ? " is-done"
                      : "";
              listItems.push({
                indent,
                ordered: false,
                liClass: `np-task-item${stateClass}`,
                html: `<input type="checkbox" data-np-task-index="${taskIdx}" data-task-mark="${escapeHtml(mark)}"${disabledAttr}${checkedAttr}><span>${renderInline(taskMatch[2], innerOpts)}</span>`,
              });
            } else {
              listItems.push({
                indent,
                ordered: false,
                html: renderInline(rawItem, innerOpts),
                liClass: "",
              });
            }
          }
          i += 1;
          continue;
        }
        // Indented continuation line inside the current list item
        if (
          listItems.length > 0 &&
          getIndentWidth(ln) > listItems[listItems.length - 1].indent &&
          !/^\s*(`{3,}|~{3,})/.test(ln)
        ) {
          listItems[listItems.length - 1].html += `<br>${renderInline(ln.trim(), innerOpts)}`;
          i += 1;
          continue;
        }
        break;
      }
      blocks.push(renderNestedList(listItems, isLooseList));
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(`{3,}|~{3,})/.test(lines[i]) &&
      !lines[i].trim().startsWith("$$") &&
      lines[i].trim() !== "\\[" &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+|<hr\s*\/?>)\s*$/i.test(lines[i]) &&
      !/^\s*<details(?:\s+open(?:=(?:"open"|'open'|""))?)?\s*>/i.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(`<p>${paraLines.map((l) => renderInline(l, innerOpts)).join("<br>")}</p>`);
  }

  // Render footnote section if this document defined footnotes (top-level only)
  if (!opts._footnotes && footnoteOrder.length > 0) {
    const fnItems = footnoteOrder
      .map(
        (id) =>
          `<li data-fn-id="${escapeHtml(id)}"><span class="np-fn-label">[${escapeHtml(id)}]</span> ${renderInline(footnotes.get(id) || "", innerOpts)}</li>`,
      )
      .join("");
    blocks.push(`<section class="np-footnotes"><ol>${fnItems}</ol></section>`);
  }

  return blocks.join("");
}

/**
 * Returns true if the text contains Markdown syntax worth rich rendering
 * (images, code, math, mermaid, highlights, tables, headings, links, formatting).
 */
export function hasMarkdownSyntax(text: string): boolean {
  const s = String(text ?? "");
  return /(?:```|~~~|\$\$|\$[^$\n]+\$|\\\[|\\\(|!\[|==[^=\n]+==|\*\*[^*\n]+\*\*|(^|[^*])\*[^\s*\n][^*\n]*\*(?!\*)|~~[^~\n]+~~|`[^`\n]+`|^#{1,6}\s|^\s*>\s|^\s*(?:[-*+]|\d+\.)\s+|\[[^\]]+\]\((?:https?|zotero|obsidian|easyread):\/\/|\[\[[^\]\n]+\]\]|<(?:b|strong|i|em|u|s|del|ins|mark|sub|sup|small|kbd|abbr|span|font|center|code|br|hr|details|summary|p|div|blockquote|h[1-6]|a|img)(?:\s|\/?>)|&(?:nbsp|rarr|larr|harr|mdash|ndash|times|plusmn);)/im.test(
    s,
  );
}

/**
 * Safely populates an HTMLElement with rendered Markdown using DOMParser
 * and binds interactive widgets (code copy button, Mermaid source/diagram toggle,
 * clickable wikilinks, images, and optional interactive task checkboxes).
 */
export function renderMarkdownInto(
  container: HTMLElement,
  source: string,
  enableMarkdown = true,
  options: {
    baseDir?: string;
    interactiveTasks?: boolean;
    onCopyCode?: (code: string) => boolean | void;
    onImageClick?: (src: string, alt: string) => void;
    onWikilinkClick?: (target: string) => void;
    onTaskToggle?: (taskIndex: number) => void;
  } = {},
): void {
  container.replaceChildren();
  const text = String(source ?? "");
  if (!text.trim()) return;

  if (!enableMarkdown) {
    container.textContent = text;
    return;
  }

  const html = renderMarkdownToHtml(text, {
    baseDir: options.baseDir,
    interactiveTasks: options.interactiveTasks,
  });
  const doc = container.ownerDocument;
  const win = doc?.defaultView as unknown as { DOMParser?: typeof DOMParser } | null;
  if (win?.DOMParser) {
    const parsed = new win.DOMParser().parseFromString(
      `<!doctype html><html><body>${html}</body></html>`,
      "text/html",
    );
    const fragment = doc.createDocumentFragment();
    for (const child of Array.from(parsed.body.childNodes)) {
      fragment.appendChild(doc.importNode(child, true));
    }
    container.appendChild(fragment);

    // Wire interactive task checkboxes
    if (options.interactiveTasks && options.onTaskToggle) {
      container.querySelectorAll<HTMLInputElement>("input[data-np-task-index]").forEach((cb) => {
        cb.addEventListener("click", (ev) => {
          ev.stopPropagation();
        });
        cb.addEventListener("change", (ev) => {
          ev.stopPropagation();
          const idx = Number(cb.getAttribute("data-np-task-index"));
          if (Number.isFinite(idx)) {
            options.onTaskToggle?.(idx);
          }
        });
      });
    }

    // Wire clickable [[wikilinks]] and sibling .md links
    if (options.onWikilinkClick) {
      container.querySelectorAll<HTMLAnchorElement>("[data-np-wikilink]").forEach((a) => {
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const target = a.getAttribute("data-np-wikilink") || "";
          if (target) options.onWikilinkClick?.(target);
        });
      });
    }

    // Wire Mermaid diagram <-> source toggle buttons
    container
      .querySelectorAll<HTMLButtonElement>("[data-np-mermaid-toggle]")
      .forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const wrap = btn.closest(".np-mermaid-wrap");
          const diagram = wrap?.querySelector<HTMLElement>(".np-mermaid-diagram");
          const srcPre = wrap?.querySelector<HTMLElement>(".np-mermaid-source");
          if (!diagram || !srcPre) return;
          const showingSource = !srcPre.hidden;
          srcPre.hidden = showingSource;
          diagram.hidden = !showingSource;
          btn.textContent = showingSource ? "源码" : "图表";
        });
      });

    // Wire Code block copy buttons
    container
      .querySelectorAll<HTMLButtonElement>("[data-np-code-copy]")
      .forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const codeEl = btn.closest(".np-code-wrap")?.querySelector("code");
          const codeText = codeEl?.textContent || "";
          if (!codeText) return;
          if (options.onCopyCode) {
            options.onCopyCode(codeText);
          } else {
            try {
              void navigator.clipboard?.writeText(codeText);
            } catch {
              // ignore
            }
          }
          const orig = btn.textContent;
          btn.textContent = "已复制";
          setTimeout(() => {
            if (btn.isConnected) btn.textContent = orig || "复制";
          }, 1400);
        });
      });

    // Wire clickable images
    if (options.onImageClick) {
      container.querySelectorAll<HTMLImageElement>("img.np-md-img").forEach((img) => {
        img.style.cursor = "zoom-in";
        img.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          options.onImageClick?.(img.src, img.alt || "");
        });
      });
    }
  } else {
    container.textContent = text;
  }
}

export function stripHtmlToPlainText(html: string): string {
  return String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
