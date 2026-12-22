import { describe, expect, it, vi } from 'vitest';
import { resolveLinkedSlideElements, type SlideElement } from '@lumacast/composition';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { decodeLyricSaveInput, LYRIC_SAVE_CONFLICT_MESSAGE, lyricSaveRevision } from '@lumacast/protocol';

// Real file operations on Windows runners can exceed Vitest's five-second default.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 });

describe('lyric save revisions', () => {
  it('rejects stale saves before removing newly added slides or overwriting changed elements', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const { itemId } = repository.saveLyric({ title: 'Song', themeId: null, blankSlideMode: 'none', slides: [{ text: 'First' }, { text: 'Second' }] });
      function read() {
        const snapshot = repository.getSnapshot();
        const lyric = snapshot.lyrics.find((row) => row.id === itemId)!;
        const slides = snapshot.slides.filter((row) => row.lyricId === itemId);
        const elements = new Map<string, SlideElement[]>();
        for (const element of snapshot.slideElements) {
          elements.set(element.slideId, [...(elements.get(element.slideId) ?? []), element]);
        }
        return { slides, elements, revision: lyricSaveRevision(lyric, slides, elements) };
      }
      const opening = read();
      const input = {
        lyricId: itemId, title: 'Song', themeId: null, blankSlideMode: 'none' as const,
        expectedRevision: opening.revision, slides: opening.slides.map((slide) => ({ id: slide.id })),
      };
      expect(() => repository.saveLyric(input)).not.toThrow();
      repository.createSlide({ lyricId: itemId });
      const afterInsert = repository.getSnapshot();
      expect(() => repository.saveLyric(input)).toThrow(LYRIC_SAVE_CONFLICT_MESSAGE);
      expect(repository.getSnapshot()).toEqual(afterInsert);

      const refreshed = read();
      const element = refreshed.elements.get(refreshed.slides[0]!.id)![0]!;
      repository.updateElement({ id: element.id, payload: { ...element.payload, text: 'Edited elsewhere' } });
      const afterEdit = repository.getSnapshot();
      expect(() => repository.saveLyric({ ...input, expectedRevision: refreshed.revision })).toThrow(LYRIC_SAVE_CONFLICT_MESSAGE);
      expect(repository.getSnapshot()).toEqual(afterEdit);

      const beforeNotes = read();
      repository.updateSlideNotes({ slideId: beforeNotes.slides[0]!.id, notes: 'Speaker notes' });
      const afterNotes = repository.getSnapshot();
      expect(() => repository.saveLyric({ ...input, expectedRevision: beforeNotes.revision })).toThrow(LYRIC_SAVE_CONFLICT_MESSAGE);
      expect(repository.getSnapshot()).toEqual(afterNotes);

      repository.deleteLyric(itemId);
      const afterDelete = repository.getSnapshot();
      expect(() => repository.saveLyric(input)).toThrow(LYRIC_SAVE_CONFLICT_MESSAGE);
      expect(repository.getSnapshot()).toEqual(afterDelete);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('ignores media path masking while detecting style changes', () => {
    const handle = createTestRepository({ seed: false });
    try {
      const { itemId } = handle.repository.saveLyric({ title: 'Song', themeId: null, blankSlideMode: 'none', slides: [{ text: 'First' }] });
      const snapshot = handle.repository.getSnapshot();
      const lyric = snapshot.lyrics.find((row) => row.id === itemId)!;
      const slide = snapshot.slides.find((row) => row.lyricId === itemId)!;
      const original = snapshot.slideElements.find((row) => row.slideId === slide.id)!;
      const image: SlideElement = { ...original, type: 'image', payload: { src: '/private/image.png' } };
      const revision = (element: SlideElement) => lyricSaveRevision(lyric, [slide], new Map([[slide.id, [element]]]));
      expect(revision({ ...image, payload: { src: 'cast-media://m123' } })).toBe(revision(image));
      expect(revision({ ...image, opacity: 0.5 })).not.toBe(revision(image));
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('rejects an old text target after its theme element was replaced without syncing slides', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const theme = repository.createTheme({ name: 'Theme', themeType: 'lyric' }).upserts.lyricThemes![0]!;
      const { itemId } = repository.saveLyric({
        title: 'Song', themeId: theme.id, blankSlideMode: 'none', slides: [{ text: 'First' }, { text: 'Second' }],
      });
      const opening = repository.getSnapshot();
      const lyric = opening.lyrics.find((row) => row.id === itemId)!;
      const slides = opening.slides.filter((row) => row.lyricId === itemId);
      const elements = new Map<string, SlideElement[]>();
      for (const element of opening.slideElements) {
        elements.set(element.slideId, [...(elements.get(element.slideId) ?? []), element]);
      }
      const first = slides[0]!;
      const oldText = resolveLinkedSlideElements(theme, first.id, elements.get(first.id) ?? []).find((element) => element.type === 'text')!;
      const revision = lyricSaveRevision(lyric, slides, elements);
      repository.updateTheme({ id: theme.id, themeType: 'lyric', elements: [{ ...theme.elements[0]!, id: 'replacement-theme-text' }] });

      const beforeSave = repository.getSnapshot();
      const updatedTheme = beforeSave.lyricThemes.find((row) => row.id === theme.id)!;
      const resolved = resolveLinkedSlideElements(updatedTheme, first.id, elements.get(first.id) ?? []);
      expect(resolved.map((element) => element.id)).not.toContain(oldText.id);
      expect(lyricSaveRevision(beforeSave.lyrics.find((row) => row.id === itemId)!, slides, elements)).toBe(revision);
      // A changed title and omitted second slide must roll back with the stale text edit.
      expect(() => repository.saveLyric({
        lyricId: itemId, expectedRevision: revision, title: 'Changed', themeId: theme.id, blankSlideMode: 'none',
        slides: [{ id: first.id, text: 'Edited', textElementId: oldText.id }],
      })).toThrow(LYRIC_SAVE_CONFLICT_MESSAGE);
      expect(repository.getSnapshot()).toEqual(beforeSave);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('requires a revision for edits at the IPC boundary', () => {
    const context = { boundary: 'ipc', operation: 'saveLyric', path: '' };
    const input = { lyricId: 'song', title: 'Song', themeId: null, blankSlideMode: 'none', slides: [{ id: 'slide' }] };
    expect(() => decodeLyricSaveInput(input, context)).toThrow(/expectedRevision/);
    expect(decodeLyricSaveInput({ ...input, expectedRevision: 'revision' }, context)).toMatchObject({ expectedRevision: 'revision' });
    expect(() => decodeLyricSaveInput({ ...input, lyricId: undefined, slides: [{ text: 'New' }] }, context)).not.toThrow();
  });
});
