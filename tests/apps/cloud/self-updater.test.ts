import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { createIpcHandlers, type IpcEffects, type IpcSuiteManager } from '../../../apps/cloud/main/ipc';
import { IPC_CHANNELS } from '../../../apps/cloud/main/ipc-channels';
import { SelfUpdater } from '../../../apps/cloud/main/self-updater';

type FakeUpdater = EventEmitter & Record<'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall', Mock<() => Promise<void>>>;
const updater = vi.hoisted(() => ({ current: null as unknown as FakeUpdater }));
vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: {}, dialog: {}, ipcMain: {}, Menu: {}, nativeTheme: {}, shell: {} }));
// As Node imports it: the CommonJS getter is not a named export.
vi.mock('electron-updater', () => ({ default: { get autoUpdater() { return updater.current; } } }));

beforeEach(() => {
  const next: FakeUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(async () => { next.emit('update-available', { version: '0.4.0', files: [] }); }),
    downloadUpdate: vi.fn(async () => { next.emit('update-downloaded', { version: '0.4.0' }); }),
    quitAndInstall: vi.fn(async () => {}),
  });
  updater.current = next;
});

it('downloads only when asked, and restarts only when asked again', async () => {
  const self = new SelfUpdater();
  await self.check();
  expect(self.state()).toMatchObject({ status: 'available', availableVersion: '0.4.0' });
  expect(updater.current.downloadUpdate).not.toHaveBeenCalled();

  const statuses: string[] = [];
  self.on('change', (state) => statuses.push(state.status));
  await self.download();
  expect(statuses).toEqual(['downloading', 'ready']);
  expect(updater.current.quitAndInstall).not.toHaveBeenCalled();

  await self.installAndRestart();
  expect(updater.current.quitAndInstall).toHaveBeenCalledOnce();
});

it('does not restart into an update that was not downloaded', async () => {
  const self = new SelfUpdater();
  await self.check();
  await expect(self.installAndRestart()).rejects.toThrow('No Cloud update is ready to install');
  expect(updater.current.quitAndInstall).not.toHaveBeenCalled();
});

it('stays open with the update still ready when the restart has to wait', async () => {
  const beforeRestart = vi.fn(async () => false);
  const self = new SelfUpdater({ beforeRestart });
  await self.check();
  await self.download();
  await self.installAndRestart();
  expect(updater.current.quitAndInstall).not.toHaveBeenCalled();
  expect(self.state().status).toBe('ready');
  beforeRestart.mockResolvedValue(true);
  await self.installAndRestart();
  expect(updater.current.quitAndInstall).toHaveBeenCalledOnce();
});

it('says when a restart it was cleared for fails, once', async () => {
  const onRestartFailed = vi.fn();
  const self = new SelfUpdater({ onRestartFailed });
  await self.check();
  await self.download();
  updater.current.quitAndInstall.mockImplementation(async () => { updater.current.emit('error', new Error('dismissed')); });
  await self.installAndRestart();
  updater.current.emit('error', new Error('again'));
  expect(onRestartFailed).toHaveBeenCalledOnce();
});

it('counts the time for a silent failure from the restart, not from the check before it', async () => {
  vi.useFakeTimers();
  try {
    const onRestartFailed = vi.fn();
    let verifying = false;
    const slowly = async () => { if (verifying) await new Promise((resolve) => { setTimeout(resolve, 60_000); }); };
    const self = new SelfUpdater({ onRestartFailed, beforeRestart: async () => { verifying = true; return true; }, trust: { required: true, verifyAvailable: async () => {}, verifyDownloaded: slowly } });
    updater.current.downloadUpdate.mockImplementation(async () => { updater.current.emit('update-downloaded', { version: '0.4.0', downloadedFile: '/update' }); });
    await self.check();
    await self.download();
    const restart = self.installAndRestart();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(onRestartFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await restart;
    expect(updater.current.quitAndInstall).toHaveBeenCalledOnce();
    expect(onRestartFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onRestartFailed).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('leaves a running or finished download alone when another check is asked for', async () => {
  const self = new SelfUpdater();
  await self.check();
  let finish = () => {};
  updater.current.downloadUpdate.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const download = self.download();
  expect((await self.check()).status).toBe('downloading');
  updater.current.emit('update-downloaded', { version: '0.4.0' });
  finish();
  await download;
  expect((await self.check()).status).toBe('ready');
  expect(updater.current.checkForUpdates).toHaveBeenCalledOnce();
});

it('keeps the version of a failed download, and drops it when a check fails', async () => {
  const self = new SelfUpdater();
  await self.check();
  updater.current.downloadUpdate.mockRejectedValue(new Error('reset'));
  await expect(self.download()).rejects.toThrow('reset');
  expect(self.state()).toMatchObject({ status: 'error', availableVersion: '0.4.0', error: 'reset' });
  updater.current.checkForUpdates.mockRejectedValue(new Error('offline'));
  await self.check();
  expect(self.state()).toMatchObject({ status: 'error', availableVersion: null, error: 'offline' });
});

it('does not offer a restart that macOS has already refused', async () => {
  const self = new SelfUpdater();
  await self.check();
  updater.current.downloadUpdate.mockImplementation(async () => {
    updater.current.emit('error', new Error('Could not get code signature for running application'));
    updater.current.emit('update-downloaded', { version: '0.4.0' });
  });
  await self.download();
  expect(self.state()).toMatchObject({ status: 'error', availableVersion: '0.4.0', error: 'Could not get code signature for running application' });
});

it('checks for a LumaCloud update as part of Refresh', async () => {
  const self = new SelfUpdater();
  const refresh = vi.fn(async () => 'overview');
  const handlers = createIpcHandlers({ refresh } as unknown as IpcSuiteManager, self, {} as IpcEffects);
  expect(await handlers[IPC_CHANNELS.refresh]()).toBe('overview');
  expect(refresh).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(self.state().status).toBe('available'));
  expect(updater.current.downloadUpdate).not.toHaveBeenCalled();
});
