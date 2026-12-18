import { expect, it } from 'vitest';
import { groupElements, ungroupElement, resolveLinkedSlideElements, stampExplicitOverrides, type SlideElement, type TextElementPayload } from '@lumacast/composition';

function text(id: string, x: number): SlideElement {
  return { id, slideId: 'slide', type: 'text', x, y: 10, width: 20, height: 10, rotation: 0, opacity: 1,
    layer: 'content', zIndex: x, createdAt: '', updatedAt: '',
    payload: { text: id, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' } };
}

it('preserves positions and stacking when grouping and ungrouping', () => {
  const a = text('a', 10);
  const b = text('b', 50);
  const group = groupElements([b, a], { id: 'group', zIndex: 3 });
  const children = ungroupElement(group);
  expect(children.map(({ id, x, y }) => ({ id, x, y }))).toEqual([
    { id: 'a', x: 10, y: 10 }, { id: 'b', x: 50, y: 10 },
  ]);
});

it('keeps authored text and pinned geometry while other properties follow the theme', () => {
  const source = text('theme', 10);
  const linked: SlideElement = { ...source, id: 'local', sourceThemeElementId: 'theme', payload: { ...source.payload, text: 'Local' } };
  const edited = { ...linked, x: 40 };
  const theme = { elements: [source], updatedAt: '' };
  const stamped = stampExplicitOverrides(theme, [edited], [linked]);
  const changedTheme = { ...theme, elements: [{ ...source, x: 100, payload: { ...source.payload, color: '#000' } }] };
  const resolved = resolveLinkedSlideElements(changedTheme, 'slide', stamped)[0];
  expect(resolved.x).toBe(40);
  expect(resolved.payload as TextElementPayload).toMatchObject({ text: 'Local', color: '#000' });
});
