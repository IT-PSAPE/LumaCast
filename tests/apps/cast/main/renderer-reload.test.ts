import { describe, expect, it, vi } from 'vitest';
import { createRecoveryStateStore } from '../../../../apps/cast/main/recovery-state';

vi.mock('electron', () => ({ ipcMain: { on: vi.fn(), handle: vi.fn() } }));
vi.mock('../../../../apps/cast/main/security', () => ({ assertTrustedIpcSender: vi.fn() }));
vi.mock('../../../../apps/cast/main/ipc/rpc', () => ({ safeHandle: vi.fn() }));

const { reloadRendererThroughRecovery } = await import('../../../../apps/cast/main/ipc/renderer-bridge');

describe('reloadRendererThroughRecovery', () => {
  it('blacks out NDI, then arms the recovered flag, then reloads so the live slide is restored', async () => {
    const store = createRecoveryStateStore();
    const live = { itemRef: { type: 'presentation' as const, id: 'p1' }, playlistEntryId: null, slideId: 's1' };
    store.reportLiveState(live);
    const order: string[] = [];
    const mark = store.markRecovered.bind(store);
    store.markRecovered = () => { order.push('mark'); mark(); };

    const blackout = async () => { await Promise.resolve(); order.push('blackout'); };
    await expect(reloadRendererThroughRecovery(store, () => order.push('reload'), blackout)).resolves.toBe(true);
    expect(order).toEqual(['blackout', 'mark', 'reload']);
    expect(store.takeRecoveryInfo()).toEqual({ recovered: true, liveState: live });
  });

  it('still reloads when the blackout rejects', async () => {
    const store = createRecoveryStateStore();
    const reload = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(reloadRendererThroughRecovery(store, reload, () => Promise.reject(new Error('ndi down')))).resolves.toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('does nothing without a reload hook', async () => {
    const store = createRecoveryStateStore();
    await expect(reloadRendererThroughRecovery(store, undefined)).resolves.toBe(false);
    expect(store.takeRecoveryInfo().recovered).toBe(false);
  });
});
