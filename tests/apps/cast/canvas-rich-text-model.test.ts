// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { RichBody, RichBoxStyle } from '@lumacast/composition';
import {
  blockLength, blockMarkers, blockStructureChanged, bodyToHtml, domRangeFromRich, domToBody,
  estimateMarkerWidthEm, placeCaret, placeRange, rangesEqual, readRange, richRangeFromDom, splitBlockAt, splitBlockSelection,
} from '../../../apps/cast/renderer/features/canvas/inline-text-model';

const box: RichBoxStyle = {
  fontFamily: 'Arial', fontSize: 20, color: '#ffffff', weight: 400,
  italic: false, underline: false, strikethrough: false,
};

function mountBody(body: RichBody) {
  const root = document.createElement('div');
  root.contentEditable = 'true';
  root.innerHTML = bodyToHtml(body, box);
  document.body.append(root);
  return root;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe('inline rich text DOM model', () => {
  it('renders escaped text, resolved styles and numbered markers, then round-trips overrides', () => {
    const body: RichBody = [
      { indent: 0, listType: 'number', runs: [
        { text: '<Hello & "world">', color: '#123456', weight: 700, italic: true, underline: true, strikethrough: true, fontSize: 30 },
        { text: ' plain' },
      ] },
      { indent: 0, listType: 'number', runs: [{ text: 'Second' }] },
      { indent: 0, listType: 'bullet', runs: [{ text: '' }] },
      { indent: 0, runs: [{ text: 'Paragraph' }] },
      { indent: 0, listType: 'number', runs: [{ text: 'Restart' }] },
    ];
    expect(blockMarkers(body)).toEqual(['1. ', '2. ', '• ', undefined, '1. ']);
    const html = bodyToHtml(body, box, { markerWidthEm: () => 2 });
    expect(html).toContain('&lt;Hello &amp; &quot;world&quot;&gt;');
    expect(html).toContain('font-size:1.5em');
    expect(html).toContain('text-decoration:underline line-through');
    expect(html).toContain('--rt-marker-w:2em');
    expect(html).toContain('<br>');
    const root = mountBody(body);
    expect(domToBody(root)).toEqual(body);
    expect(estimateMarkerWidthEm('10. ')).toBeCloseTo(2.2);
  });

  it('handles degenerate box sizes and empty or inherited runs', () => {
    const body: RichBody = [{ indent: 0, runs: [{ text: 'size', fontSize: 12 }, { text: 'default' }] }];
    expect(bodyToHtml(body, { ...box, fontSize: 0 })).toContain('font-size:12px');
    expect(bodyToHtml(body, { ...box, fontSize: Infinity })).not.toContain('Infinity');
    expect(bodyToHtml([], box)).toBe('');
    expect(domToBody(document.createElement('div'))).toEqual([{ indent: 0, runs: [{ text: '' }] }]);
  });

  it('keeps persisted color values inside their HTML attributes', () => {
    const color = 'red"><img src=x data-injected="yes';
    const body: RichBody = [{ indent: 0, runs: [{ text: 'Text', color }] }];
    const root = mountBody(body);
    expect(root.querySelector('img')).toBeNull();
    expect(domToBody(root)).toEqual(body);
    const css = mountBody([{ indent: 0, runs: [{ text: 'Text', color: 'red; background-image:url(https://example.com/image)' }] }]);
    expect((css.querySelector('span') as HTMLElement).style.backgroundImage).toBe('');
  });

  it('normalizes browser-created nested markup and coalesces equal adjacent runs', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="rt-bullet"><span data-i="0">a</span><span data-i="0">b</span><b>c</b><br></div><div class="rt-number"><br></div>';
    expect(domToBody(root)).toEqual([
      { indent: 0, listType: 'bullet', runs: [{ text: 'ab', italic: false }, { text: 'c' }] },
      { indent: 0, listType: 'number', runs: [{ text: '' }] },
    ]);
    root.innerHTML = 'hello <strong>world</strong>';
    expect(domToBody(root)).toEqual([{ indent: 0, runs: [{ text: 'hello world' }] }]);
  });

  it('reads the caret after the browser clears all blocks from the editing host', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const range = document.createRange();
    range.selectNodeContents(root);
    expect(richRangeFromDom(root, range)).toEqual({
      start: { block: 0, offset: 0 }, end: { block: 0, offset: 0 },
    });
    root.textContent = 'typed before a block';
    range.setStart(root.firstChild!, 5);
    range.collapse(true);
    expect(richRangeFromDom(root, range)?.start).toEqual({ block: 0, offset: 5 });
  });

  it('detects only changes to block structure and splits runs without dropping formatting', () => {
    const body: RichBody = [
      { indent: 0, listType: 'bullet', runs: [{ text: 'ab' }, { text: 'cdef', italic: true }] },
      { indent: 0, runs: [{ text: 'tail' }] },
    ];
    expect(blockLength(body[0])).toBe(6);
    expect(blockLength(undefined)).toBe(0);
    expect(blockStructureChanged(body, body.map((block) => ({ ...block, runs: [{ text: 'changed' }] })))).toBe(false);
    expect(blockStructureChanged(body, body.slice(1))).toBe(true);
    expect(blockStructureChanged(body, [{ ...body[0], listType: 'number' }, body[1]])).toBe(true);
    expect(blockStructureChanged(body, [{ ...body[0], indent: 1 }, body[1]])).toBe(true);
    expect(splitBlockAt(body, { block: 0, offset: 4 })).toEqual([
      { indent: 0, listType: 'bullet', runs: [{ text: 'ab' }, { text: 'cd', italic: true }] },
      { indent: 0, listType: 'bullet', runs: [{ text: 'ef', italic: true }] },
      body[1],
    ]);
    expect(splitBlockAt(body, { block: 1, offset: 0 }).slice(1)).toEqual([
      { indent: 0, runs: [{ text: '' }] }, body[1],
    ]);
    expect(splitBlockAt(body, { block: 1, offset: 4 }).at(-1)).toEqual({ indent: 0, runs: [{ text: '' }] });
  });

  it('maps selections across blocks, including host-level Select All and reversed ranges', () => {
    const root = mountBody([
      { indent: 0, runs: [{ text: 'one' }, { text: ' two', italic: true }] },
      { indent: 0, runs: [{ text: '' }] },
      { indent: 0, runs: [{ text: 'three' }] },
    ]);
    const selection = window.getSelection()!;
    expect(readRange(root)).toBeNull();
    selection.selectAllChildren(root);
    const all = { start: { block: 0, offset: 0 }, end: { block: 2, offset: 5 } };
    expect(readRange(root)).toEqual(all);
    const firstBlock = document.createRange();
    firstBlock.setStart(root, 0);
    firstBlock.setEnd(root, 1);
    expect(richRangeFromDom(root, firstBlock)).toEqual({ start: { block: 0, offset: 0 }, end: { block: 0, offset: 7 } });
    firstBlock.setStart(root, 1);
    firstBlock.collapse(true);
    expect(richRangeFromDom(root, firstBlock)).toEqual({ start: { block: 1, offset: 0 }, end: { block: 1, offset: 0 } });
    const partial = { start: { block: 0, offset: 4 }, end: { block: 2, offset: 2 } };
    placeRange(root, partial);
    expect(readRange(root)).toEqual(partial);
    expect(domRangeFromRich(root, { start: partial.end, end: partial.start })?.toString()).toBe('twoth');
    expect(rangesEqual(partial, { ...partial })).toBe(true);
    expect(rangesEqual(partial, all)).toBe(false);
    expect(rangesEqual(null, null)).toBe(true);
    expect(rangesEqual(null, all)).toBe(false);
    placeCaret(root, { block: 1, offset: 0 });
    expect(readRange(root)).toEqual({ start: { block: 1, offset: 0 }, end: { block: 1, offset: 0 } });
    placeCaret(root, { block: 2, offset: 100 });
    expect(readRange(root)?.start).toEqual({ block: 2, offset: 5 });
    expect(domRangeFromRich(root, { start: { block: 99, offset: 0 }, end: all.end })).toBeNull();
    const outside = document.createRange();
    outside.selectNodeContents(document.body);
    expect(richRangeFromDom(root, outside)).toBeNull();
  });

  it('replaces a reversed selection across styled list blocks with a break', () => {
    const body: RichBody = [
      { indent: 0, listType: 'bullet', runs: [{ text: 'ab', italic: true }, { text: 'cd' }] },
      { indent: 0, listType: 'number', runs: [{ text: 'efgh', weight: 700 }] },
      { indent: 0, runs: [{ text: 'tail' }] },
    ];
    expect(splitBlockSelection(body, { start: { block: 1, offset: 2 }, end: { block: 0, offset: 1 } })).toEqual([
      { indent: 0, listType: 'bullet', runs: [{ text: 'a', italic: true }] },
      { indent: 0, listType: 'bullet', runs: [{ text: 'gh', weight: 700 }] },
      body[2],
    ]);
    expect(splitBlockSelection(body, { start: { block: 9, offset: 0 }, end: { block: 9, offset: 0 } })).toBe(body);
  });
});
