/**
 * Pure Markdown block splitter & editor utilities for Obsidian-style
 * inline Live Preview editing (lossless round-tripping of untouched blocks).
 */

export type MdBlockKind =
  | "frontmatter"
  | "heading"
  | "code"
  | "math"
  | "table"
  | "callout"
  | "blockquote"
  | "list"
  | "hr"
  | "footnote"
  | "paragraph";

export interface MdBlock {
  index: number;
  kind: MdBlockKind;
  /** 0-based inclusive start line index */
  startLine: number;
  /** 0-based inclusive end line index */
  endLine: number;
  /** Exact raw Markdown slice for this block */
  raw: string;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length >= 1 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*+]|\d+\.)\s+/.test(line);
}

/**
 * Splits a Markdown document into logical editable blocks while preserving
 * exact line boundaries so editing a single block never alters other blocks.
 */
export function splitMarkdownIntoBlocks(source: string): MdBlock[] {
  const normalized = String(source ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  // 1. Leading YAML frontmatter
  if (lines[0] === "---") {
    let end = -1;
    for (let j = 1; j < lines.length; j += 1) {
      if (lines[j] === "---") {
        end = j;
        break;
      }
    }
    if (end > 0) {
      blocks.push({
        index: blocks.length,
        kind: "frontmatter",
        startLine: 0,
        endLine: end,
        raw: lines.slice(0, end + 1).join("\n"),
      });
      i = end + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const startLine = i;
    const trimmed = line.trim();

    // Fenced code / mermaid / math block
    const fenceMatch = line.match(/^(`{3,}|~{3,})\s*([\w-]*)\s*$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        i += 1;
      }
      if (i < lines.length) i += 1;
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "code",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Obsidian multi-line comment block %% ... %%
    if (trimmed === "%%") {
      i += 1;
      while (i < lines.length && lines[i].trim() !== "%%") {
        i += 1;
      }
      if (i < lines.length) i += 1;
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "paragraph",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Display math block: $$ ... $$ or \[ ... \]
    if (trimmed.startsWith("$$")) {
      if (/^\$\$.+\$\$$/.test(trimmed)) {
        i += 1;
      } else {
        i += 1;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) {
          i += 1;
        }
        if (i < lines.length) i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "math",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }
    if (trimmed === "\\[" || /^\\\[.+\\\]$/.test(trimmed)) {
      if (/^\\\[.+\\\]$/.test(trimmed)) {
        i += 1;
      } else {
        i += 1;
        while (i < lines.length && lines[i].trim() !== "\\]") {
          i += 1;
        }
        if (i < lines.length) i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "math",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: "hr",
        startLine,
        endLine: startLine,
        raw: line,
      });
      i += 1;
      continue;
    }

    // Heading
    if (/^(#{1,6})\s+/.test(line)) {
      blocks.push({
        index: blocks.length,
        kind: "heading",
        startLine,
        endLine: startLine,
        raw: line,
      });
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "table",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Blockquote / Callout
    if (/^\s*>\s?/.test(line)) {
      const isCallout = /^\s*>\s?\[![a-zA-Z0-9_-]+\]/.test(line);
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: isCallout ? "callout" : "blockquote",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // List (supports nested indented lists & task lists)
    if (isListLine(line)) {
      while (i < lines.length && (isListLine(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && lines[i].trim()))) {
        i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "list",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Footnote definition(s)
    if (/^\[\^([^\]]+)\]:\s*/.test(line)) {
      while (i < lines.length && (/^\[\^([^\]]+)\]:\s*/.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        i += 1;
      }
      const endLine = i - 1;
      blocks.push({
        index: blocks.length,
        kind: "footnote",
        startLine,
        endLine,
        raw: lines.slice(startLine, endLine + 1).join("\n"),
      });
      continue;
    }

    // Plain paragraph
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(`{3,}|~{3,})/.test(lines[i]) &&
      !lines[i].trim().startsWith("$$") &&
      lines[i].trim() !== "\\[" &&
      lines[i].trim() !== "%%" &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !isListLine(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\[\^([^\]]+)\]:\s*/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
    ) {
      i += 1;
    }
    if (i === startLine) i += 1; // An incomplete fence is still editable text.
    const endLine = i - 1;
    blocks.push({
      index: blocks.length,
      kind: "paragraph",
      startLine,
      endLine,
      raw: lines.slice(startLine, endLine + 1).join("\n"),
    });
  }

  return blocks;
}

/**
 * Replaces the raw Markdown of a specific line range `[startLine, endLine]` inside `source`.
 * If `newRaw` is empty/whitespace, removes the block cleanly without leaving triple blank lines.
 */
export function replaceLineRange(
  source: string,
  startLine: number,
  endLine: number,
  newRaw: string,
): string {
  const normalized = String(source ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const safeStart = Math.max(0, Math.min(startLine, lines.length));
  const safeEnd = Math.max(safeStart, Math.min(endLine, lines.length - 1));
  const replacementLines = newRaw.replace(/\r\n?/g, "\n").split("\n");

  if (!newRaw.trim()) {
    lines.splice(safeStart, safeEnd - safeStart + 1);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
  }

  lines.splice(safeStart, safeEnd - safeStart + 1, ...replacementLines);
  return lines.join("\n");
}

/**
 * Toggles the N-th task checkbox (`- [ ]` <-> `- [x]`) inside a block's raw text.
 */
export function toggleNthTaskCheckbox(raw: string, taskIndex: number): string {
  let seen = 0;
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*[-*+]\s+\[)([^\]]?)(\]\s+.*)$/);
      if (!m) return line;
      if (seen === taskIndex) {
        seen += 1;
        const current = m[2];
        const nextMark = current === "x" || current === "X" ? " " : "x";
        return `${m[1]}${nextMark}${m[3]}`;
      }
      seen += 1;
      return line;
    })
    .join("\n");
}
