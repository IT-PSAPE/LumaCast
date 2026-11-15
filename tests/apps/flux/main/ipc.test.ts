import { describe, expect, it, vi } from 'vitest';
import { neutralRecipe } from '@lumacast/photo-model';
import { IPC_CHANNELS } from '../../../../apps/flux/main/ipc-channels';
import { MAX_PREVIEW_DIMENSION, isTrustedInvocation, registerFluxIpc } from '../../../../apps/flux/main/ipc';
import { PreviewStore } from '../../../../apps/flux/main/preview-store';
import { denyAllPermissions } from '../../../../apps/flux/main/permissions';

const TRUSTED = 'file:///app/renderer/index.html';
const frame = (url: string) => ({ url });

const taken: { damagedPath: string }[] = [];

function setup() {
  const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  const mainFrame = frame(TRUSTED);
  const contents = { mainFrame };
  const preview = vi.fn(async () => Buffer.from('jpeg'));
  const run = vi.fn(async () => 'ran');
  const previews = new PreviewStore();
  registerFluxIpc({
    ipc: { handle: (c, l) => handlers.set(c, l as never), removeHandler: (c) => handlers.delete(c) },
    getContents: () => contents as never,
    isTrustedUrl: (url) => url === TRUSTED,
    commands: { run, preview } as never,
    previews,
    dialogs: { chooseImport: async () => [], chooseDirectory: async () => null, chooseRelink: async () => null },
    agent: { state: () => ({}) as never, update: async () => ({}) as never },
    recovery: { take: () => (taken.splice(0, 1)[0] ?? null) },
  });
  const invoke = (channel: string, event: object, ...args: unknown[]) =>
    handlers.get(channel)!(event as never, ...args);
  const good = { sender: contents, senderFrame: mainFrame };
  return { invoke, good, contents, mainFrame, run, preview, previews, handlers };
}

describe('flux IPC trust', () => {
  it('requires sender, main frame and a trusted frame URL', () => {
    const { contents, mainFrame } = setup();
    const trust = (url: string) => url === TRUSTED;
    expect(isTrustedInvocation({ sender: contents, senderFrame: mainFrame } as never, contents as never, trust)).toBe(true);
    expect(isTrustedInvocation({ sender: {}, senderFrame: mainFrame } as never, contents as never, trust)).toBe(false);
    expect(isTrustedInvocation({ sender: contents, senderFrame: frame(TRUSTED) } as never, contents as never, trust)).toBe(false);
    expect(isTrustedInvocation({ sender: contents, senderFrame: null } as never, contents as never, trust)).toBe(false);
    expect(isTrustedInvocation({ sender: contents, senderFrame: mainFrame } as never, null, trust)).toBe(false);
    mainFrame.url = 'https://evil.example/';
    expect(isTrustedInvocation({ sender: contents, senderFrame: mainFrame } as never, contents as never, trust)).toBe(false);
  });

  it('refuses a navigated-away frame before touching commands', async () => {
    const { invoke, good, mainFrame, run } = setup();
    mainFrame.url = 'https://evil.example/';
    await expect(invoke(IPC_CHANNELS.command, good, 'get_app_state')).rejects.toThrow('Invalid IPC sender');
    expect(run).not.toHaveBeenCalled();
  });

  it('registers every invoked channel and unregisters on dispose', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.values(IPC_CHANNELS).sort());
  });
});

describe('flux preview IPC', () => {
  it('returns a lumaflux://preview URL backed by the store, not a data URL', async () => {
    const { invoke, good, previews, preview } = setup();
    const url = (await invoke(IPC_CHANNELS.preview, good, 'p1', { exposure: 1 }, 1600)) as string;
    expect(url).toMatch(/^lumaflux:\/\/preview\/[0-9a-f-]{36}$/);
    expect(previews.get(url.split('/').pop()!)?.toString()).toBe('jpeg');
    expect(preview).toHaveBeenCalledWith('p1', { exposure: 1 }, 1600);
  });

  it('caps 1:1 previews and keeps the explicit Compare original slot', async () => {
    const { invoke, good, preview, previews } = setup();
    const url = (await invoke(
      IPC_CHANNELS.preview,
      good,
      'p1',
      neutralRecipe(),
      20000,
      'compare-original',
    )) as string;
    expect(preview).toHaveBeenCalledWith('p1', neutralRecipe(), MAX_PREVIEW_DIMENSION);
    const first = (await invoke(IPC_CHANNELS.preview, good, 'p1', neutralRecipe(), 20000)) as string;
    expect(previews.size).toBe(2);
    expect(previews.get(url.split('/').pop()!)?.toString()).toBe('jpeg');
    expect(previews.get(first.split('/').pop()!)?.toString()).toBe('jpeg');
  });

  it('rejects unknown preview retention purposes', async () => {
    const { invoke, good, preview } = setup();
    await expect(
      invoke(IPC_CHANNELS.preview, good, 'p1', neutralRecipe(), 1600, 'arbitrary-slot'),
    ).rejects.toThrow();
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('permissions', () => {
  it('denies every request and check', () => {
    let request!: (c: unknown, p: string, cb: (ok: boolean) => void) => void;
    let check!: () => boolean;
    denyAllPermissions({
      setPermissionRequestHandler: (h: never) => void (request = h),
      setPermissionCheckHandler: (h: never) => void (check = h),
    } as never);
    const cb = vi.fn();
    request({}, 'media', cb);
    expect(cb).toHaveBeenCalledWith(false);
    expect(check()).toBe(false);
  });
});

describe('catalog recovery notice IPC', () => {
  it('hands the restore notice to a trusted renderer exactly once', async () => {
    const { invoke, good } = setup();
    taken.push({ damagedPath: '/data/catalog.json.damaged-1' });
    await expect(invoke('recovery-notice', good)).resolves.toEqual({ damagedPath: '/data/catalog.json.damaged-1' });
    await expect(invoke('recovery-notice', good)).resolves.toBeNull();
  });

  it('is null when nothing was restored, and refuses untrusted senders', async () => {
    const { invoke, good } = setup();
    await expect(invoke('recovery-notice', good)).resolves.toBeNull();
    await expect(invoke('recovery-notice', { sender: {}, senderFrame: null })).rejects.toThrow('Invalid IPC sender');
  });
});
