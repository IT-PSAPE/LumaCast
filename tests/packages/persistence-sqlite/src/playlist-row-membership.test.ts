import { describe, expect } from 'vitest';
import type { CastRepository } from '../../../../packages/persistence-sqlite/src/store';
import type { Id } from '@lumacast/kernel';
import type { PlaylistItemEntry, PlaylistRow } from '@lumacast/composition';
import { repositoryTest } from './repository-test';
import { createItem, createPlaylist } from './repository-helpers';

const it = repositoryTest();

// #219 item-model refactor (decision D5): playlist groups are gone. A
// playlist is a flat, ordered list of rows; attaching an EXISTING item to a
// playlist is `addItemToPlaylist(playlistId, itemRef, position?)` — the
// successor to `addDeckItemToGroup`. This file covers that method's
// existence guards, its append-at-end default, and its positioned-insert
// behavior, plus the kind-discrimination invariant: every row it produces is
// `kind: 'item'` with a `reference` that only ever resolved via a `kind`
// check, never a nullable-owner-column guess.

function rowsFor(repo: CastRepository, playlistId: Id): PlaylistRow[] {
  return repo
    .getSnapshot()
    .playlistEntries.filter((row) => row.playlistId === playlistId)
    .slice()
    .sort((a, b) => a.order - b.order);
}

function itemEntries(repo: CastRepository, playlistId: Id): PlaylistItemEntry[] {
  return rowsFor(repo, playlistId).filter((row): row is PlaylistItemEntry => row.kind === 'item');
}

describe('CastRepository.addItemToPlaylist', () => {
  it('throws for an unresolvable playlist id', ({ repo }) => {
    const presentationId = createItem(repo, 'presentation', 'Deck');
    expect(() => repo.addItemToPlaylist('no-such-playlist', { type: 'presentation', id: presentationId }))
      .toThrow(/Playlist not found: no-such-playlist/);
  });

  it('throws for an unresolvable item id and inserts nothing', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    expect(() => repo.addItemToPlaylist(playlistId, { type: 'presentation', id: 'no-such-item' }))
      .toThrow(/Item not found: presentation no-such-item/);
    expect(itemEntries(repo, playlistId)).toHaveLength(0);
  });

  it('throws when the ItemRef type does not match the id\'s actual table', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Slides');

    // A real id, but claimed under the wrong type — resolveItemOwnerRow
    // must reject the type mismatch rather than resolving by id alone.
    expect(() => repo.addItemToPlaylist(playlistId, { type: 'lyric', id: presentationId }))
      .toThrow(new RegExp(`Item not found: lyric ${presentationId}`));
    expect(itemEntries(repo, playlistId)).toHaveLength(0);
  });

  it('adds each item type with a correct, kind-discriminated reference', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Slides');
    const lyricId = createItem(repo, 'lyric', 'Song');

    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });
    repo.addItemToPlaylist(playlistId, { type: 'lyric', id: lyricId });

    const entries = itemEntries(repo, playlistId);
    expect(entries).toHaveLength(2);

    const presentationEntry = entries.find((e) => e.reference.itemId === presentationId)!;
    expect(presentationEntry.kind).toBe('item');
    expect(presentationEntry.reference).toEqual({ type: 'presentation', itemId: presentationId });
    expect(presentationEntry.presentationId).toBe(presentationId);
    expect(presentationEntry.lyricId).toBeNull();

    const lyricEntry = entries.find((e) => e.reference.itemId === lyricId)!;
    expect(lyricEntry.reference).toEqual({ type: 'lyric', itemId: lyricId });
    expect(lyricEntry.presentationId).toBeNull();
    expect(lyricEntry.lyricId).toBe(lyricId);
  });

  it('appends at the end (max order_index + 1) when position is omitted', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const existingA = createItem(repo, 'presentation', 'Existing A');
    const existingB = createItem(repo, 'lyric', 'Existing B');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: existingA });
    repo.addItemToPlaylist(playlistId, { type: 'lyric', id: existingB });

    const presentationId = createItem(repo, 'presentation', 'Deck');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });

    const entries = itemEntries(repo, playlistId);
    expect(entries.map((e) => e.reference.itemId)).toEqual([existingA, existingB, presentationId]);
    // Dense, gapless order — not just insertion-order tie-breaking.
    expect(entries.map((e) => e.order)).toEqual([0, 1, 2]);
  });

  it('inserts at an explicit position, shifting later rows down', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const firstId = createItem(repo, 'presentation', 'First');
    const secondId = createItem(repo, 'presentation', 'Second');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: firstId });
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: secondId });

    const insertedId = createItem(repo, 'presentation', 'Inserted');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: insertedId }, 1);

    const entries = itemEntries(repo, playlistId);
    expect(entries.map((e) => e.reference.itemId)).toEqual([firstId, insertedId, secondId]);
    expect(entries.map((e) => e.order)).toEqual([0, 1, 2]);
  });

  it('inserting at position 0 places the new row before every existing row', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const firstId = createItem(repo, 'presentation', 'First');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: firstId });

    const insertedId = createItem(repo, 'presentation', 'Inserted');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: insertedId }, 0);

    const entries = itemEntries(repo, playlistId);
    expect(entries.map((e) => e.reference.itemId)).toEqual([insertedId, firstId]);
  });

  it('allows the same item to be attached to a playlist twice, each row keeping its own identity', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Deck');

    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });

    const entries = itemEntries(repo, playlistId);
    expect(entries).toHaveLength(2);
    expect(entries[0].id).not.toBe(entries[1].id);
    expect(entries.every((e) => e.reference.itemId === presentationId)).toBe(true);
  });

  it('attaches the same item to two different playlists independently', ({ repo }) => {
    const playlistAId = createPlaylist(repo, 'Service A');
    const playlistBId = createPlaylist(repo, 'Service B');
    const presentationId = createItem(repo, 'presentation', 'Deck');

    repo.addItemToPlaylist(playlistAId, { type: 'presentation', id: presentationId });
    repo.addItemToPlaylist(playlistBId, { type: 'presentation', id: presentationId });

    expect(itemEntries(repo, playlistAId)).toHaveLength(1);
    expect(itemEntries(repo, playlistBId)).toHaveLength(1);
    expect(itemEntries(repo, playlistAId)[0].id).not.toBe(itemEntries(repo, playlistBId)[0].id);
  });

  it('returns a patch whose upserted playlistEntries reflect the whole playlist, with no libraryBundles/replace keys', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const presentationId = createItem(repo, 'presentation', 'Deck');

    const patch = repo.addItemToPlaylist(playlistId, { type: 'presentation', id: presentationId });

    expect(patch.upserts.playlistEntries).toBeDefined();
    expect(patch.upserts.playlistEntries!.length).toBeGreaterThan(0);
    expect(Object.prototype.hasOwnProperty.call(patch.upserts, 'libraryBundles')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(patch, 'replace')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(patch.deletes, 'libraryBundles')).toBe(false);
  });
});

describe('CastRepository.createItem with playlistId/position (successor to createDeckItemWithTheme + addDeckItemToGroup)', () => {
  it('creates a brand-new item already placed in the playlist at the given position', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const firstId = createItem(repo, 'presentation', 'First');
    repo.addItemToPlaylist(playlistId, { type: 'presentation', id: firstId });

    const { itemId, patch } = repo.createItem({ type: 'lyric', title: 'New Song', playlistId, position: 0 });

    const entries = itemEntries(repo, playlistId);
    expect(entries.map((e) => e.reference.itemId)).toEqual([itemId, firstId]);
    expect(patch.upserts.lyrics?.[0]?.id).toBe(itemId);
    expect(patch.upserts.playlistEntries).toBeDefined();
  });

  it('creates a new item with no playlistId and leaves every playlist untouched', ({ repo }) => {
    const playlistId = createPlaylist(repo, 'Service');
    const { patch } = repo.createItem({ type: 'presentation', title: 'Standalone' });

    expect(itemEntries(repo, playlistId)).toHaveLength(0);
    expect(patch.upserts.playlistEntries).toBeUndefined();
  });
});
