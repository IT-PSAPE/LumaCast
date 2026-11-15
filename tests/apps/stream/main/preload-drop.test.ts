import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../../apps/stream/main/ipc-channels';

const exposeInMainWorld = vi.fn();
const invoke = vi.fn();
const on = vi.fn();
const removeListener = vi.fn();
const getPathForFile = vi.fn((file: { path: string }) => file.path);
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, on, removeListener },
  webUtils: { getPathForFile },
}));

describe('Stream dropped-file preload bridge', () => {
  it('resolves dropped File paths with webUtils before invoking main import', async () => {
    await import('../../../../apps/stream/main/preload');
    const api = exposeInMainWorld.mock.calls[0]![1] as { importDroppedFiles(files: File[]): Promise<unknown> };
    const files = [{ path: '/tmp/photo.png' }, { path: '/tmp/clip.mkv' }] as unknown as File[];

    api.importDroppedFiles(files);

    expect(getPathForFile).toHaveBeenNthCalledWith(1, files[0]);
    expect(getPathForFile).toHaveBeenNthCalledWith(2, files[1]);
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.importDroppedFiles, ['/tmp/photo.png', '/tmp/clip.mkv']);
  });
});
