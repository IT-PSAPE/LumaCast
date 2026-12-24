import { describe, expect, it } from 'vitest';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { repositoryDatabase } from '../../../packages/persistence-sqlite/src/test-support';

describe('item deletion', () => {
  it.each(['presentation', 'lyric'] as const)('rolls back playlist changes when %s deletion fails', (type) => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    const db = repositoryDatabase(repository);
    const table = type === 'presentation' ? 'presentations' : 'lyrics';
    try {
      const { itemId } = repository.createItem({ type, title: 'Delete' });
      const { itemId: keptId } = repository.createItem({ type, title: 'Keep' });
      const playlist = repository.createPlaylist('First').upserts.playlists![0]!;
      const otherPlaylist = repository.createPlaylist('Second').upserts.playlists![0]!;
      repository.addItemToPlaylist(playlist.id, { type, id: itemId });
      repository.addItemToPlaylist(playlist.id, { type, id: keptId });
      repository.addItemToPlaylist(otherPlaylist.id, { type, id: itemId });
      const before = repository.getSnapshot();
      db.exec(`CREATE TRIGGER reject_item_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'blocked deletion'); END`);
      const remove = () => type === 'presentation' ? repository.deletePresentation(itemId) : repository.deleteLyric(itemId);
      expect(remove).toThrow('blocked deletion');
      expect(repository.getSnapshot()).toEqual(before);

      db.exec('DROP TRIGGER reject_item_delete');
      const patch = remove();
      const after = repository.getSnapshot();
      expect((type === 'presentation' ? after.presentations : after.lyrics).map((row) => row.id)).toEqual([keptId]);
      expect(after.playlistEntries).toHaveLength(1);
      expect(after.playlistEntries[0]).toMatchObject({ playlistId: playlist.id, order: 0 });
      expect(patch.deletes.playlistEntries).toHaveLength(2);
      expect(patch.upserts.playlistEntries?.[0]?.order).toBe(0);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it.each(['presentation', 'lyric'] as const)('deleting or copying one %s only moves the ones after it', (type) => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    const table = type === 'presentation' ? 'presentations' : 'lyrics';
    try {
      const ids = ['a', 'b', 'c', 'd'].map((title) => repository.createItem({ type, title }).itemId);
      // Moving up or down in the list is not an edit, so "modified" stays what it was.
      repositoryDatabase(repository).exec(`UPDATE ${table} SET updated_at = '2020-01-01T00:00:00.000Z'`);
      const listed = () => [...repository.getSnapshot()[table]].sort((left, right) => left.order - right.order);
      const { itemId: copyId, patch: copied } = repository.duplicateItem({ type, id: ids[1]! });
      expect(new Set(copied.upserts[table]!.map((row) => row.id))).toEqual(new Set([copyId, ids[2], ids[3]]));
      expect(listed().map((row) => row.id)).toEqual([ids[0], ids[1], copyId, ids[2], ids[3]]);

      const remove = (id: string) => type === 'presentation' ? repository.deletePresentation(id) : repository.deleteLyric(id);
      expect(remove(ids[1]!).upserts[table]!.map((row) => [row.id, row.order])).toEqual([[copyId, 1], [ids[2], 2], [ids[3], 3]]);
      expect(remove(ids[3]!).upserts[table] ?? []).toEqual([]);
      expect(listed().map((row) => [row.id, row.order])).toEqual([[ids[0], 0], [copyId, 1], [ids[2], 2]]);
      expect(listed().filter((row) => row.id !== copyId).map((row) => row.updatedAt)).toEqual(Array(2).fill('2020-01-01T00:00:00.000Z'));
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('deleting one theme only moves the ones after it', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const ids = ['a', 'b', 'c'].map((name) => repository.createTheme({ themeType: 'lyric', name } as never).upserts.lyricThemes![0]!.id);
      repositoryDatabase(repository).exec("UPDATE lyric_themes SET updated_at = '2020-01-01T00:00:00.000Z'");
      expect(repository.deleteTheme(ids[1]!, 'lyric').upserts.lyricThemes!.map((row) => [row.id, row.order, row.updatedAt])).toEqual([[ids[2], 1, '2020-01-01T00:00:00.000Z']]);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });
});
