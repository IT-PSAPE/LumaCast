import { describe, expect, it } from 'vitest';
import { resolveLinkedSlideElements } from '@lumacast/composition';
import { createTestRepository } from '@lumacast/persistence-sqlite';

describe('theme provenance in project backups', () => {
  it.each(['presentation', 'lyric'] as const)('round-trips a %s with an unsynced deleted theme element', (type) => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const theme = repository.createTheme({ name: 'Theme', themeType: type });
      const initialTheme = (type === 'presentation' ? theme.upserts.presentationThemes : theme.upserts.lyricThemes)![0]!;
      const first = initialTheme.elements[0]!;
      repository.updateTheme({
        id: initialTheme.id, themeType: type,
        elements: [first, { ...first, id: 'second-theme-element' }],
      });
      const { itemId } = repository.createItem({ type, title: 'Item', themeId: initialTheme.id });
      const snapshot = repository.getSnapshot();
      const slide = snapshot.slides.find((row) => row.presentationId === itemId || row.lyricId === itemId)!;
      const elements = snapshot.slideElements.filter((row) => row.slideId === slide.id);
      const authored = elements.find((row) => row.sourceThemeElementId === first.id)!;
      const stale = elements.find((row) => row.sourceThemeElementId === 'second-theme-element')!;
      repository.updateElement({ id: authored.id, payload: { ...authored.payload, text: 'Authored text' } });
      repository.createElement({
        id: 'local-element', slideId: slide.id, type: 'text', x: 0, y: 0, width: 100, height: 100,
        payload: { ...first.payload, text: 'Local text' },
      });
      repository.updateTheme({ id: initialTheme.id, themeType: type, elements: [first] });

      const backup = repository.exportProjectBackup();
      expect(backup.tables.slide_elements.find((row) => row.id === stale.id)?.source_theme_element_id).toBe('second-theme-element');
      repository.restoreProjectBackup(backup);
      expect(repository.exportProjectBackup()).toEqual(backup);

      const restored = repository.getSnapshot();
      const restoredTheme = (type === 'presentation' ? restored.presentationThemes : restored.lyricThemes)[0]!;
      const restoredElements = restored.slideElements.filter((row) => row.slideId === slide.id);
      const resolved = resolveLinkedSlideElements(restoredTheme, slide.id, restoredElements);
      expect(resolved.map((row) => row.id)).toEqual([authored.id, 'local-element']);
      expect(resolved.map((row) => row.payload)).toEqual([
        expect.objectContaining({ text: 'Authored text' }), expect.objectContaining({ text: 'Local text' }),
      ]);

      repository.syncThemeToLinkedItems(initialTheme.id, type);
      const synced = repository.getSnapshot().slideElements.filter((row) => row.slideId === slide.id);
      expect(synced.map((row) => row.id)).not.toContain(stale.id);
      expect(synced.find((row) => row.id === authored.id)?.payload).toMatchObject({ text: 'Authored text' });
      expect(synced.find((row) => row.id === 'local-element')?.payload).toMatchObject({ text: 'Local text' });
      expect(() => repository.restoreProjectBackup(repository.exportProjectBackup())).not.toThrow();
    } finally {
      handle.close();
      handle.cleanup();
    }
  }, 20_000);

  it('still rejects missing references outside linked item provenance', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const { itemId } = repository.createItem({ type: 'presentation', title: 'Unlinked' });
      const original = repository.exportProjectBackup();
      const slide = original.tables.slides.find((row) => row.presentation_id === itemId)!;
      const element = original.tables.slide_elements.find((row) => row.slide_id === slide.id)!;
      const missingSource = structuredClone(original);
      missingSource.tables.slide_elements.find((row) => row.id === element.id)!.source_theme_element_id = 'missing-source';
      expect(() => repository.restoreProjectBackup(missingSource)).toThrow(/source_theme_element_id.*missing-source/);
      const missingSlide = structuredClone(original);
      missingSlide.tables.slide_elements.find((row) => row.id === element.id)!.slide_id = 'missing-slide';
      expect(() => repository.restoreProjectBackup(missingSlide)).toThrow(/slide_id.*missing-slide/);
      const missingTheme = structuredClone(original);
      missingTheme.tables.presentations[0]!.theme_id = 'missing-theme';
      expect(() => repository.restoreProjectBackup(missingTheme)).toThrow(/theme_id.*missing-theme/);
      expect(repository.exportProjectBackup()).toEqual(original);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });
});
