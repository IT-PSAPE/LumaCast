import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { registerFluxIpc, type FluxIpcDeps } from '../../../apps/flux/main/ipc';
import { IPC_CHANNELS } from '../../../apps/flux/main/ipc-channels';

it('opens the application menu only at valid points and only for its own window', async () => {
  type Listener = Parameters<FluxIpcDeps['ipc']['handle']>[1];
  const listeners = new Map<string, Listener>();
  const mainFrame = { url: 'file:///app/index.html' };
  const contents = { mainFrame } as unknown as WebContents;
  const showApplicationMenu = vi.fn(async () => {});
  registerFluxIpc({
    ipc: { handle: (channel: string, listener: Listener) => { listeners.set(channel, listener); }, removeHandler: () => {} },
    getContents: () => contents,
    isTrustedUrl: () => true,
    showApplicationMenu,
  } as unknown as FluxIpcDeps);
  const show = listeners.get(IPC_CHANNELS.showApplicationMenu)!;
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  await show(event, 8, 38);
  expect(showApplicationMenu).toHaveBeenCalledExactlyOnceWith(8, 38);
  for (const args of [['8', 38], [Number.NaN, 0], [-1, 0], [0]]) await expect(show(event, ...args)).rejects.toThrow();
  await expect(show({ ...event, sender: {} } as IpcMainInvokeEvent, 8, 38)).rejects.toThrow('Invalid IPC sender');
  expect(showApplicationMenu).toHaveBeenCalledOnce();
});
