import { describe, expect, it } from 'vitest';
import { cloneElementsWithNewIds, slideElementsText, ungroupElement, type GroupElementPayload, type SlideElement } from '@lumacast/composition';
import { slideText, buildTimedCues } from '../../../apps/cast/renderer/features/playback/audio-sync-export';

function text(id: string, content: string, visible = true): SlideElement {
  return {
    id, slideId: 'slide', type: 'text', x: 0, y: 0, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    sourceThemeElementId: `theme-${id}`, themeOverrideKeys: ['color'],
    payload: { text: content, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left', visible },
  };
}

function group(id: string, children: SlideElement[], visible = true): SlideElement {
  return { ...text(id, ''), type: 'group', payload: { children, visible } };
}

function allElements(elements: readonly SlideElement[]): SlideElement[] {
  return elements.flatMap((element) => [
    element,
    ...(element.type === 'group' ? allElements((element.payload as GroupElementPayload).children) : []),
  ]);
}

describe('group content', () => {
  it('copies every nested ID and ownership while preserving or detaching theme provenance', () => {
    const source = [group('outer', [text('a', 'A'), group('inner', [text('b', 'B')])])];
    const copy = cloneElementsWithNewIds(source, 'new-slide', 'now');
    const sourceRows = allElements(source);
    const copiedRows = allElements(copy);
    expect(new Set([...sourceRows, ...copiedRows].map((row) => row.id)).size).toBe(8);
    expect(copiedRows.every((row) => row.slideId === 'new-slide' && row.createdAt === 'now')).toBe(true);
    expect(copiedRows.map((row) => row.sourceThemeElementId)).toEqual(sourceRows.map((row) => row.sourceThemeElementId));
    const detached = allElements(cloneElementsWithNewIds(source, 'new-slide', 'now', { detachFromTheme: true }));
    expect(detached.every((row) => row.sourceThemeElementId === null && row.themeOverrideKeys === null)).toBe(true);
    expect(allElements(source).map((row) => row.id)).toEqual(['outer', 'a', 'inner', 'b']);
  });

  it('extracts visible nested text in order for bindings and audio export', () => {
    const rich = text('rich', 'fallback');
    rich.payload = { ...rich.payload, format: 'rich', richBody: [{ indent: 0, runs: [{ text: 'Rich' }] }] };
    const elements = [
      text('first', 'First'),
      group('outer', [text('hidden', 'Hidden', false), rich, group('inner', [text('last', 'Last')])]),
      group('hidden-group', [text('secret', 'Secret')], false),
      text('blank', '  '),
    ];
    const expected = 'First\nRich\nLast';
    expect(slideElementsText(elements)).toBe(expected);
    expect(slideText(elements)).toBe(expected);
    expect(buildTimedCues([{ id: 'marker', timeMs: 200, slideId: 'slide' }], new Map([['slide', { elements }]])))
      .toEqual([{ order: 1, startMs: 200, endMs: null, text: expected }]);
  });

  it('keeps children hidden when ungrouping a hidden group', () => {
    const children = ungroupElement(group('hidden', [text('child', 'Hidden')], false));
    expect(children[0]!.payload.visible).toBe(false);
    expect(slideElementsText(children)).toBe('');
  });
});
