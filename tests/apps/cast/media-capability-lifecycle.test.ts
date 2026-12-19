import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ManagedMediaError, ManagedMediaRegistry, looksLikeManagedMediaReference, managedMediaRegistry,
  managedMediaUrl, maskAppSnapshot, maskManagedMediaResult, maskManagedMediaSource, maskSnapshotPatch,
  parseManagedMediaReference, resolveManagedMedia, resolveManagedMediaArgs, resolveManagedMediaSource,
  revokeAllManagedMedia, revokeManagedMediaSource,
} from '../../../apps/cast/main/media-capability';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';
import {
  buildMediaLibraryReference, isMediaLibraryReference, mediaLibraryFileName, resolveLocalMediaSourcePath,
  getMediaLibraryDirectory, setMediaLibraryDirectory,
} from '../../../apps/cast/main/media-source-path';

const local = path.resolve('fixtures', 'photo %.png');
const other = path.resolve('fixtures', 'clip.mov');
const libraryName = `${'a'.repeat(64)}.png`;
const library = `cast-media://library/${libraryName}`;
const encoded = `cast-media://${encodeURIComponent(local)}`;

afterEach(() => {
  managedMediaRegistry.revokeAll();
  setMediaLibraryDirectory(null);
});

describe('managed media capabilities', () => {
  it('reuses only identical source and use grants and withdraws them independently', () => {
    const registry = new ManagedMediaRegistry();
    expect(registry.grant('https://example.test/a', 'image')).toBeNull();
    const image = registry.grant(local, 'image')!;
    const video = registry.grant(local, 'video')!;
    const audio = registry.grant(local, 'audio')!;
    const encodedId = registry.grant(encoded, 'image')!;
    expect(new Set([image, video, audio, encodedId]).size).toBe(4);
    expect(registry.grant(local, 'image')).toBe(image);
    expect(registry.size).toBe(4);
    expect(registry.resolve(managedMediaUrl(image), 'image')).toMatchObject({ ok: true, source: local, filePath: local, use: 'image' });
    expect(registry.resolve(video, 'audio')).toMatchObject({ ok: true, source: local, use: 'video' });
    expect(registry.resolve(audio, 'video').ok).toBe(true);
    expect(registry.resolve(image, 'video')).toEqual({ ok: false, reason: 'use-mismatch' });
    expect(registry.resolve(audio, 'image')).toEqual({ ok: false, reason: 'use-mismatch' });
    expect(registry.hasGrantedSource(encoded)).toBe(true);
    expect(registry.revokeGrant(local, 'image')).toBe(true);
    expect(registry.revokeGrant(local, 'image')).toBe(false);
    expect(registry.resolve(image)).toEqual({ ok: false, reason: 'revoked-id' });
    const replacement = registry.grant(local, 'image')!;
    expect(replacement).not.toBe(image);
    expect(registry.revoke('bad')).toBe(false);
    const unknown = `m${'0'.repeat(32)}`;
    expect(registry.resolve(unknown)).toEqual({ ok: false, reason: 'unknown-id' });
    expect(registry.revoke(unknown)).toBe(true);
    expect(registry.resolve(unknown)).toEqual({ ok: false, reason: 'revoked-id' });
    registry.revokeAll();
    expect(registry.size).toBe(0);
    expect(registry.hasGrantedSource(local)).toBe(false);
    expect(registry.resolve(video)).toEqual({ ok: false, reason: 'revoked-id' });
  });

  it('parses authority-only ids and rejects alternate schemes, paths and encodings', () => {
    const id = `m${'a'.repeat(32)}`;
    expect(parseManagedMediaReference(`cast-media://${id.toUpperCase()}/`)).toEqual({ ok: true, id });
    expect(parseManagedMediaReference(id)).toEqual({ ok: true, id });
    expect(looksLikeManagedMediaReference(id)).toBe(false);
    expect(looksLikeManagedMediaReference(managedMediaUrl(id))).toBe(true);
    for (const value of ['', 'm', `cast-media://${id}/../secret`, `cast-media://${id}%2F`, `cast-media://${id}//`, encoded]) {
      expect(parseManagedMediaReference(value)).toEqual({ ok: false, reason: 'malformed-id' });
    }
    for (const value of ['file:///tmp/a', 'https://example.test', 'blob:abc', 'javascript:alert(1)']) {
      expect(parseManagedMediaReference(value)).toEqual({ ok: false, reason: 'unsupported-scheme' });
    }
  });

  it('round trips the exact stored value and rejects revoked or ungranted paths without leaking them', () => {
    const grants = createPathGrantRegistry();
    const masked = maskManagedMediaSource(encoded, 'image');
    expect(masked).toMatch(/^cast-media:\/\/m[0-9a-f]{32}$/);
    expect(maskManagedMediaSource(masked, 'image')).toBe(masked);
    expect(resolveManagedMediaSource(masked)).toBe(encoded);
    expect(resolveManagedMedia(masked, 'image')).toMatchObject({ ok: true, source: encoded, filePath: local });
    expect(resolveManagedMediaSource(library, 'backup')).toBe(library);
    expect(resolveManagedMediaSource(encoded, 'backup')).toBe(encoded);
    expect(() => resolveManagedMediaSource(other, 'backup')).toThrow(/ungranted-path/);
    expect(() => resolveManagedMediaSource(encoded)).toThrow(/ungranted-path/);
    expect(() => resolveManagedMediaSource('cast-media://%', grants)).toThrow(/malformed-id/);
    expect(() => resolveManagedMediaSource('cast-media://relative', grants)).toThrow(ManagedMediaError);
    expect(revokeManagedMediaSource(encoded, 'image')).toBe(true);
    expect(revokeManagedMediaSource(encoded, 'image')).toBe(false);
    expect(() => resolveManagedMediaSource(masked)).toThrow(/revoked-id/);
    revokeAllManagedMedia();
    expect(maskManagedMediaSource('https://example.test/a', 'image')).toBe('https://example.test/a');
    expect(maskManagedMediaSource('', 'image')).toBe('');
  });

  it('masks all media-bearing snapshot shapes and preserves unchanged rows and unrelated wrappers', () => {
    const image = { type: 'image', payload: { src: local } };
    const video = { type: 'video', payload: { src: other } };
    const unchanged = { type: 'text', payload: { text: 'Hello' } };
    const group = { type: 'group', payload: { children: [image, video, unchanged] } };
    const background = { type: 'image', src: local };
    const composition = { background, elements: [group] };
    const snapshot = {
      mediaAssets: [{ type: 'video', src: other, thumbnailSrc: local }],
      slides: [{ background }], slideElements: [group, unchanged],
      presentationThemes: [composition], lyricThemes: [composition], overlayThemes: [composition],
      overlays: [composition], stages: [composition],
    } as unknown as AppSnapshot;
    const masked = maskAppSnapshot(snapshot);
    expect(JSON.stringify(masked)).not.toContain(local);
    expect(JSON.stringify(masked)).not.toContain(other);
    expect(masked.slideElements[1]).toBe(unchanged);
    expect(masked.mediaAssets[0].thumbnailSrc).toBe(maskManagedMediaSource(local, 'image'));
    const patch = { version: 1, upserts: { mediaAssets: snapshot.mediaAssets, slides: snapshot.slides,
      slideElements: snapshot.slideElements, presentationThemes: snapshot.presentationThemes,
      lyricThemes: snapshot.lyricThemes, overlayThemes: snapshot.overlayThemes, overlays: snapshot.overlays,
      stages: snapshot.stages }, deletes: {} } as unknown as SnapshotPatch;
    const maskedPatch = maskSnapshotPatch(patch);
    expect(JSON.stringify(maskedPatch)).not.toContain(local);
    expect(JSON.stringify(maskedPatch)).not.toContain(other);
    expect(maskManagedMediaResult({ itemId: 'item', patch })).toEqual({ itemId: 'item', patch: maskedPatch });
    expect(maskManagedMediaResult({ snapshot, retainedDatabasePath: local })).toEqual({ snapshot: masked, retainedDatabasePath: local });
    expect(maskManagedMediaResult(local)).toBe(local);
    expect(maskManagedMediaResult({ note: local })).toEqual({ note: local });
    const emptyPatch = { version: 1, upserts: {}, deletes: {} } as SnapshotPatch;
    expect(maskSnapshotPatch(emptyPatch)).toBe(emptyPatch);
    expect(maskSnapshotPatch(maskedPatch)).toBe(maskedPatch);
  });

  it('preserves non-media rows and handles partial patches and unrecognized results', () => {
    const snapshot = {
      mediaAssets: [{ type: 'image', src: 'https://example.test/photo' }],
      slides: [{ background: null }, { background: { type: 'color', color: '#fff' } }],
      slideElements: [
        { type: 'group', payload: { children: null } },
        { type: 'image', payload: {} },
        { type: 'group', payload: { children: [{ type: 'text', payload: { text: 'Hello' } }] } },
      ],
      presentationThemes: [], lyricThemes: [], overlayThemes: [], overlays: [], stages: [],
    } as unknown as AppSnapshot;
    const masked = maskAppSnapshot(snapshot);
    expect(masked.slides).toBe(snapshot.slides);
    expect(masked.slideElements).toBe(snapshot.slideElements);
    expect(masked.mediaAssets).toBe(snapshot.mediaAssets);
    const patch = { version: 1, upserts: { slides: snapshot.slides }, deletes: {} } as SnapshotPatch;
    expect(maskManagedMediaResult(patch)).toBe(patch);
    const grants = createPathGrantRegistry();
    const untouched = { version: 1, upserts: {}, deletes: {} };
    const noThumbnail = { version: 1, upserts: { mediaAssets: [{ src: 'https://example.test/photo' }] }, deletes: {} };
    expect(resolveManagedMediaArgs([untouched, noThumbnail, snapshot], 'applySnapshotPatch', grants))
      .toEqual([untouched, noThumbnail, snapshot]);
    const unusual = new Date(0);
    expect(maskManagedMediaResult(unusual)).toBe(unusual);
    expect(resolveManagedMediaArgs([unusual], 'updateElement', grants)[0]).toBe(unusual);
    const nullPrototype = Object.assign(Object.create(null) as Record<string, unknown>, { src: 'https://example.test/a' });
    expect(resolveManagedMediaArgs([nullPrototype], 'updateElement', grants)[0]).toBe(nullPrototype);
    expect(resolveManagedMedia('/fixtures/photo.png')).toEqual({ ok: false, reason: 'malformed-id' });
    expect(resolveManagedMedia('C:\\fixtures\\photo.png')).toEqual({ ok: false, reason: 'unsupported-scheme' });
  });

  it('resolves nested edits, strips untrusted thumbnail paths and restores serialized backup rows', () => {
    const grants = createPathGrantRegistry();
    const masked = maskManagedMediaSource(local, 'image');
    const asset = { src: masked, thumbnailSrc: other };
    const patch = { version: 1, upserts: { mediaAssets: [asset] }, deletes: {} };
    expect(resolveManagedMediaArgs([{ patch }], 'applySnapshotPatch', grants)).toEqual([{
      patch: { ...patch, upserts: { mediaAssets: [{ src: local, thumbnailSrc: undefined }] } },
    }]);
    const snapshot = { mediaAssets: [asset], slides: [], slideElements: [] };
    expect(resolveManagedMediaArgs([{ snapshot }], 'restoreFromSnapshot', grants)).toEqual([{
      snapshot: { ...snapshot, mediaAssets: [{ src: local, thumbnailSrc: undefined }] },
    }]);
    const background = '{ "type": "image", "src": "https://example.test/a" }';
    const payload = JSON.stringify({ children: [{ payload: { src: masked } }] });
    const result = resolveManagedMediaArgs([{ tables: [{ background_json: background, payload_json: payload }] }], 'restoreProjectBackup', grants);
    expect(result).toEqual([{ tables: [{ background_json: background, payload_json: JSON.stringify({ children: [{ payload: { src: local } }] }) }] }]);
    expect(() => resolveManagedMediaArgs([{ payload_json: JSON.stringify({ src: other }) }], 'restoreProjectBackup', grants)).toThrow(/ungranted-path/);
    expect(() => resolveManagedMediaArgs([{ payload_json: '{' }], 'restoreProjectBackup', grants)).toThrow();
    expect(resolveManagedMediaArgs([{ src: masked }], 'createMediaAsset', grants)[0]).toEqual({ src: local });
  });
});

describe('local media source and path grants', () => {
  it('resolves library, legacy paths and file URLs without accepting library traversal', () => {
    expect(buildMediaLibraryReference(libraryName)).toBe(library);
    expect(mediaLibraryFileName(library)).toBe(libraryName);
    expect(isMediaLibraryReference(library)).toBe(true);
    expect(() => buildMediaLibraryReference('../bad')).toThrow('Invalid media library');
    expect(resolveLocalMediaSourcePath(library)).toBeNull();
    const dir = path.resolve('fixtures', 'media');
    setMediaLibraryDirectory(dir);
    expect(getMediaLibraryDirectory()).toBe(dir);
    expect(resolveLocalMediaSourcePath(library)).toBe(path.join(dir, libraryName));
    for (const invalid of ['../escape', '%2e%2e%2fsecret', 'a'.repeat(63), `${'a'.repeat(64)}.TOO`]) {
      expect(resolveLocalMediaSourcePath(`cast-media://library/${invalid}`)).toBeNull();
    }
    expect(resolveLocalMediaSourcePath(local)).toBe(local);
    expect(resolveLocalMediaSourcePath(pathToFileURL(local).href)).toBe(local);
    expect(resolveLocalMediaSourcePath(encoded)).toBe(local);
    expect(resolveLocalMediaSourcePath('cast-media://%')).toBeNull();
    expect(resolveLocalMediaSourcePath('cast-media://')).toBeNull();
    expect(resolveLocalMediaSourcePath('file://%')).toBe('%');
    expect(resolveLocalMediaSourcePath('file://')).toBe(process.platform === 'win32' ? null : path.parse(local).root);
    expect(resolveLocalMediaSourcePath('relative.png')).toBeNull();
    expect(resolveLocalMediaSourcePath('')).toBeNull();
  });

  it('normalizes, separates and evicts path grants, refreshing recently used paths', () => {
    const grants = createPathGrantRegistry();
    grants.grantDropped('relative.png');
    expect(grants.isGranted('replacement-media', 'relative.png')).toBe(false);
    grants.grantDropped(local);
    expect(grants.isGranted('bundle-import', local)).toBe(true);
    expect(grants.isGranted('replacement-media', local)).toBe(true);
    expect(grants.isGranted('bundle-export', local)).toBe(false);
    expect(() => grants.assertGranted('bundle-export', local)).toThrow('not chosen');
    grants.grant('bundle-export', local);
    expect(() => grants.assertGranted('bundle-export', local)).not.toThrow();
    const files = Array.from({ length: 16 }, (_, index) => path.resolve('fixtures', `file-${index}`));
    files.slice(0, 15).forEach((file) => grants.grant('bundle-export', file));
    grants.grant('bundle-export', local);
    grants.grant('bundle-export', files[15]);
    expect(grants.isGranted('bundle-export', files[0])).toBe(false);
    expect(grants.isGranted('bundle-export', local)).toBe(true);
    expect(grants.isGranted('bundle-export', '')).toBe(false);
  });
});
