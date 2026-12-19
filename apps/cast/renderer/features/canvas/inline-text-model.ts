import type { RichBody, RichBlock, RichRun, RichBoxStyle, RichPosition, RichRange } from '@lumacast/composition';
import { normalizeRange, resolveRun } from '@lumacast/composition';

// ── Model ⇄ contentEditable DOM ──────────────────────────────
// Pure (DOM-only) conversion between the rich body model and the editor's
// contentEditable markup. Runs carry their overrides on data-* attributes so the
// DOM serializes back to the model exactly; the visible styling is the resolved
// inline style. Blocks are <div>s; list markers are CSS ::before content (never
// part of the editable text).

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function rangesEqual(a: RichRange | null, b: RichRange | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.start.block === b.start.block && a.start.offset === b.start.offset
    && a.end.block === b.end.block && a.end.offset === b.end.offset;
}

export function blockLength(block: RichBlock | undefined): number {
  return block ? block.runs.reduce((sum, run) => sum + run.text.length, 0) : 0;
}

// Same marker text (and numbering) the canvas draws — prepareRichLayout resets
// the counter on every non-numbered block.
export function blockMarkers(body: RichBody): (string | undefined)[] {
  let counter = 0;
  return body.map((block) => {
    counter = block.listType === 'number' ? counter + 1 : 0;
    if (block.listType === 'bullet') return '• ';
    if (block.listType === 'number') return `${counter}. `;
    return undefined;
  });
}

function runSpanHtml(run: RichRun, box: RichBoxStyle): string {
  const resolved = resolveRun(run, box);
  // The visible size is an em ratio to the box size, never absolute px: the
  // container carries the (auto-fit) size × scene scale, so an em ratio
  // inherits both. A run with no override emits no font-size (1em).
  const styleParts = [
    `font-weight:${resolved.weight}`,
    `font-style:${resolved.italic ? 'italic' : 'normal'}`,
    // A persisted color must remain a single CSS value.
    `color:${/[;{}\\'"<>]/.test(resolved.color) ? 'inherit' : resolved.color}`,
  ];
  const decorations = [resolved.underline ? 'underline' : '', resolved.strikethrough ? 'line-through' : ''].filter(Boolean);
  styleParts.push(`text-decoration:${decorations.length > 0 ? decorations.join(' ') : 'none'}`);
  if (run.fontSize !== undefined) {
    // box.fontSize can be 0 or undefined (the persistence layer permits both),
    // which would make the em ratio Infinity/NaN; fall back to absolute px.
    if (box.fontSize && Number.isFinite(box.fontSize)) {
      const ratio = resolved.fontSize / box.fontSize;
      if (Number.isFinite(ratio)) styleParts.push(`font-size:${ratio}em`);
    } else if (Number.isFinite(resolved.fontSize)) {
      styleParts.push(`font-size:${resolved.fontSize}px`);
    }
  }
  const data: string[] = [];
  if (run.color !== undefined) data.push(`data-c="${escapeHtml(run.color)}"`);
  if (run.weight !== undefined) data.push(`data-w="${escapeHtml(String(run.weight))}"`);
  if (run.italic !== undefined) data.push(`data-i="${run.italic ? 1 : 0}"`);
  if (run.underline !== undefined) data.push(`data-u="${run.underline ? 1 : 0}"`);
  if (run.strikethrough !== undefined) data.push(`data-s="${run.strikethrough ? 1 : 0}"`);
  if (run.fontSize !== undefined) data.push(`data-fs="${escapeHtml(String(run.fontSize))}"`);
  const attrs = [`style="${escapeHtml(styleParts.join(';'))}"`, ...data].join(' ');
  return `<span ${attrs}>${escapeHtml(run.text)}</span>`;
}

export interface BodyToHtmlOptions {
  // Width of a list marker in em of the box font. The component measures it
  // with the same canvas measurer the renderer uses; tests may omit it.
  markerWidthEm?: (marker: string) => number;
}

export function estimateMarkerWidthEm(marker: string): number {
  return marker.length * 0.55;
}

export function bodyToHtml(body: RichBody, box: RichBoxStyle, options?: BodyToHtmlOptions | null): string {
  const markerWidthEm = options?.markerWidthEm ?? estimateMarkerWidthEm;
  const markers = blockMarkers(body);
  return body
    .map((block, blockIndex) => {
      const classes = ['rt-block'];
      if (block.listType === 'bullet') classes.push('rt-bullet');
      if (block.listType === 'number') classes.push('rt-number');
      const marker = markers[blockIndex];
      const markerAttrs = marker
        ? ` data-marker="${escapeHtml(marker)}" style="--rt-marker-w:${markerWidthEm(marker)}em"`
        : '';
      const inner = block.runs.some((run) => run.text.length > 0)
        ? block.runs.map((run) => runSpanHtml(run, box)).join('')
        : '<br>';
      return `<div class="${classes.join(' ')}" data-block${markerAttrs}>${inner}</div>`;
    })
    .join('');
}

function coalesceSerialized(runs: RichRun[]): RichRun[] {
  if (runs.length === 0) return [{ text: '' }];
  const out: RichRun[] = [{ ...runs[0] }];
  for (let i = 1; i < runs.length; i += 1) {
    const last = out[out.length - 1];
    const next = runs[i];
    const same = last.color === next.color && last.weight === next.weight && last.italic === next.italic
      && last.underline === next.underline && last.strikethrough === next.strikethrough
      && last.fontSize === next.fontSize;
    if (same) last.text += next.text;
    else out.push({ ...next });
  }
  return out;
}

function collectRuns(node: Node, runs: RichRun[]): void {
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent) runs.push({ text: child.textContent });
      return;
    }
    if (child.nodeName === 'BR') return;
    const element = child as HTMLElement;
    if (element.tagName === 'SPAN') {
      const run: RichRun = { text: element.textContent ?? '' };
      if (element.dataset.c !== undefined) run.color = element.dataset.c;
      if (element.dataset.w !== undefined) run.weight = Number(element.dataset.w);
      if (element.dataset.i !== undefined) run.italic = element.dataset.i === '1';
      if (element.dataset.u !== undefined) run.underline = element.dataset.u === '1';
      if (element.dataset.s !== undefined) run.strikethrough = element.dataset.s === '1';
      if (element.dataset.fs !== undefined) run.fontSize = Number(element.dataset.fs);
      if (run.text.length > 0) runs.push(run);
      return;
    }
    collectRuns(element, runs);
  });
}

export function domToBody(root: HTMLElement): RichBody {
  const blockEls = Array.from(root.children).filter((el) => el.tagName === 'DIV') as HTMLElement[];
  const sources: HTMLElement[] = blockEls.length > 0 ? blockEls : [root];
  const blocks: RichBlock[] = sources.map((blockEl) => {
    const runs: RichRun[] = [];
    collectRuns(blockEl, runs);
    const block: RichBlock = { runs: runs.length > 0 ? coalesceSerialized(runs) : [{ text: '' }], indent: 0 };
    if (blockEl.classList?.contains('rt-bullet')) block.listType = 'bullet';
    else if (blockEl.classList?.contains('rt-number')) block.listType = 'number';
    return block;
  });
  return blocks.length > 0 ? blocks : [{ runs: [{ text: '' }], indent: 0 }];
}

// The browser merges/removes blocks on Backspace, Delete, cut, and typing over
// a multi-block selection. Those need a structural re-render (markers
// renumber, the DOM is normalized); plain typing must not touch the DOM.
export function blockStructureChanged(previous: RichBody, next: RichBody): boolean {
  if (previous.length !== next.length) return true;
  return previous.some((block, index) => block.listType !== next[index].listType || block.indent !== next[index].indent);
}

// ── Caret (block, offset) ⇄ DOM ──────────────────────────────
// Uses Range.toString() length so ::before markers and element/text containers
// are all handled by the browser's own counting.

function blockIndexOf(root: HTMLElement, container: Node): number {
  let el: Node | null = container.nodeType === Node.TEXT_NODE ? container.parentNode : container;
  while (el && el.parentNode !== root) el = el.parentNode;
  if (!el) return 0;
  return Math.max(0, Array.prototype.indexOf.call(root.children, el));
}

function positionOf(root: HTMLElement, container: Node, offset: number, preferPrevious = false): RichPosition {
  // Browsers represent Select All and selections spanning block boundaries
  // with endpoints on the editing host itself.
  if (container === root) {
    const blocks = Array.from(root.children);
    const children = Array.from(root.childNodes);
    // A non-collapsed selection ending between blocks covers the preceding
    // block. Using the next block's start would also format its list style.
    if (preferPrevious) {
      const previous = children.slice(0, offset).reverse().find((node) => blocks.includes(node as Element));
      if (previous) return { block: blocks.indexOf(previous as Element), offset: previous.textContent?.length ?? 0 };
    }
    const next = children.slice(offset).find((node) => blocks.includes(node as Element));
    if (next) return { block: blocks.indexOf(next as Element), offset: 0 };
    const last = blocks[blocks.length - 1];
    return { block: Math.max(0, blocks.length - 1), offset: last?.textContent?.length ?? 0 };
  }
  const blockIndex = blockIndexOf(root, container);
  const blockEl = root.children[blockIndex] ?? root;
  const range = document.createRange();
  range.selectNodeContents(blockEl);
  try {
    range.setEnd(container, offset);
  } catch {
    return { block: blockIndex, offset: 0 };
  }
  return { block: blockIndex, offset: range.toString().length };
}

export function richRangeFromDom(root: HTMLElement, domRange: Range): RichRange | null {
  if (!root.contains(domRange.startContainer) || !root.contains(domRange.endContainer)) return null;
  return {
    start: positionOf(root, domRange.startContainer, domRange.startOffset),
    end: positionOf(root, domRange.endContainer, domRange.endOffset, !domRange.collapsed),
  };
}

export function readRange(root: HTMLElement): RichRange | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  return richRangeFromDom(root, selection.getRangeAt(0));
}

interface DomPoint {
  node: Node;
  offset: number;
}

function domPointOf(root: HTMLElement, position: RichPosition): DomPoint | null {
  const blockEl = root.children[position.block] as HTMLElement | undefined;
  if (!blockEl) return null;
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let remaining = position.offset;
  let lastText: Text | null = null;
  let node = walker.nextNode() as Text | null;
  while (node) {
    lastText = node;
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
    node = walker.nextNode() as Text | null;
  }
  if (lastText) return { node: lastText, offset: lastText.textContent?.length ?? 0 };
  return { node: blockEl, offset: 0 };
}

export function domRangeFromRich(root: HTMLElement, richRange: RichRange): Range | null {
  const start = domPointOf(root, richRange.start);
  const end = domPointOf(root, richRange.end);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  if (range.collapsed && !(richRange.start.block === richRange.end.block && richRange.start.offset === richRange.end.offset)) {
    // start came after end in DOM order: setEnd collapsed the range. Rebuild reversed.
    range.setStart(end.node, end.offset);
    range.setEnd(start.node, start.offset);
  }
  return range;
}

export function placeRange(root: HTMLElement, richRange: RichRange): void {
  const selection = window.getSelection();
  const range = domRangeFromRich(root, richRange);
  if (!selection || !range) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

export function placeCaret(root: HTMLElement, position: RichPosition): void {
  placeRange(root, { start: position, end: position });
}

// Split the caret's block into two blocks for Enter.
export function splitBlockAt(body: RichBody, position: RichPosition): RichBody {
  const result: RichBody = [];
  body.forEach((block, index) => {
    if (index !== position.block) {
      result.push(block);
      return;
    }
    const before: RichRun[] = [];
    const after: RichRun[] = [];
    let pos = 0;
    for (const run of block.runs) {
      const start = pos;
      const end = pos + run.text.length;
      pos = end;
      if (end <= position.offset) before.push(run);
      else if (start >= position.offset) after.push(run);
      else {
        before.push({ ...run, text: run.text.slice(0, position.offset - start) });
        after.push({ ...run, text: run.text.slice(position.offset - start) });
      }
    }
    const carryList = block.listType ? { listType: block.listType } : {};
    result.push({ runs: before.length ? before : [{ text: '' }], indent: 0, ...carryList });
    result.push({ runs: after.length ? after : [{ text: '' }], indent: 0, ...carryList });
  });
  return result;
}

// Enter replaces the selected text with a block break. Keep the start
// block's list style and the run styles on either side of the selection.
export function splitBlockSelection(body: RichBody, range: RichRange): RichBody {
  const { start, end } = normalizeRange(range);
  if (!body[start.block] || !body[end.block]) return body;
  if (start.block === end.block && start.offset === end.offset) return splitBlockAt(body, start);
  const atStart = splitBlockAt(body, start);
  const atEnd = splitBlockAt(body, end);
  return [
    ...body.slice(0, start.block),
    atStart[start.block],
    { ...atStart[start.block + 1], runs: atEnd[end.block + 1].runs },
    ...body.slice(end.block + 1),
  ];
}
