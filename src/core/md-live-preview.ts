import { splitMarkdownIntoBlocks } from './md-blocks';
export interface LiveRange { start: number; end: number; raw: string; }
/** Convert logical block lines back to exact file offsets, preserving blank lines and CRLF. */
export function liveRanges(source: string): LiveRange[] {
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
  return splitMarkdownIntoBlocks(source).map(block => {
    const start = starts[block.startLine];
    const next = starts[block.endLine + 1];
    let end = next === undefined ? source.length : next;
    if (next !== undefined) end -= source.slice(0, end).endsWith('\r\n') ? 2 : 1;
    return { start, end, raw: source.slice(start, end) };
  });
}
export function replaceLiveRange(source: string, start: number, end: number, value: string): string {
  const eol = source.match(/\r\n|\r|\n/)?.[0] || '\n';
  return source.slice(0, start) + value.replace(/\r\n|\r|\n/g, eol) + source.slice(end);
}
