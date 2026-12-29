import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { suiteApp, type InstalledApp } from '@lumacast/suite';
import type { PlatformAdapter, PlatformAdapterDeps } from '../../../apps/cloud/main/platform/adapter';
import { createDarwinPlatformAdapter } from '../../../apps/cloud/main/platform/darwin';
import { createLinuxPlatformAdapter } from '../../../apps/cloud/main/platform/linux';
import { createWin32PlatformAdapter } from '../../../apps/cloud/main/platform/win32';
import { downloadArtifact } from '../../../apps/cloud/main/suite/download';
import { OperationQueue } from '../../../apps/cloud/main/suite/operations';

// Real disk work does not advance with the fake clock.
vi.mock('node:fs/promises', async (importOriginal) => ({ ...(await importOriginal<object>()), unlink: vi.fn(async () => {}) }));
vi.mock('../../../apps/cloud/main/suite/download', () => ({ downloadArtifact: vi.fn(async () => {}) }));

beforeEach(() => { vi.useFakeTimers(); vi.mocked(downloadArtifact).mockReset().mockResolvedValue(undefined); });
afterEach(() => { vi.useRealTimers(); });

const installed: InstalledApp = { app: 'cast', version: '0.2.0', scope: 'user', location: '/Applications/LumaCast.app' };
const name = 'LumaCast-0.3.0-win.exe';

/** An open LumaCast whose steps are recorded in order; it closes when asked unless `staysOpen`. */
function setUp(options: { open?: boolean; staysOpen?: boolean; canQuit?: boolean; install?: () => Promise<InstalledApp>; launch?: () => Promise<void> } = {}) {
  const { open = true, staysOpen = false, canQuit = true } = options;
  const steps: string[] = [];
  let running = open;
  vi.mocked(downloadArtifact).mockImplementation(async () => { steps.push(`download while ${running ? 'open' : 'closed'}`); });
  const adapter: PlatformAdapter = {
    platform: 'win32', discover: vi.fn(), installLocations: vi.fn(), systemScopeWritable: vi.fn(), uninstall: vi.fn(), revealPath: vi.fn(),
    isRunning: async () => running,
    install: async () => { steps.push(`install while ${running ? 'open' : 'closed'}`); return options.install ? options.install() : installed; },
    launch: async () => { steps.push('reopen'); await options.launch?.(); },
    ...(canQuit ? { requestQuit: async () => { steps.push('ask to quit'); if (!staysOpen) setTimeout(() => { running = false; }, 2_000); } } : {}),
  };
  const sha512 = Buffer.alloc(64).toString('base64');
  const queue = new OperationQueue({
    adapter, downloadsDir: '/downloads', platform: 'win32', arch: 'x64',
    discover: async () => installed,
    settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [] }) },
    catalog: {
      releasesFor: () => [{
        app: 'cast', version: '0.3.0', tag: 'cast-v0.3.0', publishedAt: null, notesUrl: '', notes: null, legacy: false,
        assets: [{ name, browser_download_url: `https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v0.3.0/${name}`, size: 100 }],
      }],
      metadataFor: async () => ({ version: '0.3.0', files: [{ url: name, sha512, size: 100 }], path: name, sha512, releaseDate: null }),
    },
  });
  const statuses: string[] = [];
  queue.on('change', (operation) => { if (statuses.at(-1) !== operation.status) statuses.push(operation.status); });
  const run = async () => {
    await queue.enqueueInstall({ app: 'cast' });
    await vi.advanceTimersByTimeAsync(90_000);
    return queue.operations()[0]!;
  };
  return { run, steps, statuses, queue };
}

it('downloads while the app is open, then closes, updates and reopens it', async () => {
  const { run, steps, statuses } = setUp();
  expect(await run()).toMatchObject({ kind: 'update', status: 'done', error: null });
  expect(steps).toEqual(['download while open', 'ask to quit', 'install while closed', 'reopen']);
  expect(statuses).toEqual(['queued', 'downloading', 'verifying', 'closing', 'installing', 'done']);
});

it('does not open an app that was closed before the update', async () => {
  const { run, steps, statuses } = setUp({ open: false });
  expect((await run()).status).toBe('done');
  expect(steps).toEqual(['download while closed', 'install while closed']);
  expect(statuses).not.toContain('closing');
});

it('leaves an app alone when it stays open, as a live LumaCast can', async () => {
  const { run, steps } = setUp({ staysOpen: true });
  expect(await run()).toMatchObject({ status: 'failed', errorCode: 'app-running', error: 'LumaCast is still open.' });
  expect(steps).toEqual(['download while open', 'ask to quit']);
});

it('reopens the app when the install fails after closing it', async () => {
  const { run, steps } = setUp({ install: async () => { throw new Error('Installer exited 2'); } });
  expect(await run()).toMatchObject({ status: 'failed', error: 'Installer exited 2' });
  expect(steps.at(-1)).toBe('reopen');
});

it('still counts the update as done when the app cannot be reopened', async () => {
  const { run } = setUp({ launch: async () => { throw new Error('no'); } });
  expect((await run()).status).toBe('done');
});

it('refuses before downloading where the app cannot be asked to quit', async () => {
  const { run, steps } = setUp({ canQuit: false });
  expect(await run()).toMatchObject({ status: 'failed', errorCode: 'app-running' });
  expect(steps).toEqual([]);
});

it('asks politely on macOS and Windows, never by force, and not at all on Linux', async () => {
  const exec = vi.fn(async (file: string, _args: readonly string[]) => (
    { code: 0, stdout: file === 'tasklist' ? '"LumaCast.exe","42","Console","1","90,000 K"' : file === 'powershell' ? '42' : '', stderr: '' }
  ));
  const deps = { env: { homeDir: '/Users/demo', appDataDir: '/data', downloadsDir: '/downloads' }, exec, fs: {} } as unknown as PlatformAdapterDeps;
  await createWin32PlatformAdapter(deps).requestQuit?.(suiteApp('cast'), installed);
  expect(exec).toHaveBeenLastCalledWith('taskkill', ['/PID', '42'], expect.anything());
  await createDarwinPlatformAdapter(deps).requestQuit?.(suiteApp('cast'), installed);
  expect(exec.mock.lastCall?.[0]).toBe('osascript');
  expect(exec.mock.lastCall?.[1].at(-1)).toBe(installed.location);
  expect(createLinuxPlatformAdapter(deps).requestQuit).toBeUndefined();
});

it('changes nothing on disk while paused, then goes on; a paused download can still be cancelled', async () => {
  const { run, steps, queue } = setUp({ open: false });
  queue.pause();
  expect(await run()).toMatchObject({ status: 'queued' });
  expect(steps).toEqual([]);
  vi.mocked(downloadArtifact).mockImplementationOnce(async () => { queue.pause(); });
  queue.resume();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(queue.operations()[0]).toMatchObject({ status: 'downloading' });
  queue.resume();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(queue.operations()[0]).toMatchObject({ status: 'done' });

  vi.mocked(downloadArtifact).mockImplementationOnce(async () => { queue.pause(); });
  const second = await queue.enqueueInstall({ app: 'cast' });
  await vi.advanceTimersByTimeAsync(1_000);
  await queue.cancel(second.id);
  expect(queue.operations()[1]).toMatchObject({ status: 'cancelled' });
  expect(steps).toEqual(['install while closed']);
});
