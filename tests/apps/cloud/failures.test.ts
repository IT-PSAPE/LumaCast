import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InstalledApp, SuiteAppDescriptor } from '@lumacast/suite';
import { BackgroundUpdateMonitor, FAILED_CHECK_DELAYS_MS } from '../../../apps/cloud/main/background-updates';
import { plainInvokeError } from '../../../apps/cloud/main/invoke-error';
import { SuiteManager } from '../../../apps/cloud/main/suite/suite-manager';
import type { SuiteOverview } from '../../../apps/cloud/shared/desktop-api';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("shows what main said, without Electron's wrapping", () => {
  expect(plainInvokeError(new Error("Error invoking remote method 'suite-open': Error: Recast is no longer installed.")).message).toBe('Recast is no longer installed.');
  expect(plainInvokeError(new Error("Error invoking remote method 'suite-open': AppRunningError: Recast is still open.")).message).toBe('Recast is still open.');
  expect(plainInvokeError('Something else').message).toBe('Something else');
});

const flux: InstalledApp = { app: 'flux', version: '0.12.2', location: '/Applications/Lumaflux.app', scope: 'user' };

function manager(discover: (app: SuiteAppDescriptor) => Promise<InstalledApp | null>, launch = vi.fn(async () => {})) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const suite = new SuiteManager({
    settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [{ app: 'flux', bundleId: 'app.lumaflux.desktop', grantedAt: '2026-12-20T10:00:00Z' }] }) },
    catalog: { status: 'ready', fetchedAt: null, error: null, releasesFor: () => [] },
    adapter: { installLocations: () => ({ user: '', system: '' }), systemScopeWritable: async () => true, discover, launch, isRunning: async () => false },
    platform: 'darwin', arch: 'arm64', packaged: true, selfVersion: '0.3.0', selfLocation: '/Applications/LumaCloud.app', selfUpdate: () => ({ status: 'idle' }), downloadsDir: '/tmp', log,
  } as unknown as ConstructorParameters<typeof SuiteManager>[0]);
  return { suite, log };
}

it('still lists every app when one cannot be looked up, with its last known state', async () => {
  let blocked = false;
  const { suite, log } = manager(async (app) => {
    if (app.id !== 'flux') return null;
    if (blocked) throw new Error('blocked by policy');
    return flux;
  });
  await suite.initialize();
  blocked = true;
  await suite.recheckInstalls();
  expect(suite.overview().apps.map((state) => state.app)).toEqual(['cloud', 'cast', 'flux', 'recast']);
  expect(suite.overview().apps.find((state) => state.app === 'flux')?.installed).toEqual(flux);
  expect(log.error).toHaveBeenCalledWith('scan.failed', expect.objectContaining({ app: 'flux', message: 'blocked by policy' }));
});

it('explains an app that does not start, and logs why', async () => {
  const { suite, log } = manager(async () => flux, vi.fn(async () => { throw new Error('spawn EACCES'); }));
  await expect(suite.open('flux')).rejects.toThrow('Lumaflux did not start. Its files may be damaged or blocked; installing it again can help.');
  expect(log.error).toHaveBeenCalledWith('open.failed', expect.objectContaining({ app: 'flux', message: 'spawn EACCES' }));
});

it('checks again soon after a failed check, a few times, and only in the background', async () => {
  const overview = (status: string) => ({ catalog: { status, fetchedAt: null, error: null }, apps: [] }) as unknown as SuiteOverview;
  const refresh = vi.fn(async () => overview('error'));
  const monitor = new BackgroundUpdateMonitor({ refresh, notify: vi.fn(), initialOverview: overview('idle') });
  await monitor.checkNow();
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(refresh).toHaveBeenCalledTimes(1);

  monitor.setEnabled(true);
  await monitor.checkNow();
  await vi.advanceTimersByTimeAsync(FAILED_CHECK_DELAYS_MS.reduce((sum, delay) => sum + delay, 0));
  expect(refresh).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
  expect(refresh).toHaveBeenCalledTimes(5);

  // Checks by hand do not use up the ones in the background.
  for (let count = 0; count < 4; count += 1) await monitor.checkNow();
  await vi.advanceTimersByTimeAsync(FAILED_CHECK_DELAYS_MS[0]!);
  expect(refresh).toHaveBeenCalledTimes(10);
  monitor.stop();
  refresh.mockClear();
  monitor.setEnabled(true);

  // The next regular check starts over; a success ends the extra ones.
  refresh.mockResolvedValueOnce(overview('error')).mockResolvedValue(overview('ready'));
  await vi.advanceTimersByTimeAsync(7 * 60 * 60_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  monitor.stop();
});
