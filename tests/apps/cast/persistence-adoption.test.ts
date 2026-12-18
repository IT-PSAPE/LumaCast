import { expect, it } from 'vitest';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { PersistenceHostDispatcher } from '../../../apps/cast/main/persistence/persistence-host-dispatcher';
import type { PersistenceHostEvent, PersistenceMethodName } from '../../../apps/cast/main/persistence/persistence-protocol';

it('keeps adopted sources when old inspector and staged editor payloads arrive after the copy', async () => {
  const options = { dbPath: ':memory:', userDataPath: '/tmp', documentsPath: '/tmp', seed: false };
  const repo = new CastRepository(options);
  const errors: PersistenceHostEvent[] = [];
  const host = new PersistenceHostDispatcher({
    createRepository: () => ({ repository: repo, close: () => repo.close() }),
    emit: (event) => { if (event.type === 'error' || event.type === 'fatal') errors.push(event); },
  });
  host.accept({ type: 'initialize', options });
  let requestId = 0;
  const send = (method: PersistenceMethodName, ...args: unknown[]) =>
    host.accept({ type: 'call', requestId: ++requestId, method, args: structuredClone(args) });
  try {
    await host.whenIdle();
    const src = '/media/projector.png';
    const copied = '/media/library/copy.png';
    const create = (name: string) => repo.createMediaAsset({ name, type: 'image', src }).upserts.mediaAssets![0]!.id;
    const asset = create('Adopted');
    const sibling = create('Sibling');
    const slideId = repo.createItem({ type: 'presentation', title: src }).patch.upserts.slides![0]!.id;
    const image = repo.createElement({
      slideId, type: 'image', x: 1, y: 1, width: 200, height: 100, payload: { src },
    }).upserts.slideElements![0]!;
    const stage = repo.createStage({ name: 'Stage' }).upserts.stages![0]!;
    const overlay = repo.createOverlay({ name: 'Overlay' }).upserts.overlays![0]!;
    const background = { type: 'image', src, mediaAssetId: asset, fit: 'cover' } as const;
    repo.updateStage({ id: stage.id, background });
    repo.updateOverlay({ id: overlay.id, background });
    send('updateMediaAssetSrc', asset, copied, { expectedSrc: src, preserveMetadata: true });
    // The renderer has not seen the progress event and sends its old draft.
    send('updateElement', { id: image.id, x: 42, payload: image.payload });
    send('updateStage', { id: stage.id, name: src, background });
    send('updateOverlay', { id: overlay.id, name: 'New name', background });
    send('updateSlideBackground', { slideId, background: { ...background, mediaAssetId: sibling } });
    await host.whenIdle();
    expect(errors).toEqual([]);
    const result = repo.getSnapshot();
    expect(result.slideElements.find((row) => row.id === image.id)).toMatchObject({ x: 42, payload: { src: copied } });
    expect(result.stages[0]).toMatchObject({ name: src, background: { src: copied } });
    expect(result.overlays[0]).toMatchObject({ name: 'New name', background: { src: copied } });
    expect(result.slides.find((row) => row.id === slideId)?.background).toMatchObject({ src, mediaAssetId: sibling });
    // An unsuccessful conditional copy must never register a new source.
    send('updateMediaAssetSrc', asset, '/missing.png', { expectedSrc: src, preserveMetadata: true });
    send('updateElementsBatch', [{ id: image.id, x: 50, payload: { src } }]);
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getSnapshot().slideElements.find((row) => row.id === image.id)).toMatchObject({ x: 50, payload: { src: copied } });

    const replacement = '/media/new-selection.png';
    send('updateMediaAssetSrc', asset, replacement);
    send('updateStage', { id: stage.id, name: 'Still editing', background });
    send('updateElement', { id: image.id, x: 60, payload: image.payload });
    await host.whenIdle();
    expect(errors).toEqual([]);
    const afterReplace = repo.getSnapshot();
    expect(afterReplace.stages[0]).toMatchObject({ name: 'Still editing', background: { src: replacement } });
    expect(afterReplace.slideElements.find((row) => row.id === image.id)).toMatchObject({ x: 60, payload: { src: replacement } });

    send('deleteMediaAsset', asset);
    send('updateStage', { id: stage.id, name: 'After removal', background });
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getSnapshot().stages[0]?.background).toMatchObject({ src: replacement });

    // A full undo restores the earlier copy, including the asset row itself.
    result.mediaAssets.find((row) => row.id === asset)!.src = src;
    result.stages[0]!.background = background;
    send('restoreFromSnapshot', result);
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getMediaAsset(asset)?.src).toBe(copied);
    expect(repo.getSnapshot().stages[0]?.background).toMatchObject({ src: copied });

    // Two IDs may adopt identical bytes. The most recent replacement affects
    // unlinked uses of those bytes without changing the first asset's links.
    const unlinked = { ...background, mediaAssetId: null };
    send('updateMediaAssetSrc', sibling, copied, { expectedSrc: src, preserveMetadata: true });
    send('updateStage', { id: stage.id, background: unlinked });
    send('updateMediaAssetSrc', sibling, replacement);
    send('updateStage', { id: stage.id, name: 'Shared source', background: unlinked });
    send('updateOverlay', { id: overlay.id, name: 'Linked to first', background });
    await host.whenIdle();
    expect(errors).toEqual([]);
    const shared = repo.getSnapshot();
    expect(shared.stages[0]?.background).toMatchObject({ src: replacement });
    expect(shared.overlays[0]?.background).toMatchObject({ src: copied, mediaAssetId: asset });

    // This bin entry was managed from the outset and never had a copy event.
    const managed = repo.createMediaAsset({ type: 'image', name: 'Managed', src: replacement }).upserts.mediaAssets![0]!;
    send('updateMediaAssetSrc', managed.id, '/media/final.png');
    send('updateStage', { id: stage.id, name: 'Shared with managed entry', background: unlinked });
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getSnapshot().stages[0]?.background).toMatchObject({ src: '/media/final.png' });
  } finally {
    host.accept({ type: 'shutdown', requestId: ++requestId });
    await host.whenIdle();
  }
});
