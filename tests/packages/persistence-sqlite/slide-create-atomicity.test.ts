import { describe, expect, it } from 'vitest';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { repositoryDatabase } from '../../../packages/persistence-sqlite/src/test-support';

describe('slide creation', () => {
  it.each(['themed presentation', 'themed lyric', 'unthemed lyric'] as const)(
    'rolls back the slide and its elements when %s element insertion fails',
    (scenario) => {
      const handle = createTestRepository({ seed: false });
      const { repository } = handle;
      const db = repositoryDatabase(repository);
      try {
        const type = scenario === 'themed presentation' ? 'presentation' : 'lyric';
        let themeId: string | undefined;
        if (scenario !== 'unthemed lyric') {
          const theme = repository.createTheme({ name: 'Theme', themeType: type });
          const row = (type === 'presentation' ? theme.upserts.presentationThemes : theme.upserts.lyricThemes)![0]!;
          const first = row.elements[0]!;
          repository.updateTheme({ id: row.id, themeType: type, elements: [first, { ...first, id: 'second-element' }] });
          themeId = row.id;
        }
        const { itemId } = repository.createItem({ type, title: 'Item', themeId });
        const input = type === 'presentation' ? { presentationId: itemId } : { lyricId: itemId };
        const before = repository.getSnapshot();
        const backup = repository.exportProjectBackup();
        // For themed slides, fail after one element has already been inserted.
        const condition = scenario === 'unthemed lyric' ? '1' : '(SELECT COUNT(*) FROM slide_elements WHERE slide_id = NEW.slide_id) >= 1';
        db.exec(`CREATE TRIGGER reject_slide_element BEFORE INSERT ON slide_elements WHEN ${condition} BEGIN SELECT RAISE(ABORT, 'blocked element'); END`);
        expect(() => repository.createSlide(input)).toThrow('blocked element');
        expect(repository.getSnapshot()).toEqual(before);
        expect(repository.exportProjectBackup()).toEqual(backup);

        db.exec('DROP TRIGGER reject_slide_element');
        const patch = repository.createSlide(input);
        expect(patch.upserts.slides).toHaveLength(1);
        expect(patch.upserts.slideElements).toHaveLength(scenario === 'unthemed lyric' ? 1 : 2);
        expect(repository.getSnapshot().slides).toHaveLength(before.slides.length + 1);
      } finally {
        handle.close();
        handle.cleanup();
      }
    },
  );
});
