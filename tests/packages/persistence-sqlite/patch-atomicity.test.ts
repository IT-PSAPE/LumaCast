import { expect, it, vi } from 'vitest';
import { createTestRepository } from '@lumacast/persistence-sqlite';

it('does not keep a patch whose rows cannot be read back', () => {
  const { repository, close, cleanup } = createTestRepository({ seed: false });
  try {
    const playlist = repository.createPlaylist('Songs').upserts.playlists![0]!;
    const patch = { version: 0, upserts: { playlists: [{ ...playlist, name: 'Hymns' }] }, deletes: {} };
    const read = vi.spyOn(repository as unknown as { buildPatch(): unknown }, 'buildPatch').mockImplementationOnce(() => { throw new Error('unreadable'); });
    expect(() => repository.applyPatch(patch)).toThrow('unreadable');
    expect(read).toHaveBeenCalledOnce();
    expect(repository.getSnapshot().playlists).toEqual([playlist]);

    expect(repository.applyPatch(patch).upserts.playlists).toMatchObject([{ id: playlist.id, name: 'Hymns' }]);
    expect(repository.getSnapshot().playlists[0]!.name).toBe('Hymns');
  } finally {
    close();
    cleanup();
  }
});
