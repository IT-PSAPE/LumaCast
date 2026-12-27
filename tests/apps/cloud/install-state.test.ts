import { expect, it, vi } from 'vitest';
import type { InstalledApp, SuiteAppDescriptor } from '@lumacast/suite';
import type { PlatformAdapter } from '../../../apps/cloud/main/platform/adapter';
import { SuiteManager } from '../../../apps/cloud/main/suite/suite-manager';

function setUp() {
  const disk = new Map<string, InstalledApp>([['recast', { app: 'recast', version: '0.1.1', location: '/Applications/Recast.app', scope: 'user' }]]);
  const discover = vi.fn(async (app: SuiteAppDescriptor) => disk.get(app.id) ?? null);
  const uninstall = vi.fn<PlatformAdapter['uninstall']>(async () => {});
  const launch = vi.fn(async () => {});
  const manager = new SuiteManager({
    settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [{ app: 'recast', bundleId: 'com.lumacast.recast', grantedAt: '2026-12-20T10:00:00Z' }] }) },
    catalog: { status: 'ready', fetchedAt: null, error: null, releasesFor: () => null },
    adapter: { installLocations: () => ({ user: '/Users/demo/Applications', system: '/Applications' }), systemScopeWritable: async () => true, discover, uninstall, launch, isRunning: async () => false },
    platform: 'darwin', arch: 'arm64', packaged: true, selfVersion: '0.3.0', selfLocation: '/Applications/LumaCloud.app', selfUpdate: () => ({ status: 'idle' }), downloadsDir: '/tmp',
  } as unknown as ConstructorParameters<typeof SuiteManager>[0]);
  const changes = vi.fn();
  manager.on('overview-change', changes);
  const installed = () => manager.overview().apps.find((state) => state.app === 'recast')?.installed?.version ?? null;
  return { manager, disk, discover, uninstall, launch, changes, installed };
}

it('follows an app deleted or installed outside LumaCloud, and stays quiet when nothing changed', async () => {
  const { manager, disk, changes, installed } = setUp();
  await manager.initialize();
  await manager.recheckInstalls();
  expect(changes).not.toHaveBeenCalled();
  disk.clear();
  await manager.recheckInstalls();
  expect(installed()).toBeNull();
  disk.set('recast', { app: 'recast', version: '0.2.0', location: '/Applications/Recast.app', scope: 'user' });
  await manager.recheckInstalls();
  expect(installed()).toBe('0.2.0');
  expect(changes).toHaveBeenCalledTimes(2);
});

it('uninstalls an app whose files are already gone by cleaning up after it', async () => {
  const { manager, disk, uninstall, installed } = setUp();
  await manager.initialize();
  disk.clear();
  const ended = new Promise((resolve) => { manager.on('operation-change', (operation) => { if (operation.finishedAt) resolve(operation); }); });
  await manager.uninstall('recast', { removeUserData: true });
  expect(await ended).toMatchObject({ kind: 'uninstall', status: 'done', error: null });
  expect(uninstall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ installed: null, removeUserData: true }));
  expect(installed()).toBeNull();
});

it('tells a program that stayed from data that stayed', async () => {
  const { manager, disk, uninstall } = setUp();
  await manager.initialize();
  const ended = () => new Promise((resolve) => { manager.on('operation-change', (operation) => { if (operation.finishedAt) resolve(operation); }); });
  uninstall.mockRejectedValueOnce(new Error('The uninstaller did not finish.'));
  let end = ended();
  await manager.uninstall('recast', { removeUserData: true });
  expect(await end).toMatchObject({ status: 'failed', errorCode: null });
  manager.removeAllListeners('operation-change');
  uninstall.mockImplementationOnce(async () => { disk.clear(); throw new Error('EBUSY'); });
  end = ended();
  await manager.uninstall('recast', { removeUserData: true });
  expect(await end).toMatchObject({ status: 'failed', errorCode: 'user-data', error: 'EBUSY' });
});

it('says so and refreshes when an app to open is gone', async () => {
  const { manager, disk, launch, installed } = setUp();
  await manager.initialize();
  disk.clear();
  await expect(manager.open('recast')).rejects.toThrow('Recast is no longer installed.');
  await vi.waitFor(() => expect(installed()).toBeNull());
  expect(launch).not.toHaveBeenCalled();
});
