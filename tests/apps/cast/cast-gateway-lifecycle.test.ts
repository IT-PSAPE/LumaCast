import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  castApi, getCastApi, guarded, hasCastApi, optimistic, readProject, reportCastError, setCastErrorReporter,
} from '../../../apps/cast/renderer/runtime/cast-gateway';
import { readableError } from '../../../apps/cast/renderer/runtime/readable-error';

afterEach(() => {
  setCastErrorReporter(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Cast gateway', () => {
  it('looks up the current bridge on every read and supports browser and non-browser hosts', () => {
    vi.stubGlobal('castApi', { getSnapshot: () => 'host' });
    expect(hasCastApi()).toBe(true);
    expect(castApi.getSnapshot()).toBe('host');
    expect('getSnapshot' in castApi).toBe(true);
    expect('missing' in castApi).toBe(false);

    const browser = { castApi: { getSnapshot: () => 'browser' } };
    vi.stubGlobal('window', browser);
    expect(getCastApi()).toBe(browser.castApi);
    expect(castApi.getSnapshot()).toBe('browser');
    browser.castApi = { getSnapshot: () => 'replacement' };
    expect(castApi.getSnapshot()).toBe('replacement');
    delete (browser as Partial<typeof browser>).castApi;
    expect(hasCastApi()).toBe(false);
    expect(castApi.getSnapshot).toBeUndefined();
    expect('getSnapshot' in castApi).toBe(false);
  });

  it('reads the project as text where the bridge offers it', async () => {
    const getSnapshot = vi.fn(async () => ({ slides: ['objects'] }));
    vi.stubGlobal('castApi', { getSnapshot });
    await expect(readProject()).resolves.toEqual({ slides: ['objects'] });
    vi.stubGlobal('castApi', { getSnapshot, getSnapshotText: async () => '{"slides":["text"]}' });
    await expect(readProject()).resolves.toEqual({ slides: ['text'] });
    expect(getSnapshot).toHaveBeenCalledOnce();
  });

  it('reports failures once to the current reporter and leaves newer registrations intact', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = setCastErrorReporter(first);
    const unregisterSecond = setCastErrorReporter(second);
    unregisterFirst();

    const error = new Error('offline');
    expect(await guarded('Read', Promise.resolve(42))).toBe(42);
    expect(await guarded('Load', () => { throw error; })).toBeUndefined();
    expect(second).toHaveBeenCalledExactlyOnceWith({ label: 'Load', message: 'offline', error });
    expect(first).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[castApi] Load failed', error);
    unregisterSecond();
    reportCastError('Save', 'failed');
    expect(second).toHaveBeenCalledTimes(1);
    expect(readableError('failed')).toBe('failed');
    expect(readableError(new Error(''))).toBe('Unknown error');
    expect(readableError(null)).toBe('Unknown error');
  });

  it.each([
    ["Error invoking remote method 'cast:exportBundle': Error: ENOSPC: no space left on device, write", 'The disk is full. Free some space, then try again.'],
    ["Error invoking remote method 'cast:updateElement': Error: database or disk is full", 'The disk is full. Free some space, then try again.'],
    ["EACCES: permission denied, open '/x'", 'This computer does not allow access to that file or folder.'],
    ["ENOENT: no such file or directory, open '/x'", 'The file or folder is no longer there.'],
    ['Error: database is locked', 'Another program is using the file. Close it, then try again.'],
    ["Error invoking remote method 'cast:x': Error: The session is full.", 'The session is full.'],
    ['Could not read ENOENT.txt', 'Could not read ENOENT.txt'],
  ])('says %j without the words of the system', (thrown, shown) => {
    expect(readableError(new Error(thrown.replace(/^Error: /, "Error invoking remote method 'cast:y': Error: ")))).toBe(shown);
  });

  it('applies immediately, keeps successful changes, and rolls back a rejected commit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn();
    setCastErrorReporter(report);
    let value = 'old';
    const apply = () => {
      const before = value;
      value = 'new';
      return () => { value = before; };
    };
    let reject!: (error: Error) => void;
    const pending = optimistic({
      label: 'Rename',
      apply,
      commit: () => new Promise<never>((_resolve, fail) => { reject = fail; }),
    });
    expect(value).toBe('new');
    const error = new Error('denied');
    reject(error);
    expect(await pending).toBeUndefined();
    expect(value).toBe('old');
    expect(report).toHaveBeenCalledExactlyOnceWith({ label: 'Rename', message: 'denied', error });
    expect(await optimistic({ label: 'Rename', apply, commit: async () => 7 })).toBe(7);
    expect(value).toBe('new');
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe('one-shot recovery information', () => {
  it('shares the same in-flight request across mounts and retains its result', async () => {
    vi.resetModules();
    const info = { recovered: true, liveState: null };
    const takeRecoveryInfo = vi.fn(async () => info);
    vi.stubGlobal('castApi', { takeRecoveryInfo });
    const { requestRecoveryInfo } = await import('../../../apps/cast/renderer/runtime/recovery-info');
    const first = requestRecoveryInfo();
    expect(requestRecoveryInfo()).toBe(first);
    expect(await first).toEqual(info);
    expect(await requestRecoveryInfo()).toEqual(info);
    expect(takeRecoveryInfo).toHaveBeenCalledTimes(1);
  });

  it('returns an unrecovered state when the preload has no recovery bridge', async () => {
    vi.resetModules();
    vi.stubGlobal('castApi', {});
    const { requestRecoveryInfo } = await import('../../../apps/cast/renderer/runtime/recovery-info');
    expect(await requestRecoveryInfo()).toEqual({ recovered: false, liveState: null });
  });

  it('retains a failed one-shot request for consumers to handle', async () => {
    vi.resetModules();
    const error = new Error('bridge closed');
    const takeRecoveryInfo = vi.fn(async () => { throw error; });
    vi.stubGlobal('castApi', { takeRecoveryInfo });
    const { requestRecoveryInfo } = await import('../../../apps/cast/renderer/runtime/recovery-info');
    await expect(requestRecoveryInfo()).rejects.toBe(error);
    await expect(requestRecoveryInfo()).rejects.toBe(error);
    expect(takeRecoveryInfo).toHaveBeenCalledTimes(1);
  });
});
