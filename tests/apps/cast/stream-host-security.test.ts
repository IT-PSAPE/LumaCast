import { beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';

const fixture = vi.hoisted(() => ({
  handle: vi.fn(), removeHandler: vi.fn(), trusted: vi.fn(),
  createHost: vi.fn(), resources: vi.fn(), trustedUrl: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true, getAppPath: () => '/app/apps/cast', getPath: (name: string) => `/user/${name}` },
  ipcMain: { handle: fixture.handle, removeHandler: fixture.removeHandler },
}));
vi.mock('@lumacast/stream-host', () => ({
  createStreamHost: fixture.createHost, resolveStreamHostResources: fixture.resources,
}));
vi.mock('../../../apps/cast/main/security', () => ({
  assertTrustedIpcSender: fixture.trusted, isTrustedWebContentsUrl: fixture.trustedUrl,
}));

import { createCastStreamHost, registerStreamStartHandler } from '../../../apps/cast/main/stream/stream-runtime';
import { STREAM_CHANNELS } from '../../../apps/cast/main/bridge-channels';

beforeEach(() => vi.resetAllMocks());

describe('embedded Stream host', () => {
  it('configures an isolated embedded host and its own helper programs', () => {
    const host = { start: vi.fn() };
    const resources = { ndiHost: 'stream' };
    fixture.createHost.mockReturnValue(host);
    fixture.resources.mockReturnValue(resources);
    const getWindow = () => null;
    expect(createCastStreamHost({ userDataPath: '/user/data', getWindow, windowIcon: '/icon' })).toBe(host);
    expect(fixture.resources).toHaveBeenCalledWith(expect.objectContaining({
      packaged: true, ndiHostFile: 'stream-ndi-host.js', presentationWorkerFile: 'stream-presentation-worker.js',
      hostRoot: path.resolve('/app/apps/cast', '../../packages/stream-host'),
    }));
    expect(fixture.createHost).toHaveBeenCalledWith(expect.objectContaining({
      dataDirectory: path.join('/user/data', 'stream'), resources, getWindow, isTrustedUrl: fixture.trustedUrl,
      appName: 'LumaCast', windowIcon: '/icon',
      recordingEditor: { available: expect.any(Function), open: expect.any(Function) },
    }));
    expect(host.start).not.toHaveBeenCalled();
  });

  it('starts only for the trusted, current, living workbench and unregisters the handler', () => {
    const sender = {};
    const window = { isDestroyed: vi.fn(() => false), webContents: sender };
    let current: typeof window | null = window;
    const host = { start: vi.fn() };
    const unregister = registerStreamStartHandler(host as never, () => current as never);
    const [channel, handler] = fixture.handle.mock.calls[0] as [string, (event: { sender: object }) => void];
    expect(channel).toBe(STREAM_CHANNELS.start);
    fixture.trusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
    expect(() => handler({ sender })).toThrow('untrusted');
    expect(host.start).not.toHaveBeenCalled();
    expect(() => handler({ sender: {} })).toThrow('workbench');
    window.isDestroyed.mockReturnValue(true);
    expect(() => handler({ sender })).toThrow('workbench');
    current = null;
    expect(() => handler({ sender })).toThrow('workbench');
    window.isDestroyed.mockReturnValue(false);
    current = window;
    handler({ sender });
    expect(host.start).toHaveBeenCalledOnce();
    unregister();
    expect(fixture.removeHandler).toHaveBeenCalledWith(STREAM_CHANNELS.start);
  });

  it('prepares shortcuts only for the trusted workbench without starting Studio', async () => {
    const sender = {};
    const window = { isDestroyed: () => false, webContents: sender };
    const profile = { activeCollectionId: 'collection', activeProfileId: 'profile' };
    const host = { start: vi.fn(), prepareStreamShortcuts: vi.fn().mockResolvedValue(profile) };
    const unregister = registerStreamStartHandler(host as never, () => window as never);
    const handler = fixture.handle.mock.calls.find(([channel]) => channel === STREAM_CHANNELS.prepareShortcuts)?.[1] as
      (event: { sender: object }, next?: object) => Promise<object>;
    fixture.trusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
    expect(() => handler({ sender })).toThrow('untrusted');
    expect(() => handler({ sender: {} })).toThrow('workbench');
    expect(await handler({ sender })).toBe(profile);
    expect(await handler({ sender }, profile)).toBe(profile);
    expect(host.prepareStreamShortcuts).toHaveBeenNthCalledWith(1, undefined);
    expect(host.prepareStreamShortcuts).toHaveBeenNthCalledWith(2, profile);
    expect(host.start).not.toHaveBeenCalled();
    unregister();
    expect(fixture.removeHandler).toHaveBeenCalledWith(STREAM_CHANNELS.prepareShortcuts);
  });
});
