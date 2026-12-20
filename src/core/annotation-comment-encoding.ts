/**
 * Recover annotation comments that Zotero stored as PDFDocEncoding mojibake.
 *
 * When Zotero imports a PDF annotation whose `/Contents` is UTF-16BE with a
 * BOM (`FE FF`) but contains an unpaired surrogate, pdf.js's strict
 * `TextDecoder(..., { fatal: true })` fails and `stringToPDFString` falls back
 * to mapping every byte through the PDFDocEncoding / ISO Latin 1 table. The
 * resulting comment starts with `þÿ` and every UTF-16 byte becomes one char.
 *
 * This module reverses that table and decodes the original UTF-16 bytes
 * leniently, dropping replacement characters caused by lone surrogates.
 */

const UTF16_BE_BOM_MOJIBAKE = "\u00fe\u00ff"; // "þÿ"
const UTF16_LE_BOM_MOJIBAKE = "\u00ff\u00fe"; // "ÿþ"

// Unicode code point -> original byte for the non-identity entries of pdf.js
// PDFStringTranslateTable (bytes 0x18-0x1F, 0x80-0x9E, 0xA0).
const PDF_DOC_ENCODING_SPECIAL_CHARS: Record<number, number> = {
  0x02d8: 0x18,
  0x02c7: 0x19,
  0x02c6: 0x1a,
  0x02d9: 0x1b,
  0x02dd: 0x1c,
  0x02db: 0x1d,
  0x02da: 0x1e,
  0x02dc: 0x1f,
  0x2022: 0x80,
  0x2020: 0x81,
  0x2021: 0x82,
  0x2026: 0x83,
  0x2014: 0x84,
  0x2013: 0x85,
  0x0192: 0x86,
  0x2044: 0x87,
  0x2039: 0x88,
  0x203a: 0x89,
  0x2212: 0x8a,
  0x2030: 0x8b,
  0x201e: 0x8c,
  0x201c: 0x8d,
  0x201d: 0x8e,
  0x2018: 0x8f,
  0x2019: 0x90,
  0x201a: 0x91,
  0x2122: 0x92,
  0xfb01: 0x93,
  0xfb02: 0x94,
  0x0141: 0x95,
  0x0152: 0x96,
  0x0160: 0x97,
  0x0178: 0x98,
  0x017d: 0x99,
  0x0131: 0x9a,
  0x0142: 0x9b,
  0x0153: 0x9c,
  0x0161: 0x9d,
  0x017e: 0x9e,
  0x20ac: 0xa0,
};

/**
 * Returns true when the text looks like UTF-16 BOM bytes decoded as PDFDocEncoding.
 */
export function isGarbledPdfComment(comment: string): boolean {
  return (
    typeof comment === "string" &&
    (comment.startsWith(UTF16_BE_BOM_MOJIBAKE) ||
      comment.startsWith(UTF16_LE_BOM_MOJIBAKE))
  );
}

/**
 * Converts a Zotero comment that fell back to PDFDocEncoding back to readable
 * UTF-16 text. Returns the input unchanged when it is not such mojibake or
 * cannot be decoded safely.
 */
export function recoverGarbledPdfComment(comment: string): string {
  if (!isGarbledPdfComment(comment) || comment.length <= 2) return comment;

  let littleEndian = false;
  if (comment.startsWith(UTF16_LE_BOM_MOJIBAKE)) {
    littleEndian = true;
  }

  const bytes = new Uint8Array(comment.length);
  for (let i = 0; i < comment.length; i += 1) {
    const code = comment.charCodeAt(i);
    const specialByte = PDF_DOC_ENCODING_SPECIAL_CHARS[code];
    if (specialByte !== undefined) {
      bytes[i] = specialByte;
    } else if (code <= 0xff) {
      bytes[i] = code;
    } else {
      // Contains a character the PDFDocEncoding fallback cannot produce.
      return comment;
    }
  }

  let decoded: string;
  try {
    decoded = new TextDecoder(littleEndian ? "utf-16le" : "utf-16be", {
      fatal: false,
    }).decode(bytes.subarray(2));
  } catch {
    return comment;
  }

  // Lone surrogates from malformed PDF strings become U+FFFD; drop them
  // instead of displaying replacement glyphs in the recovered text.
  decoded = decoded.replace(/\uFFFD/g, "").replace(/^\uFEFF/, "");
  return decoded.trim() ? decoded : comment;
}
