import { expect, it, vi } from 'vitest';
import { createIpcHandlers, type IpcEffects, type IpcSelfUpdater, type IpcSuiteManager } from '../../../apps/cloud/main/ipc';
import { IPC_CHANNELS } from '../../../apps/cloud/main/ipc-channels';

vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {}, ipcMain: {}, Menu: {}, nativeTheme: {}, shell: {} }));

it('opens the application menu only at valid points', async () => {
  const showApplicationMenu = vi.fn(async () => {});
  const handlers = createIpcHandlers({} as IpcSuiteManager, {} as IpcSelfUpdater, { showApplicationMenu } as unknown as IpcEffects);
  const show = handlers[IPC_CHANNELS.showApplicationMenu];
  await show(8, 38);
  expect(showApplicationMenu).toHaveBeenCalledExactlyOnceWith(8, 38);
  for (const args of [['8', 38], [Number.NaN, 0], [-1, 0], [0]]) await expect(show(...args)).rejects.toThrow();
  expect(showApplicationMenu).toHaveBeenCalledOnce();
});
