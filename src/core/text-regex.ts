/**
 * Text cleanup and regex replacement helpers used by batch edit actions.
 */

export const TRANSLATION_MARKER_PATTERN = "【\\s*译\\s*】";

const TRANSLATION_MARKER_TEST_RE = /【\s*译\s*】/;
const TRANSLATION_MARKER_RE = /【\s*译\s*】/g;

/**
 * Removes translation markers such as "【译】" and "【 译】" from a comment.
 * Returns the input unchanged when no marker is present so unrelated
 * whitespace and formatting are preserved.
 */
export function stripTranslationMarkers(text: string): string {
  if (!text || !TRANSLATION_MARKER_TEST_RE.test(text)) return text;
  return text
    .replace(TRANSLATION_MARKER_RE, "")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

export type RegexReplaceResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; error: string };

/**
 * Applies a JavaScript regular expression globally to a string.
 */
export function applyRegexReplacement(
  text: string,
  pattern: string,
  replacement: string,
): RegexReplaceResult {
  if (!pattern) {
    return { ok: false, error: "请输入查找正则" };
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, "g");
  } catch (error) {
    return {
      ok: false,
      error: String((error as Error)?.message || error),
    };
  }
  const next = text.replace(regex, replacement);
  return { ok: true, text: next, changed: next !== text };
}
