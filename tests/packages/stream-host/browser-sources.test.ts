import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@lumacast/stream-model';
import { BrowserSourceManager } from '../../../packages/stream-host/src/browser-sources';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
vi.mock('@lumacast/desktop', () => ({ createSecureWebPreferences: () => ({}) }));

const id = 'abcdef01-2345-6789-abcd-ef0123456789';
const token = '00000000-0000-4000-8000-000000000001';

function fixture() {
  const webContents = Object.assign(new EventEmitter(), {
    session: Object.assign(new EventEmitter(), { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }),
    setAudioMuted: vi.fn(), setBackgroundThrottling: vi.fn(), setFrameRate: vi.fn(),
    setWindowOpenHandler: vi.fn(), invalidate: vi.fn(), isDestroyed: () => false,
  });
  const window = { webContents, loadURL: vi.fn().mockResolvedValue(undefined), isDestroyed: () => false, destroy: vi.fn() };
  const send = vi.fn();
  const manager = new BrowserSourceManager(() => ({ isDestroyed: () => false, send }) as never, () => window as never);
  return { manager, window, webContents, send };
}

it('applies requested rates without reloading, throttles inactive pages, and invalidates on return', async () => {
  const { manager, window, webContents } = fixture();
  await manager.create(id, 'https://example.com/', 1920, 1080, token);
  const activity = { active: true, programActive: true, resetOnEntry: false, frameRate: 29.97 };
  await manager.setActivity(id, activity);
  expect(webContents.setFrameRate).toHaveBeenLastCalledWith(30);
  await manager.setActivity(id, { ...activity, frameRate: 120 });
  expect(webContents.setFrameRate).toHaveBeenLastCalledWith(120);
  await manager.setActivity(id, { ...activity, active: false, programActive: false });
  expect(webContents.setFrameRate).toHaveBeenLastCalledWith(1);
  expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  await manager.setActivity(id, activity);
  expect(webContents.invalidate).toHaveBeenCalledOnce();
  expect(window.loadURL).toHaveBeenCalledOnce();
  for (const frameRate of [0, 241, NaN, Infinity, '60']) {
    await expect(manager.setActivity(id, { ...activity, frameRate })).rejects.toThrow('Invalid browser source activity');
  }
  manager.closeAll();
});

it('sends at most one frame until its matching acknowledgement', async () => {
  const { manager, webContents, send } = fixture();
  await manager.create(id, 'https://example.com/', 1920, 1080, token);
  const images = [1, 2, 3].map((value) => ({ isEmpty: () => false, toJPEG: vi.fn(() => Buffer.from([value])) }));
  for (const image of images) webContents.emit('paint', {}, {}, image);
  expect(send).toHaveBeenCalledOnce();
  const [channel, sourceId, frame, sequence, sessionToken] = send.mock.calls[0];
  expect(channel).toBe(IPC_CHANNELS.browserSourceFrame);
  expect(sourceId).toBe(id);
  expect(sessionToken).toBe(token);
  expect([...new Uint8Array(frame)]).toEqual([1]);
  manager.acknowledgeFrame(id, sequence);
  expect(send).toHaveBeenCalledTimes(2);
  expect([...new Uint8Array(send.mock.calls[1][2])]).toEqual([3]);
  expect(images[1].toJPEG).not.toHaveBeenCalled();
  manager.closeAll();
});

it('resumes a reused page when the old renderer never acknowledged its frame', async () => {
  const { manager, window, webContents, send } = fixture();
  await manager.create(id, 'https://example.com/', 1280, 720, token);
  const image = { isEmpty: () => false, toJPEG: () => Buffer.from([1]) };
  webContents.emit('paint', {}, {}, image);
  const previousSequence = send.mock.calls[0][3] as number;
  await manager.create(id, 'https://example.com/', 1280, 720, token);
  expect(window.loadURL).toHaveBeenCalledOnce();
  expect(webContents.invalidate).toHaveBeenCalledOnce();
  webContents.emit('paint', {}, {}, image);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][4]).toBe(token);
  manager.acknowledgeFrame(id, previousSequence);
  webContents.emit('paint', {}, {}, image);
  expect(send).toHaveBeenCalledTimes(2);
  manager.closeAll();
});

it('opens a new page when a different session owns the same source', async () => {
  const { manager, window, webContents, send } = fixture();
  await manager.create(id, 'https://example.com/', 1280, 720, token);
  const replacement = '00000000-0000-4000-8000-000000000002';
  await manager.create(id, 'https://example.com/', 1280, 720, replacement);
  expect(window.destroy).toHaveBeenCalledOnce();
  expect(window.loadURL).toHaveBeenCalledTimes(2);
  webContents.emit('paint', {}, {}, { isEmpty: () => false, toJPEG: () => Buffer.from([1]) });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][4]).toBe(replacement);
  manager.closeAll();
});

it('rejects malformed session tokens before creating a window', async () => {
  const { manager, window } = fixture();
  for (const invalid of [undefined, '', 'other', 123]) {
    await expect(manager.create(id, 'https://example.com/', 1280, 720, invalid)).rejects.toThrow('Invalid browser source session');
  }
  expect(window.loadURL).not.toHaveBeenCalled();
});

it('refuses downloads, once for all pages that share the session', async () => {
  const { manager, webContents } = fixture();
  await manager.create(id, 'https://example.com/', 1280, 720, token);
  await manager.create('bbcdef01-2345-6789-abcd-ef0123456789', 'https://example.org/', 1280, 720, token);
  expect(webContents.session.listenerCount('will-download')).toBe(1);
  const event = { preventDefault: vi.fn() };
  webContents.session.emit('will-download', event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  manager.closeAll();
});
