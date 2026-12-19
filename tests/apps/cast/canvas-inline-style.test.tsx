// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RichBody, RichBoxStyle, SlideElement, TextElementPayload } from '@lumacast/composition';
import {
  bodyMaxFontSizeEm, ensureEditorStyle, frameTransform, highlightRegistry, initialBodyFor,
  JUSTIFY_FOR_VERTICAL_ALIGN, SELECTION_HIGHLIGHT, textShadowStyle, textStrokeStyle,
} from '../../../apps/cast/renderer/features/canvas/inline-text-style';
import { useRangeHighlight, useTextOverflowTop } from '../../../apps/cast/renderer/features/canvas/inline-text-selection';

const payload: TextElementPayload = { text: 'One\nTwo', fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left' };
const box: RichBoxStyle = { fontFamily: 'Arial', fontSize: 20, color: '#fff', weight: 400, italic: false, underline: false, strikethrough: false };
const element: SlideElement = {
  id: 't', slideId: 's', type: 'text', x: 1, y: 2, width: 100, height: 60, rotation: 0,
  opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '', payload,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('inline text presentation', () => {
  it('initializes empty, plain and rich content without rewriting rich runs', () => {
    const rich: RichBody = [{ indent: 0, listType: 'bullet', runs: [{ text: 'Rich', italic: true }] }];
    expect(initialBodyFor(null)).toEqual([{ indent: 0, runs: [{ text: '' }] }]);
    expect(initialBodyFor(payload).map((block) => block.runs[0].text)).toEqual(['One', 'Two']);
    expect(initialBodyFor({ ...payload, format: 'rich', richBody: [] })).toEqual(initialBodyFor(payload));
    expect(initialBodyFor({ ...payload, format: 'rich', richBody: rich })).toBe(rich);
  });

  it('scales stroke and shadow and honors transform order and alignment', () => {
    expect(textStrokeStyle(payload, 2)).toEqual({});
    expect(textStrokeStyle({ ...payload, textStrokeEnabled: true, textStrokeWidth: 0 }, 2)).toEqual({});
    expect(textStrokeStyle({ ...payload, textStrokeEnabled: true, textStrokeWidth: 3 }, 2))
      .toEqual({ WebkitTextStroke: '12px #111111', paintOrder: 'stroke fill' });
    expect(textStrokeStyle({ ...payload, textStrokeEnabled: true, textStrokeWidth: 3, textStrokeColor: '#f00', textStrokePosition: 'inside' }, 2))
      .toEqual({ WebkitTextStroke: '6px #f00' });
    expect(textShadowStyle(payload, 2)).toEqual({});
    expect(textShadowStyle({ ...payload, textShadowEnabled: true, textShadowOffsetX: -2, textShadowOffsetY: 3, textShadowBlur: 4 }, 2))
      .toEqual({ textShadow: '-4px 6px 8px #000000' });
    expect(frameTransform(element, payload, 100, 60)).toBeUndefined();
    expect(frameTransform({ ...element, rotation: 45 }, { ...payload, flipX: true, flipY: true }, 100, 60))
      .toBe('rotate(45deg) scale(-1, -1) translate(-100px, -60px)');
    expect(frameTransform(element, { ...payload, flipY: true }, 100, 60)).toBe('scale(1, -1) translate(0px, -60px)');
    expect(JUSTIFY_FOR_VERTICAL_ALIGN).toEqual({ top: 'flex-start', middle: 'center', bottom: 'flex-end' });
  });

  it('uses finite font overrides for bleed and sets the shared selection color', () => {
    const body: RichBody = [{ indent: 0, runs: [{ text: 'A', fontSize: 40 }, { text: 'B', fontSize: Infinity }, { text: 'C' }] }];
    expect(bodyMaxFontSizeEm(body, box)).toBe(2);
    expect(bodyMaxFontSizeEm(body, { ...box, fontSize: 0 })).toBe(1);
    expect(bodyMaxFontSizeEm(body, { ...box, fontSize: Infinity })).toBe(1);
    ensureEditorStyle();
    expect(document.documentElement.style.getPropertyValue('--rt-selection-color')).not.toBe('');
  });

  it('measures overflow and disconnects the observer when the frame changes', () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    let notify: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const root = document.createElement('div');
    Object.defineProperty(root, 'offsetTop', { configurable: true, value: -15 });
    const ref = { current: root };
    const { result, rerender, unmount } = renderHook(({ height }) => useTextOverflowTop(ref, height, 2), {
      initialProps: { height: 100 },
    });
    expect(result.current).toBe(-15);
    expect(observe).toHaveBeenCalledWith(root);
    Object.defineProperty(root, 'offsetTop', { configurable: true, value: 5 });
    act(() => notify?.());
    expect(result.current).toBe(0);
    rerender({ height: 200 });
    expect(disconnect).toHaveBeenCalledTimes(1);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it('paints a tracked selection only while the editor is unfocused', () => {
    const registry = new Map<string, unknown>();
    vi.stubGlobal('CSS', { highlights: registry });
    vi.stubGlobal('Highlight', class { constructor(readonly range: Range) {} });
    const root = document.createElement('div');
    root.innerHTML = '<div>One</div><div>Two</div>';
    document.body.append(root);
    const ref = { current: root };
    const range = { start: { block: 0, offset: 1 }, end: { block: 1, offset: 2 } };
    const body = initialBodyFor(payload);
    const { rerender, unmount } = renderHook(({ focused, selected }) =>
      useRangeHighlight(ref, selected, focused, body), { initialProps: { focused: false, selected: range } });
    expect(highlightRegistry()).toBe(registry);
    expect((registry.get(SELECTION_HIGHLIGHT) as { range: Range }).range.toString()).toBe('neTw');
    rerender({ focused: true, selected: range });
    expect(registry.has(SELECTION_HIGHLIGHT)).toBe(false);
    rerender({ focused: false, selected: { start: range.start, end: range.start } });
    expect(registry.has(SELECTION_HIGHLIGHT)).toBe(false);
    rerender({ focused: false, selected: range });
    unmount();
    expect(registry.has(SELECTION_HIGHLIGHT)).toBe(false);
    vi.stubGlobal('CSS', undefined);
    expect(highlightRegistry()).toBeNull();
  });
});
