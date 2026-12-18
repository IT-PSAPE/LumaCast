import { describe, expect } from 'vitest';
import type { CastRepository } from '../../../../packages/persistence-sqlite/src/store';
import type { Id } from '@lumacast/kernel';
import type { ItemType } from '@lumacast/composition';
import { repositoryTest } from './repository-test';
import { createItem, createPlaylist } from './repository-helpers';

const it = repositoryTest({ seed: false });

// #219 item-model refactor (decision D5): playlist groups are destroyed, but
// the ordering invariants they used to guard still apply to the flat row
// model — every playlist's rows are densely ordered 0..n-1, playlist-level
// ordering guards distinguish a genuine no-op from a failed lookup, and
// deleting a playlist must cascade its rows rather than orphaning them.
// This file also pins createSeparator/renameSeparator/setSeparatorColor's
// existence guards, including the kind-discrimination guard: an item-entry
// row id must never satisfy a separator-only mutation.

function playlistOrders(repo: CastRepository): Array<{ id: Id; order: number }> {
  return repo.getSnapshot().playlists.map((p) => ({ id: p.id, order: p.order }));
}

function rowOrdersFor(repo: CastRepository, playlistId: Id): number[] {
  return repo
    .getSnapshot()
    .playlistEntries.filter((row) => row.playlistId === playlistId)
    .map((row) => row.order)
    .sort((a, b) => a - b);
}

function addItemRow(repo: CastRepository, playlistId: Id, type: ItemType, title: string): Id {
  const itemId = createItem(repo, type, title);
  repo.addItemToPlaylist(playlistId, { type, id: itemId });
  return itemId;
}

describe('CastRepository.createSeparator', () => {
  it('throws for an unresolvable playlist id and creates nothing', ({ repo }) => {
    expect(() => repo.createSeparator('no-such-playlist', 'Opening'))
      .toThrow(/Playlist not found: no-such-playlist/);
    expect(repo.getSnapshot().playlistEntries).toHaveLength(0);
  });

  it('creates a separator row appended at the end of the playlist', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    addItemRow(repo, playlistId, 'presentation', 'Deck');

    const patch = repo.createSeparator(playlistId, 'Opening');

    const separator = patch.upserts.playlistEntries?.[0];
    expect(separator?.kind).toBe('separator');
    if (separator?.kind === 'separator') {
      expect(separator.label).toBe('Opening');
      expect(separator.colorKey).toBeNull();
      expect(separator.order).toBe(1);
    }
  });
});

describe('CastRepository.renameSeparator', () => {
  it('throws for an unresolvable row id', ({ repo }) => {
    expect(() => repo.renameSeparator('no-such-row', 'Renamed'))
      .toThrow(/Separator not found: no-such-row/);
  });

  it('throws when given an item-entry row id (kind discrimination — an item row is not a separator)', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = addItemRow(repo, playlistId, 'presentation', 'Deck');
    const itemRowId = repo.getSnapshot().playlistEntries.find((row) => row.kind === 'item' && row.reference.itemId === presentationId)!.id;

    expect(() => repo.renameSeparator(itemRowId, 'Renamed'))
      .toThrow(new RegExp(`Separator not found: ${itemRowId}`));
  });

  it('renames an existing separator without throwing', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const separatorId = repo.createSeparator(playlistId, 'Opening').upserts.playlistEntries![0].id;

    const patch = repo.renameSeparator(separatorId, 'Renamed');

    const separator = patch.upserts.playlistEntries?.[0];
    expect(separator?.kind).toBe('separator');
    if (separator?.kind === 'separator') expect(separator.label).toBe('Renamed');
  });
});

describe('CastRepository.setSeparatorColor', () => {
  it('throws for an unresolvable row id', ({ repo }) => {
    expect(() => repo.setSeparatorColor('no-such-row', 'red'))
      .toThrow(/Separator not found: no-such-row/);
  });

  it('throws when given an item-entry row id', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = addItemRow(repo, playlistId, 'presentation', 'Deck');
    const itemRowId = repo.getSnapshot().playlistEntries.find((row) => row.kind === 'item' && row.reference.itemId === presentationId)!.id;

    expect(() => repo.setSeparatorColor(itemRowId, 'red'))
      .toThrow(new RegExp(`Separator not found: ${itemRowId}`));
  });

  it('sets an existing separator\'s color without throwing, and clears it back to null', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const separatorId = repo.createSeparator(playlistId, 'Opening').upserts.playlistEntries![0].id;

    const patch = repo.setSeparatorColor(separatorId, 'blue');
    const separator = patch.upserts.playlistEntries?.[0];
    expect(separator?.kind).toBe('separator');
    if (separator?.kind === 'separator') expect(separator.colorKey).toBe('blue');

    const cleared = repo.setSeparatorColor(separatorId, null);
    const clearedSeparator = cleared.upserts.playlistEntries?.[0];
    if (clearedSeparator?.kind === 'separator') expect(clearedSeparator.colorKey).toBeNull();
  });
});

describe('CastRepository.setPlaylistIcon', () => {
  it('throws for an unresolvable playlist id', ({ repo }) => {
    expect(() => repo.setPlaylistIcon('no-such-playlist', 'church')).toThrow(/Playlist not found: no-such-playlist/);
  });

  it('starts with no icon, sets one, persists it in the snapshot, and clears it back to null', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    expect(repo.getSnapshot().playlists.find((p) => p.id === playlistId)?.icon).toBeNull();

    const patch = repo.setPlaylistIcon(playlistId, 'hands-praying');
    expect(patch.upserts.playlists?.[0]).toMatchObject({ id: playlistId, name: 'Service', icon: 'hands-praying' });
    expect(repo.getSnapshot().playlists.find((p) => p.id === playlistId)?.icon).toBe('hands-praying');

    const cleared = repo.setPlaylistIcon(playlistId, null);
    expect(cleared.upserts.playlists?.[0]?.icon).toBeNull();
    expect(repo.getSnapshot().playlists.find((p) => p.id === playlistId)?.icon).toBeNull();
  });

  it('survives a snapshot restore and a project-backup export/restore round trip', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    repo.setPlaylistIcon(playlistId, 'church');

    repo.restoreFromSnapshot(repo.getSnapshot());
    expect(repo.getSnapshot().playlists.find((p) => p.id === playlistId)?.icon).toBe('church');

    const backup = repo.exportProjectBackup();
    expect(backup.tables.playlists.find((row) => row.id === playlistId)?.icon).toBe('church');
    repo.restoreProjectBackup(backup);
    expect(repo.getSnapshot().playlists.find((p) => p.id === playlistId)?.icon).toBe('church');
  });
});

describe('CastRepository.movePlaylist', () => {
  it('throws for an unresolvable playlist id', ({ repo }) => {
    // movePlaylist shares its lookup with the per-type item reorder ops
    // (moveItemOrder is generic over the table name), so the message
    // names the table rather than the domain word "Playlist".
    expect(() => repo.movePlaylist('no-such-playlist', 'up'))
      .toThrow(/Row not found in playlists: no-such-playlist/);
  });

  it('is a genuine no-op when the first playlist is asked to move up', ({ repo }) => {
    createPlaylist(repo, 'A');
    createPlaylist(repo, 'B');
    const before = playlistOrders(repo);

    const patch = repo.movePlaylist(before[0].id, 'up');

    expect(patch.upserts.playlists).toBeUndefined();
    expect(playlistOrders(repo)).toEqual(before);
  });

  it('is a genuine no-op when the last playlist is asked to move down', ({ repo }) => {
    createPlaylist(repo, 'A');
    createPlaylist(repo, 'B');
    const before = playlistOrders(repo);

    const patch = repo.movePlaylist(before[1].id, 'down');

    expect(patch.upserts.playlists).toBeUndefined();
    expect(playlistOrders(repo)).toEqual(before);
  });

  it('still swaps two playlists when moved toward each other', ({ repo }) => {
    createPlaylist(repo, 'A');
    createPlaylist(repo, 'B');
    const before = playlistOrders(repo);

    repo.movePlaylist(before[1].id, 'up');

    const after = playlistOrders(repo);
    expect(after.find((p) => p.id === before[1].id)?.order).toBe(before[0].order);
    expect(after.find((p) => p.id === before[0].id)?.order).toBe(before[1].order);
  });
});

describe('CastRepository.setPlaylistOrder', () => {
  it('throws for an unresolvable playlist id', ({ repo }) => {
    expect(() => repo.setPlaylistOrder('no-such-playlist', 0))
      .toThrow(/Playlist not found: no-such-playlist/);
  });

  it('is a genuine no-op when the playlist already sits at the requested position', ({ repo }) => {
    createPlaylist(repo, 'A');
    createPlaylist(repo, 'B');
    const before = playlistOrders(repo);

    const patch = repo.setPlaylistOrder(before[0].id, 0);

    expect(patch.upserts.playlists).toBeUndefined();
    expect(playlistOrders(repo)).toEqual(before);
  });

  it('reorders an existing playlist to a new position without throwing', ({ repo }) => {
    createPlaylist(repo, 'A');
    createPlaylist(repo, 'B');
    const before = playlistOrders(repo);

    repo.setPlaylistOrder(before[0].id, 1);

    const after = playlistOrders(repo);
    expect(after.find((p) => p.id === before[0].id)?.order).toBe(1);
    expect(after.find((p) => p.id === before[1].id)?.order).toBe(0);
  });
});

describe('CastRepository.deletePlaylist cascades its rows', () => {
  it('removes the playlist and every one of its rows (item entries and separators)', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Deck');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });
    repo.createSeparator(playlistId, 'Opening');
    const rowIdsBefore = repo
      .getSnapshot()
      .playlistEntries.filter((row) => row.playlistId === playlistId)
      .map((row) => row.id);
    expect(rowIdsBefore).toHaveLength(2);

    const patch = repo.deletePlaylist(playlistId);

    expect(patch.deletes.playlists).toEqual([playlistId]);
    // The cascade must be visible in the patch itself: undo/redo consumers
    // mirror patches without re-reading the snapshot.
    expect([...(patch.deletes.playlistEntries ?? [])].sort()).toEqual([...rowIdsBefore].sort());
    expect(repo.getSnapshot().playlists.some((p) => p.id === playlistId)).toBe(false);
    // Cascade: no orphaned rows survive pointing at the deleted playlist.
    expect(repo.getSnapshot().playlistEntries.some((row) => row.playlistId === playlistId)).toBe(false);
    // The underlying Presentation is untouched by deleting the playlist that referenced it.
    expect(repo.getSnapshot().presentations.some((presentation) => presentation.id === presentationId)).toBe(true);
  });

  it('leaves a second playlist and its rows completely untouched', ({ repo }) => {
    const playlistAId = createPlaylist(repo, 'Service A');
    const playlistBId = createPlaylist(repo, 'Service B');
    addItemRow(repo, playlistBId, 'presentation', 'Deck');
    const beforeBRows = rowOrdersFor(repo, playlistBId);

    repo.deletePlaylist(playlistAId);

    expect(repo.getSnapshot().playlists.some((p) => p.id === playlistBId)).toBe(true);
    expect(rowOrdersFor(repo, playlistBId)).toEqual(beforeBRows);
  });
});

describe('per-playlist dense order invariants', () => {
  it('stays dense (0..n-1, no gaps or duplicates) through a sequence of adds, a removal, and a move', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    addItemRow(repo, playlistId, 'presentation', 'A');
    const bId = addItemRow(repo, playlistId, 'presentation', 'B');
    addItemRow(repo, playlistId, 'presentation', 'C');
    repo.createSeparator(playlistId, 'Midpoint');
    addItemRow(repo, playlistId, 'presentation', 'D');

    const rowBEntryId = repo.getSnapshot().playlistEntries.find((row) => row.kind === 'item' && row.reference.itemId === bId)!.id;
    repo.removePlaylistRow(rowBEntryId);
    repo.movePlaylistRow(repo.getSnapshot().playlistEntries.filter((r) => r.playlistId === playlistId)[0].id, 2);

    const orders = rowOrdersFor(repo, playlistId);
    expect(orders).toEqual([0, 1, 2, 3]);
  });

  it('is scoped per playlist — one playlist\'s order sequence never affects another\'s', ({ repo }) => {
    const playlistAId = createPlaylist(repo, 'Service A');
    const playlistBId = createPlaylist(repo, 'Service B');
    addItemRow(repo, playlistAId, 'presentation', 'A1');
    addItemRow(repo, playlistAId, 'presentation', 'A2');
    addItemRow(repo, playlistBId, 'presentation', 'B1');

    expect(rowOrdersFor(repo, playlistAId)).toEqual([0, 1]);
    expect(rowOrdersFor(repo, playlistBId)).toEqual([0]);
  });
});

describe('playlist mutation patch shapes', () => {
  it('never carries a libraryBundles key or a replace key on playlist-touching patches', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Deck');
    const patches = [
      repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId }),
      repo.createSeparator(playlistId, 'Opening'),
      repo.renamePlaylist(playlistId, 'Renamed'),
    ];

    for (const patch of patches) {
      expect(Object.prototype.hasOwnProperty.call(patch.upserts, 'libraryBundles')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(patch.deletes, 'libraryBundles')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(patch, 'replace')).toBe(false);
      // Ordinary upsert semantics only: playlists/playlistEntries keys, when
      // present, are plain arrays — never a full-replacement marker object.
      if (patch.upserts.playlists) expect(Array.isArray(patch.upserts.playlists)).toBe(true);
      if (patch.upserts.playlistEntries) expect(Array.isArray(patch.upserts.playlistEntries)).toBe(true);
    }
  });
});
