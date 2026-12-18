// @vitest-environment node
import { describe, expect } from 'vitest';
import type { ElementCreateInput } from '@lumacast/protocol';
import { createItem } from './repository-helpers';
import { repositoryTest } from './repository-test';

const it = repositoryTest({ seed: false });

function shape(slideId: string, overrides: Partial<ElementCreateInput> = {}): ElementCreateInput {
  return {
    slideId,
    type: 'shape',
    x: 10,
    y: 20,
    width: 300,
    height: 200,
    payload: { fillColor: '#112233', borderColor: '#000000', borderWidth: 0, borderRadius: 0 },
    ...overrides,
  };
}

describe('createElementsBatch', () => {
  it('stores every element in one patch, keeping supplied ids and filling the defaults', ({ repo }) => {
    const itemId = createItem(repo, 'presentation', 'Deck');
    const slideId = repo.getSnapshot().slides.find((slide) => slide.presentationId === itemId)!.id;

    const patch = repo.createElementsBatch([
      shape(slideId, { id: 'kept-id', rotation: 45, opacity: 0.5, zIndex: 7, layer: 'content' }),
      shape(slideId, { x: 99 }),
    ]);

    const created = patch.upserts.slideElements ?? [];
    expect(created).toHaveLength(2);
    expect(created.find((element) => element.id === 'kept-id')).toMatchObject({ rotation: 45, opacity: 0.5, zIndex: 7, layer: 'content' });
    const defaulted = created.find((element) => element.id !== 'kept-id')!;
    expect(defaulted).toMatchObject({ slideId, x: 99, y: 20, width: 300, height: 200, rotation: 0, opacity: 1, zIndex: 0, layer: 'background' });
    expect(defaulted.id).toBeTruthy();
    const stored = repo.getSnapshot().slideElements.filter((element) => element.slideId === slideId).map((element) => element.id);
    expect(stored).toEqual(expect.arrayContaining(created.map((element) => element.id)));
  });

  it('returns an empty patch for an empty batch', ({ repo }) => {
    expect(repo.createElementsBatch([]).upserts).toEqual({});
  });

  it('stores nothing when one element of the batch is rejected', ({ repo }) => {
    const itemId = createItem(repo, 'presentation', 'Deck');
    const slideId = repo.getSnapshot().slides.find((slide) => slide.presentationId === itemId)!.id;
    const before = repo.getSnapshot().slideElements;

    expect(() => repo.createElementsBatch([shape(slideId, { id: 'twice' }), shape(slideId, { id: 'twice' })])).toThrow(/UNIQUE/);

    expect(repo.getSnapshot().slideElements).toEqual(before);
  });
});

describe('createSlide', () => {
  it('starts an unthemed lyric slide with one editable verse, after the existing slides', ({ repo }) => {
    const lyricId = createItem(repo, 'lyric', 'Song');
    const before = repo.getSnapshot().slides.filter((slide) => slide.lyricId === lyricId);

    const patch = repo.createSlide({ lyricId });

    expect(patch.upserts.slides).toHaveLength(1);
    const slide = patch.upserts.slides![0]!;
    expect(slide).toMatchObject({ lyricId, presentationId: null, background: null });
    expect(slide.order).toBe(Math.max(-1, ...before.map((entry) => entry.order)) + 1);
    expect(patch.upserts.slideElements).toEqual([
      expect.objectContaining({
        slideId: slide.id, type: 'text', layer: 'content', x: 180, y: 860, width: 1560, height: 170, zIndex: 20,
        payload: expect.objectContaining({ text: 'Verse line one\nVerse line two', fontSize: 72, alignment: 'center', verticalAlign: 'middle' }),
      }),
    ]);
  });

  it('starts an unthemed presentation slide empty', ({ repo }) => {
    const presentationId = createItem(repo, 'presentation', 'Deck');
    const patch = repo.createSlide({ presentationId });
    expect(patch.upserts.slides).toHaveLength(1);
    expect(patch.upserts.slideElements ?? []).toEqual([]);
  });
});
