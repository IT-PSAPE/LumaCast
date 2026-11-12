// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { attachDerivativesToResult } from '../../../../../apps/cast/main/media-derivatives/result-attachment';

const tag = (asset: MediaAsset): MediaAsset => ({ ...asset, thumbnailSrc: `/t/${asset.id}.png` });
const asset = { id: 'a', src: '/a.mp4', thumbnailSrc: null } as unknown as MediaAsset;

describe('attachDerivativesToResult', () => {
  it('passes non-objects and unrelated objects through', () => {
    expect(attachDerivativesToResult(null, tag)).toBeNull();
    const other = { hello: 'world' };
    expect(attachDerivativesToResult(other, tag)).toBe(other);
  });

  it('rewrites snapshot media assets', () => {
    const snapshot = { mediaAssets: [asset], slides: [], slideElements: [] };
    const result = attachDerivativesToResult(snapshot, tag) as { mediaAssets: MediaAsset[] };
    expect(result.mediaAssets[0].thumbnailSrc).toBe('/t/a.png');
  });

  it('keeps identity when nothing changes in a patch', () => {
    const patch = { version: 1, upserts: { mediaAssets: [asset] }, deletes: {} };
    expect(attachDerivativesToResult(patch, (a) => a)).toBe(patch);
  });

  it('rewrites the patch on an ensure result', () => {
    const patch = { version: 1, upserts: { mediaAssets: [asset] }, deletes: {} };
    const result = attachDerivativesToResult({ assetId: 'a', status: 'ready', patch }, tag) as {
      patch: { upserts: { mediaAssets: MediaAsset[] } };
    };
    expect(result.patch.upserts.mediaAssets[0].thumbnailSrc).toBe('/t/a.png');
  });
});
