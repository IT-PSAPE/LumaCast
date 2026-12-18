import { describe, expect, it, vi } from 'vitest';
import { moveSelectedIds } from '@lumacast/selection';
import { moveSlideIdsAsBlock, outlineRowId, persistSlideReorder } from '../../../apps/cast/renderer/features/items/use-slide-reorder';
import { flattenPlaylistDeckSequence } from '../../../apps/cast/renderer/features/items/use-playlist-deck-sequence';
import type { ItemRef, Lyric, PlaylistRow, Presentation, Slide } from '@lumacast/composition';

describe('slide order in the deck browser', () => {
  it('moves selected slides as a block without changing their relative order', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    expect(moveSlideIdsAsBlock(ids, ['b', 'd'], 'up')).toEqual(['b', 'd', 'a', 'c', 'e']);
    expect(moveSlideIdsAsBlock(ids, ['b', 'd'], 'down')).toEqual(['a', 'c', 'b', 'd', 'e']);
    expect(moveSlideIdsAsBlock(ids, ['a'], 'up')).toEqual(ids);
    expect(moveSlideIdsAsBlock(ids, ['e'], 'down')).toEqual(ids);
    expect(moveSlideIdsAsBlock(ids, ['missing'], 'up')).toBe(ids);
    expect(outlineRowId({ slide: { id: 'b' } as Slide })).toBe('b');
  });

  it('persists a grouped drag in either direction and keeps the focused slide', async () => {
    const original = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const [active, destination] of [['b', 5], ['d', 0]] as const) {
      const selected = new Set(['b', 'd']);
      const orderedIds = moveSelectedIds(original, active, destination, selected);
      const stored = [...original];
      const reorder = vi.fn(async (id: string, index: number) => {
        stored.splice(stored.indexOf(id), 1);
        stored.splice(index, 0, id);
      });
      const focus = vi.fn();
      await persistSlideReorder({ orderedIds, movedIds: [...selected], previousIds: original }, [], reorder, 'd', focus);
      expect(stored).toEqual(orderedIds);
      expect(focus).toHaveBeenCalledWith(orderedIds.indexOf('d'));
      expect(reorder).toHaveBeenCalled();
    }
  }, 30000);

  it('ignores stale moved ids and propagates persistence failures before changing focus', async () => {
    const reorder = vi.fn(async () => { throw new Error('slide removed'); });
    const focus = vi.fn();
    await expect(persistSlideReorder({
      orderedIds: ['b', 'a'], movedIds: ['b', 'missing'],
    }, ['a', 'b'], reorder, 'b', focus)).rejects.toThrow('slide removed');
    expect(reorder).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
    await persistSlideReorder({ orderedIds: ['a'], movedIds: [] }, ['a'], vi.fn(), 'removed', focus);
    expect(focus).not.toHaveBeenCalled();
  }, 30000);
});

it('flattens playlist entries, skipping separators and missing items while numbering repeated occurrences', () => {
  const rows = [
    { id: 'one', kind: 'item', reference: { type: 'lyric', itemId: 'song' } },
    { id: 'break', kind: 'separator' },
    { id: 'missing', kind: 'item', reference: { type: 'lyric', itemId: 'gone' } },
    { id: 'two', kind: 'item', reference: { type: 'presentation', itemId: 'deck' } },
    { id: 'three', kind: 'item', reference: { type: 'lyric', itemId: 'song' } },
  ] as unknown as PlaylistRow[];
  const song = { id: 'song', title: 'Song' } as Lyric;
  const deck = { id: 'deck', title: 'Deck' } as Presentation;
  const resolve = (ref: ItemRef) => ref.id === 'song' ? song : ref.id === 'deck' ? deck : null;
  const slide = { id: 'slide' } as Slide;
  const result = flattenPlaylistDeckSequence(rows, resolve, ref => ref.id === 'song' ? [slide] : []);
  expect(result.map(entry => [entry.entryId, entry.item.id, entry.occurrenceIndex, entry.slides.length]))
    .toEqual([['one', 'song', 1, 1], ['two', 'deck', 1, 0], ['three', 'song', 2, 1]]);
});
