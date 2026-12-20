/**
 * Lightweight diagnostics for the ink pipeline (transparent brush / straight-line
 * constraint). Written to the Zotero data directory so a report about "the
 * transparency does not show up" can be answered from the log instead of
 * guessing.
 *
 * The log is best-effort: any failure here must never disturb the reader.
 */

const LOG_FILE_NAME = "notesplus-ink.log";
const MAX_LINES = 400;

let pending: Promise<void> = Promise.resolve();

export function inkLog(message: string): void {
  try {
    if (typeof Zotero === "undefined") return;
    const dir = String(Zotero?.DataDirectory?.dir || "");
    if (!dir) return;
    const path = PathUtils.join(dir, LOG_FILE_NAME);
    const line = `${new Date().toISOString()} ${message}`;
    // Serialize writes so parallel readers cannot interleave partial lines.
    pending = pending
      .then(async () => {
        let existing = "";
        try {
          existing = String(await IOUtils.readUTF8(path));
        } catch {
          existing = "";
        }
        const lines = existing.split("\n").filter(Boolean);
        lines.push(line);
        const kept = lines.slice(-MAX_LINES);
        await IOUtils.writeUTF8(path, `${kept.join("\n")}\n`);
      })
      .catch(() => undefined);
  } catch {
    // Diagnostics must never break the reader.
  }
}
