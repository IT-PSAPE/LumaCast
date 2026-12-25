import type { IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { registerFluxIpc, type FluxIpcDeps } from '../../../apps/flux/main/ipc';
import { IPC_CHANNELS } from '../../../apps/flux/main/ipc-channels';
import { buildApplicationMenuTemplate } from '../../../apps/flux/main/application-menu';

vi.mock('electron', () => ({ app: {}, Menu: {} }));

it('opens the application menu only at valid points and only for its own window', async () => {
  type Listener = Parameters<FluxIpcDeps['ipc']['handle']>[1];
  const listeners = new Map<string, Listener>();
  const mainFrame = { url: 'file:///app/index.html' };
  const contents = { mainFrame } as unknown as WebContents;
  const showApplicationMenu = vi.fn(async () => {});
  registerFluxIpc({
    ipc: { handle: (channel: string, listener: Listener) => { listeners.set(channel, listener); }, removeHandler: () => {}, on: () => {} },
    assistant: { handlers: {} },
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

it.each(['darwin', 'win32'] as const)('gives every command one place in the %s menu and leaves plain keys to the window', (platform) => {
  const emit = vi.fn();
  const items = (list: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    list.flatMap((item) => (Array.isArray(item.submenu) ? items(item.submenu) : [item]));
  const all = items(buildApplicationMenuTemplate({ platform, isPackaged: true, emit }));
  for (const item of all) if (item.click && !item.label?.startsWith('About')) (item.click as () => void)();
  const commands = emit.mock.calls.map(([command]) => command as string);
  expect(new Set(commands).size).toBe(commands.length);
  expect(commands).toEqual(expect.arrayContaining(['import-photos', 'export', 'auto', 'undo', 'pick', 'rate-5', 'tool-masks', 'assistant', 'recently-removed']));
  for (const { accelerator, registerAccelerator } of all) if (typeof accelerator === 'string' && !accelerator.includes('CmdOrCtrl')) expect(registerAccelerator).toBe(false);
  expect(all.some(({ role }) => role === 'reload')).toBe(false);
});
