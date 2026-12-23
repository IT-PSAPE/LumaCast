import { describe, expect, it, vi } from 'vitest';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { MediaLibraryService } from '../../../apps/cast/main/media-library';
import { maskManagedMediaResult, maskManagedMediaSource } from '../../../apps/cast/main/media-capability';

const original = '/media/original.png';
const reference = `cast-media://library/${'a'.repeat(64)}.png`;

describe('background media adoption', () => {
  it.each(['replace', 'delete', 'none'] as const)('respects an asset changed by %s during copying', async (change) => {
    const repo = new CastRepository({ dbPath: ':memory:', userDataPath: '/tmp', documentsPath: '/tmp', seed: false });
    try {
      const id = repo.createMediaAsset({ name: 'Image', type: 'image', src: original }).upserts.mediaAssets![0]!.id;
      repo.updateMediaAssetMetadata(id, original, { width: 640, height: 480, duration: null, codec: null });
      const item = repo.createItem({ type: 'presentation', title: 'Content' });
      repo.createElement({ slideId: item.patch.upserts.slides![0]!.id, type: 'image', x: 0, y: 0, width: 100, height: 100, payload: { src: original } });
      const service = new MediaLibraryService('/tmp');
      let finishCopy!: (src: string) => void;
      let startCopy!: () => void;
      const started = new Promise<void>((resolve) => { startCopy = resolve; });
      const copy = new Promise<string>((resolve) => { finishCopy = resolve; });
      vi.spyOn(service, 'adopt').mockImplementation(() => { startCopy(); return copy; });
      const progress = vi.fn();
      const adoption = service.adoptExistingAssets({
        getMediaAssets: async () => repo.getMediaAssets(),
        updateMediaAssetSrc: async (...args) => repo.updateMediaAssetSrc(...args),
      }, { onProgress: progress });
      await started;
      if (change === 'replace') repo.updateMediaAssetSrc(id, '/media/chosen.png');
      if (change === 'delete') repo.deleteMediaAsset(id);
      const stateBeforeCopyFinishes = repo.getSnapshot();
      finishCopy(reference);
      const result = await adoption;
      expect(result).toEqual({ adopted: change === 'none' ? 1 : 0, unreadable: 0, failed: 0, cancelled: false });
      const asset = repo.getMediaAsset(id);
      if (change === 'delete') expect(asset).toBeNull();
      if (change === 'replace') expect(asset?.src).toBe('/media/chosen.png');
      if (change === 'none') expect(asset).toMatchObject({ src: reference, width: 640, height: 480 });
      else expect(repo.getSnapshot()).toEqual(stateBeforeCopyFinishes);
      const patches = progress.mock.calls.filter(([event]) => event.patch);
      expect(patches).toHaveLength(change === 'none' ? 1 : 0);
      if (change === 'none') {
        const wire = maskManagedMediaResult(patches[0][0]);
        expect(wire).toMatchObject({
          previousSrc: maskManagedMediaSource(original, 'image'),
          patch: { upserts: { mediaAssets: [{ src: maskManagedMediaSource(reference, 'image') }] } },
        });
        expect(JSON.stringify(wire)).not.toContain(original);
        expect(JSON.stringify(wire)).not.toContain(reference);
      }
    } finally {
      repo.close();
    }
  });
});
