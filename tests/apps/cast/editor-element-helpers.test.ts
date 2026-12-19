import { describe, expect, it } from 'vitest';
import { OUTPUT_FRAME_HEIGHT, OUTPUT_FRAME_WIDTH, type MediaAsset, type Overlay } from '@lumacast/composition';
import { cascadePlacement, createTextElement, newOverlayElement, newSlideMediaElement, newSlideShapeElement, newShapePayload, nextOverlayZIndex } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { buildSnapshotDiff } from '../../../apps/cast/renderer/contexts/element/element-history-utils';
import { applyElementUpdates, getProtectedLyricTextSelectionIds, getUnlockedSelectedElementIds, isOverlaySelectionValid, removeDraftPatchesForElements, thumbnailSourcePolicy } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';

describe('editor element creation', () => {
  it('uses consistent text defaults and honors geometry, layer and typography overrides', () => {
    const base = createTextElement('slide');
    const custom = createTextElement('other', { text: 'Caption', x: 2, y: 3, width: 40, height: 50, zIndex: 8, layer: 'media', fontSize: 19, alignment: 'justify', weight: '400' });
    expect(base).toMatchObject({ slideId: 'slide', type: 'text', layer: 'content', payload: { text: 'New Text Element', alignment: 'center' } });
    expect(custom).toMatchObject({ slideId: 'other', x: 2, y: 3, width: 40, height: 50, zIndex: 8, layer: 'media', payload: { text: 'Caption', fontSize: 19, alignment: 'justify', weight: '400' } });
    expect(custom.id).not.toBe(base.id);
  });

  it('creates media by type and places shapes on the background layer', () => {
    const asset = (type: MediaAsset['type']) => ({ type, name: 'Sample', src: 'cast-media://sample' }) as MediaAsset;
    expect(newSlideMediaElement('slide', asset('image'), 1, 2)).toMatchObject({ type: 'image', x: 1, y: 2, width: 640, payload: { src: 'cast-media://sample' } });
    expect(newSlideMediaElement('slide', asset('video'), 1, 2)).toMatchObject({ type: 'video', width: 960, payload: { autoplay: true, loop: true, muted: false } });
    expect(newSlideMediaElement('slide', asset('audio'), 1, 2)).toMatchObject({ type: 'text', payload: { text: '[AUDIO] Sample' } });
    expect(newSlideShapeElement('slide')).toMatchObject({ type: 'shape', layer: 'background' });
    expect(newOverlayElement('overlay', 'shape', 1, 2, 3, 4, 5, newShapePayload())).toMatchObject({ slideId: 'overlay', layer: 'content', zIndex: 5 });
    expect(nextOverlayZIndex([], 10)).toBe(10);
    expect(nextOverlayZIndex([{ zIndex: 3 }, { zIndex: 8 }], 10)).toBe(9);
  });

  it('cascades occupied corners and bounds placement near the frame edge', () => {
    expect(cascadePlacement([{ x: 10, y: 10 }, { x: 58, y: 58 }], 10, 10, 100, 100)).toEqual({ x: 106, y: 106 });
    const edge = cascadePlacement([], 5000, 5000, 100, 100);
    expect(edge).toEqual({ x: OUTPUT_FRAME_WIDTH - 100, y: 5000 % (OUTPUT_FRAME_HEIGHT - 100 + 1) });
    expect(cascadePlacement([], 0, 0, 5000, 5000)).toEqual({ x: 0, y: 0 });
  });
});

describe('editor state reconciliation', () => {
  it('diffs creates, updates and deletes without rewriting unchanged elements', () => {
    const original = createTextElement('slide');
    const removed = createTextElement('slide');
    const added = { ...createTextElement('slide'), sourceThemeElementId: 'theme', themeOverrideKeys: ['x'] };
    const diff = buildSnapshotDiff([original, removed], [{ ...original, x: 42 }, added]);
    expect(diff.deletes).toEqual([removed.id]);
    expect(diff.updates).toEqual([expect.objectContaining({ id: original.id, x: 42 })]);
    expect(diff.creates).toEqual([expect.objectContaining({ id: added.id, sourceThemeElementId: 'theme', themeOverrideKeys: ['x'] })]);
    expect(buildSnapshotDiff([original], [original])).toEqual({ creates: [], updates: [], deletes: [] });
  });

  it('applies only matching patches and clears drafts without changing unrelated references', () => {
    const a = createTextElement('slide');
    const b = createTextElement('slide');
    const elements = [a, b];
    expect(applyElementUpdates(elements, [])).toBe(elements);
    const updated = applyElementUpdates(elements, [{ id: a.id, x: 0, opacity: 0 }]);
    expect(updated[0]).toMatchObject({ x: 0, opacity: 0 });
    expect(updated[1]).toBe(b);
    const drafts = { [a.id]: { x: 3 }, [b.id]: { y: 4 } };
    expect(removeDraftPatchesForElements(drafts, [])).toBe(drafts);
    expect(removeDraftPatchesForElements(drafts, [a])).toEqual({ [b.id]: { y: 4 } });
  });

  it('protects lyrics, excludes locked objects and validates overlay selection', () => {
    const a = createTextElement('slide');
    const b = { ...createTextElement('slide'), payload: { ...a.payload, locked: true } };
    expect(getProtectedLyricTextSelectionIds([a, b], [a.id], true)).toEqual([a.id]);
    expect(getProtectedLyricTextSelectionIds([a], [a.id], false)).toEqual([]);
    expect(getUnlockedSelectedElementIds([a, b], [a.id, b.id])).toEqual([a.id]);
    const overlay = { id: 'overlay', elements: [a] } as unknown as Overlay;
    expect(isOverlaySelectionValid(overlay, a.id)).toBe(true);
    expect(isOverlaySelectionValid(overlay, null)).toBe(false);
    expect(isOverlaySelectionValid({ ...overlay, elements: [] }, 'overlay')).toBe(true);
    expect(isOverlaySelectionValid(overlay, 'other')).toBe(false);
  });

  it('uses drafts only on editing surfaces and the current preview', () => {
    expect(thumbnailSourcePolicy('deck-editor', false)).toBe('draft');
    expect(thumbnailSourcePolicy('show', true)).toBe('persisted');
    expect(thumbnailSourcePolicy('list', true)).toBe('persisted');
    expect(thumbnailSourcePolicy('monitor', true)).toBe('draft');
    expect(thumbnailSourcePolicy('monitor', false)).toBe('persisted');
  });
});
