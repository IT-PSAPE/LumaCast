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
});
