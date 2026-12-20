/**
 * Cleans unwanted spaces and soft line breaks commonly produced by PDF text
 * extraction (especially in Chinese/CJK academic PDFs) while preserving normal
 * English word spacing and intentional blank-line paragraph breaks.
 */

const CJK_CHAR = "[\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\u3040-\\u30FF\\uAC00-\\uD7AF]";
const CJK_PUNCT = "[，。、；：！？（）【】《》〈〉「」『』“”‘’—…·～￥]";
const CJK_ANY = `(?:${CJK_CHAR}|${CJK_PUNCT})`;

const RE_CJK_SPACE_CJK = new RegExp(`(${CJK_CHAR})[ \\t]+(?=${CJK_CHAR})`, "g");
const RE_CJK_SPACE_ASCII = new RegExp(`(${CJK_CHAR})[ \\t]+(?=[A-Za-z0-9%‰℃])`, "g");
const RE_ASCII_SPACE_CJK = new RegExp(`([A-Za-z0-9%‰℃])[ \\t]+(?=${CJK_CHAR})`, "g");
const RE_ANY_SPACE_CJK_PUNCT = new RegExp(`[ \\t]+(?=${CJK_PUNCT})`, "g");
const RE_CJK_PUNCT_SPACE_ANY = new RegExp(`(${CJK_PUNCT})[ \\t]+`, "g");
const RE_CJK_NEWLINE_CJK = new RegExp(`(${CJK_ANY})\\n+(?=${CJK_ANY})`, "g");
const RE_CJK_NEWLINE_ASCII = new RegExp(`(${CJK_ANY})\\n+(?=[A-Za-z0-9])`, "g");
const RE_ASCII_NEWLINE_CJK = new RegExp(`([A-Za-z0-9])\\n+(?=${CJK_ANY})`, "g");

export function removeExtraSpaces(input: string): string {
  if (!input) return "";

  // Normalize line endings and strip zero-width artifacts
  const normalized = input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
    .replace(/[\u00A0\u3000\t]+/g, " ");

  // Preserve intentional paragraph breaks (2+ newlines)
  const paragraphs = normalized.split(/\n{2,}/);
  const cleanedParagraphs = paragraphs
    .map((para) => {
      let s = para
        // Trim each line
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join("\n");

      // Rejoin English hyphenated line breaks (e.g. "inter-\nnational" -> "international")
      s = s.replace(/([A-Za-z])-\n([a-z])/g, "$1$2");

      // Join single line breaks inside paragraphs: no space for CJK, single space for Latin
      s = s.replace(RE_CJK_NEWLINE_CJK, "$1");
      s = s.replace(RE_CJK_NEWLINE_ASCII, "$1");
      s = s.replace(RE_ASCII_NEWLINE_CJK, "$1");
      s = s.replace(/\n+/g, " ");

      // Collapse runs of spaces
      s = s.replace(/ {2,}/g, " ");

      // Remove unwanted spaces inside/around CJK text & punctuation
      s = s.replace(RE_CJK_SPACE_CJK, "$1");
      s = s.replace(RE_CJK_SPACE_ASCII, "$1");
      s = s.replace(RE_ASCII_SPACE_CJK, "$1");
      s = s.replace(RE_ANY_SPACE_CJK_PUNCT, "");
      s = s.replace(RE_CJK_PUNCT_SPACE_ANY, "$1");

      // Clean stray spaces around ASCII punctuation
      s = s.replace(/ ([.,;:!?%\)\]\}])/g, "$1");
      s = s.replace(/([\(\[\{]) /g, "$1");

      return s.trim();
    })
    .filter((p) => p.length > 0);

  return cleanedParagraphs.join("\n\n");
}
