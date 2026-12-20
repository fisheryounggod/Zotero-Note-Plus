import { describe, expect, it } from 'vitest';
import { liveRanges, replaceLiveRange } from '../src/core/md-live-preview';
describe('live preview exact source editing', () => {
  it('preserves CRLF, blank lines, frontmatter and final newline when editing one block', () => {
    const source = '---\r\ntitle: Test\r\n---\r\n\r\n# Heading\r\n\r\n\r\nOriginal\r\n\r\nTail\r\n';
    const ranges = liveRanges(source);
    const paragraph = ranges.find(r => r.raw === 'Original')!;
    expect(replaceLiveRange(source, paragraph.start, paragraph.end, 'Changed\nparagraph')).toBe(source.replace('Original', 'Changed\r\nparagraph'));
    for (const range of ranges) expect(source.slice(range.start, range.end)).toBe(range.raw);
  });
  it('keeps code blocks and math as whole editable ranges', () => {
    const source = '```python\nprint(1)\n\nprint(2)\n```\n\n$$\nx = 1\n$$\n';
    const ranges = liveRanges(source);
    expect(ranges).toHaveLength(2);
    expect(ranges[0].raw).toBe('```python\nprint(1)\n\nprint(2)\n```');
    expect(ranges[1].raw).toBe('$$\nx = 1\n$$');
  });
  it('handles incomplete fences during typing without a non-advancing parser loop', () => {
    const source = '```python extra\nbody';
    const ranges = liveRanges(source);
    expect(ranges[0].raw).toBe('```python extra');
    expect(ranges.at(-1)?.raw).toBe('body');
  });
  it('deletes only the selected range and preserves neighboring whitespace', () => {
    const source = 'first\n\n\nsecond\n\nthird';
    const range = liveRanges(source)[1];
    expect(replaceLiveRange(source, range.start, range.end, '')).toBe('first\n\n\n\n\nthird');
    expect(liveRanges('')).toEqual([]);
    expect(replaceLiveRange('', 0, 0, '# New')).toBe('# New');
  });
});
