import { liveRanges, replaceLiveRange, LiveRange } from '../core/md-live-preview';
const NS = 'http://www.w3.org/1999/xhtml';
export class MdLivePreview {
  readonly root: HTMLElement;
  private source = '';
  private key = '';
  private active: { start: number; end: number; originalEnd: number; textarea: HTMLTextAreaElement } | null = null;
  private history: string[] = [''];
  private historyIndex = 0;
  constructor(private doc: Document, private renderBlock: (el: HTMLElement, raw: string) => void, private changed: (source: string) => void, private save: () => void) {
    this.root = doc.createElementNS(NS, 'div'); this.root.className = 'np-md-live np-md-preview np-md';
    this.root.setAttribute('aria-label', 'Markdown 实时预览，点击段落编辑，Escape 完成段落，Ctrl 或 Command 加 S 保存');
    this.root.addEventListener('keydown', event => {
      const e = event as KeyboardEvent;
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); this.save(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); this.undo(e.shiftKey ? 1 : -1); }
    });
  }
  setSource(source: string, key: string): void {
    if (this.source === source && this.key === key) return;
    this.source = source; this.key = key; this.history = [source]; this.historyIndex = 0; this.paint();
  }
  private emit(): void {
    this.history = this.history.slice(0, this.historyIndex + 1);
    this.history.push(this.source);
    if (this.history.length > 150) this.history.shift();
    this.historyIndex = this.history.length - 1;
    this.changed(this.source);
  }
  private undo(direction: number): void {
    const next = this.historyIndex + direction;
    if (next < 0 || next >= this.history.length) return;
    const offset = this.active?.start ?? 0;
    this.historyIndex = next; this.source = this.history[next]; this.changed(this.source); this.editAt(Math.min(offset, this.source.length));
  }
  private paint(): void {
    const top = this.root.scrollTop;
    this.active = null; this.root.replaceChildren();
    const blocks = liveRanges(this.source);
    for (const range of blocks) {
      const node = this.doc.createElementNS(NS, 'div'); node.className = 'np-md-live-block'; node.tabIndex = 0;
      node.setAttribute('aria-label', '编辑此 Markdown 段落');
      this.renderBlock(node, range.raw);
      const activate = () => {
        const previous = this.active;
        const offset = previous && range.start >= previous.originalEnd ? previous.end - previous.originalEnd : 0;
        this.editAt(range.start + offset);
      };
      node.addEventListener('click', event => {
        if ((event.target as Element)?.closest('a, button, input, summary, textarea')) return;
        activate();
      });
      node.addEventListener('keydown', event => { if (event.target === node && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activate(); } });
      this.root.append(node);
    }
    const append = this.doc.createElementNS(NS, 'button') as HTMLButtonElement; append.type = 'button'; append.className = 'np-md-live-add'; append.textContent = blocks.length ? '＋ 继续写作' : '点击开始写作';
    append.onclick = () => {
      if (this.source && !this.source.endsWith('\n\n')) { this.source += this.source.endsWith('\n') ? '\n' : '\n\n'; this.emit(); }
      this.paint(); this.edit({ start: this.source.length, end: this.source.length, raw: '' }, this.root.lastElementChild as HTMLElement);
    };
    this.root.append(append); this.root.scrollTop = top;
  }
  private editAt(offset: number): void {
    this.paint();
    const ranges = liveRanges(this.source);
    const index = ranges.findIndex(range => offset >= range.start && offset <= range.end);
    if (index < 0) return;
    this.edit(ranges[index], this.root.children[index] as HTMLElement);
  }
  private edit(range: LiveRange, node: HTMLElement): void {
    const editor = this.doc.createElementNS(NS, 'textarea') as HTMLTextAreaElement;
    editor.className = 'np-md-live-editor'; editor.spellcheck = false; editor.value = range.raw.replace(/\r\n?/g, '\n');
    editor.setAttribute('aria-label', '段落 Markdown 源码');
    const session = { start: range.start, end: range.end, originalEnd: range.end, textarea: editor }; this.active = session;
    const resize = () => { editor.style.height = 'auto'; editor.style.height = `${Math.max(44, editor.scrollHeight + 2)}px`; };
    editor.addEventListener('input', () => {
      const next = replaceLiveRange(this.source, session.start, session.end, editor.value);
      session.end += next.length - this.source.length;
      this.source = next; this.emit(); resize();
    });
    editor.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); this.paint(); (this.root.children[0] as HTMLElement)?.focus(); }
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end'); editor.dispatchEvent(new (this.doc.defaultView as any).Event('input', { bubbles: true })); }
    });
    node.replaceWith(editor); resize(); editor.focus(); editor.selectionStart = editor.selectionEnd = editor.value.length;
  }
}
