import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { RpcOperations } from '@lumacast/protocol';
import {
  ManagedMediaError, maskManagedMediaResult, maskManagedMediaSource,
  resolveManagedMediaArgs, revokeAllManagedMedia,
} from '../../../apps/cast/main/media-capability';
import { setMediaLibraryDirectory } from '../../../apps/cast/main/media-source-path';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';

const file = path.resolve('fixtures', 'picture %2F.png');
const picked = `cast-media://${encodeURIComponent(file)}`;
const library = `cast-media://library/${'a'.repeat(64)}.png`;

function session() {
  const grants = createPathGrantRegistry();
  const resolve = (operation: keyof RpcOperations, ...args: unknown[]) => resolveManagedMediaArgs(args, operation, grants);
  return { grants, resolve };
}

afterEach(() => {
  revokeAllManagedMedia();
  setMediaLibraryDirectory(null);
});

describe('Cast media at the renderer RPC boundary', () => {
  it('admits a dropped or picked file only for import and replacement, preserving literal percent escapes', () => {
    const { resolve, grants } = session();
    const input = { name: 'Picture', type: 'image', src: picked };
    grants.grant('bundle-import', file);
    expect(() => resolve('createMediaAsset', input)).toThrow(ManagedMediaError);
    expect(() => resolve('updateMediaAssetSrc', 'asset', picked)).toThrow(ManagedMediaError);

    grants.grantDropped(file);
    expect(resolve('createMediaAsset', input)).toEqual([{ ...input, src: file }]);
    expect(input.src).toBe(picked);
    expect(() => resolve('updateElement', { payload: { src: picked } })).toThrow(ManagedMediaError);
    const replacement = session();
    replacement.grants.grant('replacement-media', file);
    expect(replacement.resolve('updateMediaAssetSrc', 'asset', picked)).toEqual(['asset', file]);
  });

  it.each([file, pathToFileURL(file).href, picked, library, 'cast-media://relative', 'cast-media://%'])(
    'rejects an ungranted source in both asset operations and nested edits (%s)', (src) => {
      const { resolve } = session();
      expect(() => resolve('createMediaAsset', { src })).toThrow(ManagedMediaError);
      expect(() => resolve('updateMediaAssetSrc', 'asset', src)).toThrow(ManagedMediaError);
      expect(() => resolve('createTheme', { elements: [{ payload: { children: [{ payload: { src } }] } }] })).toThrow(ManagedMediaError);
      expect(() => resolve('updateSlideBackground', { background: { src } })).toThrow(ManagedMediaError);
      expect(() => resolve('applySnapshotPatch', { version: 1, upserts: { mediaAssets: [{ src }] }, deletes: {} })).toThrow(ManagedMediaError);
      expect(() => resolve('restoreFromSnapshot', { slides: [{ background: { src } }], slideElements: [], mediaAssets: [] })).toThrow(ManagedMediaError);
    },
  );

  it('round-trips persisted sources through masked undo data and drops renderer thumbnails', () => {
    const { resolve } = session();
    setMediaLibraryDirectory(path.resolve('fixtures', 'media'));
    const stored = {
      mediaAssets: [{ type: 'image', src: library, thumbnailSrc: file }],
      slides: [{ background: { type: 'image', src: picked } }],
      slideElements: [{ type: 'group', payload: { children: [{ type: 'image', payload: { src: file } }] } }],
    };
    const masked = maskManagedMediaResult(stored);
    expect(JSON.stringify(masked)).not.toContain('picture');
    expect(JSON.stringify(masked)).not.toContain('library/');
    expect(resolve('restoreFromSnapshot', masked)).toEqual([{
      ...stored, mediaAssets: [{ type: 'image', src: library, thumbnailSrc: undefined }],
    }]);
    revokeAllManagedMedia();
    expect(() => resolve('restoreFromSnapshot', masked)).toThrow(/revoked-id/);
  });

  it('leaves text, dialog paths, and nonlocal media unchanged', () => {
    const { resolve } = session();
    const managed = maskManagedMediaSource(file, 'image');
    expect(resolve('writeClipboardText', managed)).toEqual([managed]);
    expect(resolve('updateSlideNotes', { notes: picked })).toEqual([{ notes: picked }]);
    expect(resolve('inspectImportBundle', file)).toEqual([file]);
    for (const src of ['', 'relative.png', 'https://example.test/media.png', 'data:image/png;base64,AAAA', 'blob:123']) {
      const input = { payload: { src } };
      expect(resolve('updateElement', input)[0]).toBe(input);
    }
  });

  it('checks backup rows and their serialized backgrounds and nested payloads before recovery', () => {
    const { resolve } = session();
    const restore = (tables: unknown) => resolve('restoreProjectBackup', { tables });
    const background = JSON.stringify({ type: 'image', src: picked });
    const group = JSON.stringify({ children: [{ type: 'image', payload: { src: file } }] });
    expect(() => restore({ image_assets: [{ src: picked }] })).toThrow(ManagedMediaError);
    expect(() => restore({ slides: [{ background_json: background }] })).toThrow(ManagedMediaError);
    expect(() => restore({ slide_elements: [{ payload_json: group }] })).toThrow(ManagedMediaError);

    maskManagedMediaSource(picked, 'image');
    const tables = { image_assets: [{ src: library }], slides: [{ background_json: background }] };
    expect(restore(tables)).toEqual([{ tables }]);
    revokeAllManagedMedia();
    expect(() => restore(tables)).toThrow(ManagedMediaError);
  });
});
