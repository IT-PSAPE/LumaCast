import { describe, expect, it, vi } from 'vitest';
import { AdoptedSources } from '../../../apps/cast/main/persistence/adopted-sources';

describe('adopted media source history', () => {
  it('follows repeated copies for old linked and unlinked drafts and preserves history on undo', () => {
    const sources = new AdoptedSources();
    const repository = { getMediaAsset: vi.fn() };
    const commitCopy = (id: string, previous: string, src: string) =>
      sources.committed('updateMediaAssetSrc', [id, src, { expectedSrc: previous, preserveMetadata: true }], {
        upserts: { mediaAssets: [{ id, src }] },
      });
    commitCopy('a', '/original', '/library/first');
    commitCopy('a', '/library/first', '/library/second');

    const draft = [{ background: { src: '/original', mediaAssetId: 'a' } }, { src: '/original' }, { src: '/library/first', mediaAssetId: 'a' }];
    sources.prepare('updateElementsBatch', [draft], repository as never);
    expect(draft).toEqual([
      { background: { src: '/library/second', mediaAssetId: 'a' } },
      { src: '/library/second' },
      { src: '/library/second', mediaAssetId: 'a' },
    ]);

    const patch = {
      upserts: {
        mediaAssets: [{ id: 'a', src: '/original' }],
        stages: [{ background: { src: '/original', mediaAssetId: 'a' } }],
        overlays: [{ background: { src: '/original' } }],
      },
    };
    sources.prepare('applyPatch', [patch], repository as never);
    expect(patch.upserts).toEqual({
      mediaAssets: [{ id: 'a', src: '/library/second' }],
      stages: [{ background: { src: '/library/second', mediaAssetId: 'a' } }],
      overlays: [{ background: { src: '/library/second' } }],
    });
    sources.committed('applyPatch', [patch], {});
    expect(repository.getMediaAsset).not.toHaveBeenCalled();
  });

  it('tracks shared unlinked files and clears old mappings when a backup replaces the project', () => {
    const sources = new AdoptedSources();
    const repository = { getMediaAsset: vi.fn().mockReturnValue({ id: 'b', src: '/copy' }) };
    sources.committed('updateMediaAssetSrc', ['a', '/copy', { expectedSrc: '/original', preserveMetadata: true }], {
      upserts: { mediaAssets: [{ id: 'a', src: '/copy' }] },
    });
    sources.prepare('updateMediaAssetSrc', ['b', '/replacement'], repository as never);
    expect(repository.getMediaAsset).toHaveBeenCalledWith('b');
    sources.committed('updateMediaAssetSrc', ['b', '/replacement'], { upserts: { mediaAssets: [{ id: 'b', src: '/replacement' }] } });
    const drafts = [{ src: '/original' }, { src: '/original', mediaAssetId: 'a' }];
    sources.prepare('createElementsBatch', [drafts], repository as never);
    expect(drafts).toEqual([{ src: '/replacement' }, { src: '/copy', mediaAssetId: 'a' }]);
    const undo = { upserts: { stages: [{ background: { src: '/original' } }] } };
    sources.prepare('applyPatch', [undo], repository as never);
    expect(undo.upserts.stages[0]!.background.src).toBe('/copy');
    sources.committed('applyPatch', [{ upserts: {} }], {});

    sources.committed('restoreProjectBackup', [], {});
    const afterRestore = { src: '/original', mediaAssetId: 'a' };
    sources.prepare('updateStage', [afterRestore], repository as never);
    expect(afterRestore.src).toBe('/original');
  });

  it('keeps independent source histories when different assets are copied or replaced', () => {
    const sources = new AdoptedSources();
    const repository = { getMediaAsset: vi.fn().mockReturnValue(undefined) };
    const copy = (id: string, expectedSrc: string, src: string) =>
      sources.committed('updateMediaAssetSrc', [id, src, { expectedSrc, preserveMetadata: true }], {
        upserts: { mediaAssets: [{ id, src }] },
      });
    copy('a', '/one', '/copy-one');
    copy('b', '/two', '/copy-two');
    copy('a', '/copy-one', '/second-copy-one');
    sources.prepare('updateMediaAssetSrc', ['missing', '/replacement'], repository as never);
    expect(repository.getMediaAsset).toHaveBeenCalledWith('missing');
    const drafts = [{ src: '/one' }, { src: '/two' }, { src: '/one', mediaAssetId: 'a' }];
    sources.prepare('updateElementsBatch', [drafts], repository as never);
    expect(drafts).toEqual([
      { src: '/second-copy-one' }, { src: '/copy-two' }, { src: '/second-copy-one', mediaAssetId: 'a' },
    ]);
  });
});
