import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMediaHandlers } from '../../../apps/cast/main/ipc/media';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { managedMediaRegistry } from '../../../apps/cast/main/media-capability';
import { MediaDerivativeService } from '../../../apps/cast/main/media-derivatives/service';

vi.mock('electron', () => ({ nativeImage: {} }));
vi.mock('../../../apps/cast/main/ipc/rpc', () => ({
  defineHandlers: (handlers: unknown) => handlers,
  rpcContext: (operation: string, path = '') => ({ boundary: 'rpc', operation, path }),
}));

let directory: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  managedMediaRegistry.revokeAll();
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

describe('media derivative invalidation', () => {
  it('returns the committed deletion patch and revokes its grant if saving the manifest fails', async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-derivative-'));
    const thumbs = path.join(directory, 'thumbs');
    fs.mkdirSync(thumbs);
    const fingerprint = 'a'.repeat(40);
    const fileName = `${fingerprint}.png`;
    const thumbnail = path.join(thumbs, fileName);
    fs.writeFileSync(thumbnail, 'cached thumbnail');
    fs.writeFileSync(path.join(thumbs, 'manifest.json'), JSON.stringify({
      entries: {
        'asset:thumbnail': {
          assetId: 'asset', use: 'thumbnail', source: '/source.png', sourceSize: 12,
          sourceMtimeMs: 1, sourceFingerprint: fingerprint, fileName,
        },
      },
    }));
    const patch = { upserts: {}, deletes: { mediaAssets: ['asset'] } };
    const repo = { deleteMediaAsset: vi.fn(async () => patch) };
    const mediaDerivatives = new MediaDerivativeService(repo as never, directory);
    const grant = managedMediaRegistry.grant(thumbnail, 'image');
    expect(grant).not.toBeNull();
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers = createMediaHandlers({ repo, mediaDerivatives } as unknown as IpcContext);

    await expect(handlers.deleteMediaAsset(undefined as never, 'asset')).resolves.toBe(patch);
    expect(repo.deleteMediaAsset).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalled();
    expect(managedMediaRegistry.resolve(grant!)).toEqual({ ok: false, reason: 'revoked-id' });
    expect(fs.existsSync(thumbnail)).toBe(false);
  });
});
