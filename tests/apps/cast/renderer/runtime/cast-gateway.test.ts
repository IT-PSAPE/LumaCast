import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  castApi,
  errorMessage,
  guarded,
  hasCastApi,
  optimistic,
  reportCastError,
  setCastErrorReporter,
} from '../../../../../apps/cast/renderer/runtime/cast-gateway';

function setBridge(value: unknown) {
  (window as unknown as { castApi?: unknown }).castApi = value;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  setBridge(undefined);
  setCastErrorReporter(null);
  vi.restoreAllMocks();
});

describe('castApi gateway access', () => {
  it('reads window.castApi lazily on every access', () => {
    expect(hasCastApi()).toBe(false);
    expect(castApi.platform).toBeUndefined();
    const first = vi.fn();
    setBridge({ platform: 'darwin', createTimer: first });
    expect(hasCastApi()).toBe(true);
    expect(castApi.platform).toBe('darwin');
    const second = vi.fn();
    setBridge({ createTimer: second });
    void (castApi.createTimer as unknown as () => void)();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('reports `in` membership against the live bridge', () => {
    expect('reloadRenderer' in castApi).toBe(false);
    setBridge({ reloadRenderer: vi.fn() });
    expect('reloadRenderer' in castApi).toBe(true);
  });
});

describe('error reporting', () => {
  it('formats unknown rejection values', () => {
    expect(errorMessage(new Error('x'))).toBe('x');
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage(undefined)).toBe('Unknown error');
    expect(errorMessage(new Error(''))).toBe('Unknown error');
  });

  it('logs and forwards to the registered reporter, and unregisters cleanly', () => {
    const reporter = vi.fn();
    const unregister = setCastErrorReporter(reporter);
    reportCastError('Delete theme', new Error('locked'));
    expect(reporter).toHaveBeenCalledWith(expect.objectContaining({ label: 'Delete theme', message: 'locked' }));
    unregister();
    reportCastError('Delete theme', new Error('again'));
    expect(reporter).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it('guarded resolves the value, or undefined after reporting a rejection', async () => {
    const reporter = vi.fn();
    setCastErrorReporter(reporter);
    await expect(guarded('ok', Promise.resolve(7))).resolves.toBe(7);
    await expect(guarded('bad', () => Promise.reject(new Error('nope')))).resolves.toBeUndefined();
    expect(reporter).toHaveBeenCalledTimes(1);
  });
});

describe('optimistic', () => {
  it('applies first and keeps the change when the commit succeeds', async () => {
    const order: string[] = [];
    const result = await optimistic({
      label: 'Rename',
      apply: () => { order.push('apply'); return () => order.push('rollback'); },
      commit: async () => { order.push('commit'); return 'done'; },
    });
    expect(result).toBe('done');
    expect(order).toEqual(['apply', 'commit']);
  });

  it('rolls back and reports once when the commit rejects', async () => {
    const reporter = vi.fn();
    setCastErrorReporter(reporter);
    const rollback = vi.fn();
    const result = await optimistic({
      label: 'Rename',
      apply: () => rollback,
      commit: () => Promise.reject(new Error('conflict')),
    });
    expect(result).toBeUndefined();
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(reporter).toHaveBeenCalledTimes(1);
  });
});
