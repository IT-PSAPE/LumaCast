import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRepository, type CastRepository } from '@lumacast/persistence-sqlite';
import { readDeckBundleArchive, writeDeckBundleArchive } from '../../../apps/cast/main/deck-bundle-archive';

const noChoices = { decisions: [], connections: [] };

async function withProjects(test: (source: CastRepository, target: CastRepository, file: string) => Promise<void>) {
  const source = createTestRepository({ seed: false });
  const target = createTestRepository({ seed: false });
  try {
    await test(source.repository, target.repository, path.join(source.paths.root, 'deck.cst'));
  } finally {
    source.close();
    target.close();
    source.cleanup();
    target.cleanup();
  }
}

describe('Cast deck files', () => {
  it('exports selected slides and imports them into another project', async () => {
    await withProjects(async (source, target, file) => {
      const { itemId, patch } = source.createItem({ type: 'presentation', title: 'Opening' });
      const firstSlideId = patch.upserts.slides![0]!.id;
      source.updateSlideNotes({ slideId: firstSlideId, notes: 'Speaker notes' });
      source.createSlide({ presentationId: itemId, width: 1280, height: 720 });
      source.createItem({ type: 'lyric', title: 'Not selected' });

      await writeDeckBundleArchive(file, source.exportBundle({ itemIds: [itemId] }));
      const bundle = await readDeckBundleArchive(file);
      expect(target.inspectImportBundle(bundle)).toMatchObject({ contentCount: 1, conflicts: [], connections: [] });
      const { snapshot, pending } = target.finalizeImportBundle(bundle, noChoices);
      expect(pending).toEqual([]);
      const imported = snapshot.presentations[0]!;
      expect(imported).toMatchObject({ title: 'Opening' });
      expect(imported.id).not.toBe(itemId);
      expect(snapshot.lyrics).toHaveLength(0);
      expect(snapshot.slides.filter((slide) => slide.presentationId === imported.id)).toMatchObject([
        { notes: 'Speaker notes' }, { width: 1280, height: 720 },
      ]);
    });
  });

  it('rejects a corrupted archive before importing anything', async () => {
    await withProjects(async (source, target, file) => {
      const { itemId } = source.createItem({ type: 'presentation', title: 'Opening' });
      await writeDeckBundleArchive(file, source.exportBundle({ itemIds: [itemId] }));
      const archive = await readFile(file);
      const titleOffset = archive.indexOf('Opening');
      expect(titleOffset).toBeGreaterThanOrEqual(0);
      archive[titleOffset] = 'X'.charCodeAt(0);
      await writeFile(file, archive);

      await expect((async () => target.finalizeImportBundle(await readDeckBundleArchive(file), noChoices))())
        .rejects.toThrow('Invalid bundle archive.');
      expect(target.getSnapshot().presentations).toHaveLength(0);
    });
  });
});
