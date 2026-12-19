import { describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import {
  attachDerivativesToResult, isEnsureResult, isSnapshot, isSnapshotPatch,
} from '../../../apps/cast/main/media-derivatives/result-attachment';

const source = { id: 'asset', src: '/media/photo.png', type: 'image' } as MediaAsset;
const attach = (asset: MediaAsset): MediaAsset => asset.id === 'asset' ? { ...asset, thumbnailSrc: '/cache/thumb.png' } : asset;
const enriched = attach(source);
const snapshot = { mediaAssets: [source], slides: [], slideElements: [] };
const patch = { version: 1, upserts: { mediaAssets: [source] }, deletes: {} };

describe('derivative attachment to RPC results', () => {
  it('rewrites patches, snapshots, ensure results and wrappers without mutating input', () => {
    const map = vi.fn(attach);
    const mappedPatch = { ...patch, upserts: { mediaAssets: [enriched] } };
    const mappedSnapshot = { ...snapshot, mediaAssets: [enriched] };
    expect(attachDerivativesToResult(patch, map)).toEqual(mappedPatch);
    expect(attachDerivativesToResult(snapshot, map)).toEqual(mappedSnapshot);
    expect(attachDerivativesToResult({ assetId: 'asset', status: 'ready', patch }, map))
      .toEqual({ assetId: 'asset', status: 'ready', patch: mappedPatch });
    expect(attachDerivativesToResult({ itemId: 'item', patch }, map)).toEqual({ itemId: 'item', patch: mappedPatch });
    expect(attachDerivativesToResult({ snapshot, retainedDatabasePath: '/db' }, map))
      .toEqual({ snapshot: mappedSnapshot, retainedDatabasePath: '/db' });
    expect(map).toHaveBeenCalledTimes(5);
    expect(snapshot.mediaAssets[0]).toBe(source);
    expect(patch.upserts.mediaAssets[0]).toBe(source);
  });

  it('preserves identity for unchanged and unrelated results', () => {
    const identity = (asset: MediaAsset) => asset;
    const emptyPatch = { version: 1, upserts: {}, deletes: {} };
    const ensure = { assetId: 'asset', status: 'missing' };
    for (const value of [null, 1, 'text', {}, emptyPatch, patch, snapshot, ensure]) {
      expect(attachDerivativesToResult(value, identity)).toBe(value);
    }
    expect(isSnapshot(null)).toBe(false);
    expect(isSnapshotPatch({ version: 1, upserts: [], deletes: {} })).toBe(false);
    expect(isEnsureResult({ assetId: 1, status: 'ready' })).toBe(false);
    expect(isEnsureResult({ assetId: 'a', status: 'ready' })).toBe(true);
  });
});
