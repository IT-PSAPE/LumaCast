import { afterEach, describe, expect, it, vi } from 'vitest';
import { getApi, MISSING_BRIDGE_MESSAGE } from '../../../../apps/chord/renderer/api';

afterEach(() => {
  vi.unstubAllEnvs();
  delete (window as { lumachord?: unknown }).lumachord;
});

describe('getApi', () => {
  it('returns the preload bridge when present, in any build', () => {
    const bridge = { marker: 'real' };
    (window as { lumachord?: unknown }).lumachord = bridge;
    vi.stubEnv('DEV', false);
    expect(getApi()).toBe(bridge);
  });

  it('falls back to the in-memory mock in development and tests', async () => {
    vi.stubEnv('DEV', true);
    const api = getApi();
    await expect(api.listRecovery()).resolves.toEqual([]);
    expect(getApi()).toBe(api);
  });

  it('fails loudly instead of running on the mock in a production build', () => {
    vi.stubEnv('DEV', false);
    expect(() => getApi()).toThrow(MISSING_BRIDGE_MESSAGE);
  });
});
