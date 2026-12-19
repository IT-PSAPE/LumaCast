import { describe, expect, it } from 'vitest';
import { decodeAppSnapshotShape, decodeSnapshotPatchShape, type AppSnapshot, type SnapshotPatch } from '@lumacast/protocol';

const context = { boundary: 'rpc', operation: 'history', path: '' };
const entry = {
  id: 'entry', playlistId: 'playlist', kind: 'item' as const,
  reference: { type: 'presentation' as const, itemId: 'deck' },
  presentationId: 'deck', lyricId: null, order: 0, createdAt: '', updatedAt: '',
};
const snapshot: AppSnapshot = {
  presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [], overlays: [],
  presentationThemes: [], lyricThemes: [], overlayThemes: [], stages: [], playlists: [],
  playlistEntries: [
    entry,
    { id: 'divider', playlistId: 'playlist', kind: 'separator', label: 'Music', colorKey: null, order: 1, createdAt: '', updatedAt: '' },
    { ...entry, id: 'song', order: 2, presentationId: null, lyricId: 'lyric', reference: { type: 'lyric', itemId: 'lyric' } },
  ],
  cues: [], automations: [], triggerBindings: [],
};

describe('playlist references in snapshot history', () => {
  it('accepts presentation and lyric references around separators in full snapshots and patches', () => {
    expect(decodeAppSnapshotShape(snapshot, context).playlistEntries).toEqual(snapshot.playlistEntries);
    const patch: SnapshotPatch = { version: 1, upserts: { playlistEntries: snapshot.playlistEntries }, deletes: {} };
    expect(decodeSnapshotPatchShape(patch, context).upserts.playlistEntries).toEqual(snapshot.playlistEntries);
  });

  it('rejects a stale id field with a precise path', () => {
    const legacy = { ...entry, reference: { type: 'presentation', id: 'deck' } };
    expect(() => decodeAppSnapshotShape({ ...snapshot, playlistEntries: [legacy] }, context))
      .toThrow(/playlistEntries\[0\]\.reference\.id/);
  });
});
