import { MediaDerivativeService } from '../media-derivatives';
import { type PersistenceServiceLike } from '../persistence/persistence-service-proxy';
import { type AppSnapshot } from '@lumacast/protocol';

export interface MediaDerivativePatchReconcilePlan {
  invalidateIds: string[];
  scheduleIds: string[];
}

export async function buildMediaDerivativePatchReconcilePlan(
  repo: PersistenceServiceLike,
  patch: import('@lumacast/protocol').SnapshotPatch,
): Promise<MediaDerivativePatchReconcilePlan> {
  const upserts = patch.upserts.mediaAssets ?? [];
  const deletedIds = new Set(patch.deletes.mediaAssets ?? []);
  if (upserts.length === 0 && deletedIds.size === 0) {
    return { invalidateIds: [], scheduleIds: [] };
  }

  const currentById = new Map<string, Awaited<ReturnType<PersistenceServiceLike['getMediaAsset']>>>();
  for (const asset of upserts) {
    if (currentById.has(asset.id)) continue;
    currentById.set(asset.id, await repo.getMediaAsset(asset.id));
  }

  const invalidateIds = new Set<string>(deletedIds);
  const scheduleIds = new Set<string>();
  for (const asset of upserts) {
    const current = currentById.get(asset.id);
    if (!current) {
      scheduleIds.add(asset.id);
      continue;
    }
    if (current.src !== asset.src) {
      invalidateIds.add(asset.id);
      scheduleIds.add(asset.id);
    }
  }

  return {
    invalidateIds: [...invalidateIds],
    scheduleIds: [...scheduleIds],
  };
}

export function executeMediaDerivativePatchReconcilePlan(
  plan: MediaDerivativePatchReconcilePlan,
  mediaDerivatives: MediaDerivativeService,
): void {
  mediaDerivatives.invalidateMany(plan.invalidateIds);
  mediaDerivatives.scheduleBatch(plan.scheduleIds);
}

export function reconcileMediaDerivativeSnapshotChange(
  previous: AppSnapshot,
  next: AppSnapshot,
  mediaDerivatives: MediaDerivativeService,
): void {
  const previousById = new Map(previous.mediaAssets.map((asset) => [asset.id, asset]));
  const nextById = new Map(next.mediaAssets.map((asset) => [asset.id, asset]));
  const ids = new Set<string>([...previousById.keys(), ...nextById.keys()]);
  const invalidateIds = new Set<string>();
  const scheduleIds = new Set<string>();
  for (const id of ids) {
    const before = previousById.get(id);
    const after = nextById.get(id);
    if (!after) {
      invalidateIds.add(id);
      continue;
    }
    if (!before) {
      scheduleIds.add(id);
      continue;
    }
    if (before.src !== after.src) {
      invalidateIds.add(id);
      scheduleIds.add(id);
    }
  }
  mediaDerivatives.invalidateMany([...invalidateIds]);
  mediaDerivatives.scheduleBatch([...scheduleIds]);
}
