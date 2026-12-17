// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { RECOVERY_CHANNELS } from '../../../../apps/cast/main/bridge-channels';
import { createRecoveryStateStore } from '../../../../apps/cast/main/recovery-state';
import { attachUnloadGate } from '../../../../packages/stream-host/src/unload-gate';
import { registerRendererBridgeChannels } from '../../../../apps/cast/main/ipc/renderer-bridge';
import { createPathGrantRegistry } from '../../../../apps/cast/main/path-grants';

const channels = vi.hoisted(() => new Map<string, (event: unknown) => void>());
vi.mock('electron', () => ({ ipcMain: { on: (channel: string, listener: (event: unknown) => void) => channels.set(channel, listener) } }));
vi.mock('../../../../apps/cast/main/security', () => ({ assertTrustedIpcSender: vi.fn() }));
vi.mock('../../../../apps/cast/main/ipc/rpc', () => ({ safeHandle: vi.fn() }));

it('sends root error-boundary reloads through confirmation before blackout and recovery, even without beforeunload', async () => {
  const recoveryState = createRecoveryStateStore();
  const live = { itemRef: { type: 'presentation' as const, id: 'p1' }, playlistEntryId: null, slideId: 's1' };
  const order: string[] = [];
  const contents = Object.assign(new EventEmitter(), {
    reload: () => order.push('reload'), reloadIgnoringCache: vi.fn(), isDestroyed: () => false,
  });
  const confirmReload = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const request = attachUnloadGate(contents as never, {
    confirmReload, flush: async () => { order.push('flush'); }, resume: vi.fn(),
  }, {
    isApproved: () => false, isClosing: () => false, onError: vi.fn(),
    beforeReload: async () => { order.push('blackout'); },
    onReload: () => { order.push('mark'); recoveryState.markRecovered(); },
  });
  let pending: Promise<void> | undefined;
  registerRendererBridgeChannels({
    pathGrants: createPathGrantRegistry(), recoveryState, reloadRenderer: () => (pending = request()),
  });
  const reload = channels.get(RECOVERY_CHANNELS.reloadRenderer)!;
  reload({});
  await pending;
  expect(order).toEqual([]);
  expect(recoveryState.takeRecoveryInfo().recovered).toBe(false);
  recoveryState.reportLiveState(live);
  reload({});
  await pending;
  expect(order).toEqual(['flush', 'blackout', 'mark', 'reload']);
  expect(recoveryState.takeRecoveryInfo()).toEqual({ recovered: true, liveState: live });
});
