import type { MediaAsset } from '@lumacast/composition';
import type { AppSnapshot, EnsureMediaDerivativeResult, SnapshotPatch } from '@lumacast/protocol';
import { isPlainObject } from './manifest-store';

export function isSnapshotPatch(value: unknown): value is SnapshotPatch {
  return isPlainObject(value) && typeof value.version === 'number' && isPlainObject(value.upserts) && isPlainObject(value.deletes);
}

export function isSnapshot(value: unknown): value is AppSnapshot {
  return isPlainObject(value) && Array.isArray(value.mediaAssets) && Array.isArray(value.slides) && Array.isArray(value.slideElements);
}

export function isEnsureResult(value: unknown): value is EnsureMediaDerivativeResult {
  return isPlainObject(value) && typeof value.assetId === 'string' && typeof value.status === 'string';
}

/** Rewrites every media asset reachable from an IPC result so thumbnailSrc reflects the current manifest. */
export function attachDerivativesToResult(result: unknown, attachToAsset: (asset: MediaAsset) => MediaAsset): unknown {
  const attachToSnapshot = (snapshot: AppSnapshot): AppSnapshot => {
    const mediaAssets = snapshot.mediaAssets.map((asset) => attachToAsset(asset));
    return mediaAssets.some((asset, index) => asset !== snapshot.mediaAssets[index])
      ? { ...snapshot, mediaAssets }
      : snapshot;
  };

  const attachToPatch = (patch: SnapshotPatch): SnapshotPatch => {
    if (!patch.upserts.mediaAssets) return patch;
    const mediaAssets = patch.upserts.mediaAssets.map((asset) => attachToAsset(asset));
    if (mediaAssets.every((asset, index) => asset === patch.upserts.mediaAssets?.[index])) return patch;
    return {
      ...patch,
      upserts: {
        ...patch.upserts,
        mediaAssets,
      },
    };
  };

  if (!isPlainObject(result)) return result;
  if (isSnapshotPatch(result)) return attachToPatch(result as SnapshotPatch);
  if (isSnapshot(result)) return attachToSnapshot(result as AppSnapshot);
  if (isEnsureResult(result)) {
    return result.patch ? { ...result, patch: attachToPatch(result.patch) } : result;
  }
  // An import answers with both.
  let attached = result;
  if (isPlainObject(result.patch) && isSnapshotPatch(result.patch)) {
    attached = { ...attached, patch: attachToPatch(result.patch as SnapshotPatch) };
  }
  if (isPlainObject(result.snapshot) && isSnapshot(result.snapshot)) {
    attached = { ...attached, snapshot: attachToSnapshot(result.snapshot as AppSnapshot) };
  }
  return attached;
}
