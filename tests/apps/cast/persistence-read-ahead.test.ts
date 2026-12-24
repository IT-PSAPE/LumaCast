import { describe, expect, it, vi } from 'vitest';
import type { PersistenceServiceLike } from '../../../apps/cast/main/persistence/persistence-protocol';
import { readAhead } from '../../../apps/cast/main/persistence/read-ahead';

function setup() {
  let reads = 0;
  const service = {
    getSnapshot: vi.fn(async () => ({ read: reads += 1 })),
    listTimers: vi.fn(async () => []),
    createPlaylist: vi.fn(async (name: string) => name),
  };
  return { service, ahead: readAhead(service as unknown as PersistenceServiceLike) };
}

describe('readAhead', () => {
  it('reads before it is asked and answers the first read only', async () => {
    const { service, ahead } = setup();
    expect(service.getSnapshot).toHaveBeenCalledOnce();
    await ahead.listTimers();
    await expect(ahead.getSnapshot()).resolves.toEqual({ read: 1 });
    expect(service.getSnapshot).toHaveBeenCalledOnce();
    await expect(ahead.getSnapshot()).resolves.toEqual({ read: 2 });
  });

  it('reads again once something has been written', async () => {
    const { service, ahead } = setup();
    await expect(ahead.createPlaylist('Sunday')).resolves.toBe('Sunday');
    expect(service.createPlaylist).toHaveBeenCalledWith('Sunday');
    await expect(ahead.getSnapshot()).resolves.toEqual({ read: 2 });
  });

  it.each([true, false])('reads again after a failed early read (settled before it is asked: %s)', async (settled) => {
    const getSnapshot = vi.fn(async (): Promise<unknown> => ({ read: 'again' })).mockRejectedValueOnce(new Error('locked'));
    const ahead = readAhead({ getSnapshot } as unknown as PersistenceServiceLike);
    if (settled) await new Promise((resolve) => setImmediate(resolve));
    await expect(ahead.getSnapshot()).resolves.toEqual({ read: 'again' });
    expect(getSnapshot).toHaveBeenCalledTimes(2);
  });
});
