import { expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ZipFile } from 'yazl';
import { CollectionBundleStore } from '../../../packages/stream-host/src/collection-bundles';

vi.mock('electron', () => ({ dialog: {} }));

const assetId = '11111111-1111-4111-8111-111111111111';

it('rejects with the write error and emits no unhandled rejection when the export cannot be written', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-export-'));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const mediaPath = path.join(directory, `${assetId}.png`);
    await writeFile(mediaPath, 'media');
    const projects = {
      exportCollection: async () => ({
        name: 'Show',
        project: { scenes: [{ sources: [{ kind: 'image', assetId, assetExtension: 'png', name: 'Logo' }] }] },
      }),
    };
    const mediaAssets = { getCollectionBundleAsset: async () => ({ path: mediaPath, size: 5 }) };
    const dialogs = { showSaveDialog: async () => ({ canceled: false, filePath: path.join(directory, 'missing', 'show.lumacollection') }), showOpenDialog: vi.fn() };
    const store = new CollectionBundleStore(projects as never, mediaAssets as never, () => ({ isDestroyed: () => false }) as never, dialogs as never);

    await expect(store.exportCollection('collection')).rejects.toMatchObject({ code: 'ENOENT' });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(unhandled).toEqual([]);
    expect(await readdir(directory)).toEqual([`${assetId}.png`]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects a source that vanishes after hashing and removes the partial archive', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-export-'));
  const mediaPath = path.join(directory, `${assetId}.png`);
  const filePath = path.join(directory, 'show.lumacollection');
  const original = ZipFile.prototype.addFile;
  const spy = vi.spyOn(ZipFile.prototype, 'addFile').mockImplementationOnce(function (this: ZipFile, source, name, options) {
    // The writer stats the file again asynchronously after the source hash.
    original.call(this, source + '.gone', name, options);
  });
  try {
    await writeFile(mediaPath, 'media');
    const projects = { exportCollection: async () => ({
      name: 'Show',
      project: { scenes: [{ sources: [{ kind: 'image', assetId, assetExtension: 'png', name: 'Logo' }] }] },
    }) };
    const media = { getCollectionBundleAsset: async () => ({ path: mediaPath, size: 5 }) };
    const dialogs = { showSaveDialog: async () => ({ canceled: false, filePath }) };
    const store = new CollectionBundleStore(projects as never, media as never, () => ({ isDestroyed: () => false }) as never, dialogs as never);
    await expect(store.exportCollection('collection')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(spy).toHaveBeenCalledOnce();
    expect(await readdir(directory)).toEqual([`${assetId}.png`]);
  } finally {
    spy.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});
