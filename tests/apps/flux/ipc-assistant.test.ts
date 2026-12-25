import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { AGENT_CHANNELS, PROVIDER_KEY_ORIGINS } from '@lumacast/agent-model';
import { expect, it, vi } from 'vitest';
import { registerFluxIpc, type FluxIpcDeps } from '../../../apps/flux/main/ipc';
import { ASSISTANT_CHANNELS } from '../../../apps/flux/main/ipc-channels';
import { navigationPolicy } from '../../../apps/flux/main/window';
import { PROVIDER_COPY } from '../../../packages/agent-chat/src/settings/provider-copy';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '', getAppPath: () => '' }, BrowserWindow: class {}, Menu: {}, dialog: {}, nativeTheme: {}, shell: {} }));

function register() {
  const invoked = new Map<string, Parameters<FluxIpcDeps['ipc']['handle']>[1]>(), heard = new Map<string, Parameters<FluxIpcDeps['ipc']['on']>[1]>();
  const mainFrame = { url: 'file:///app/index.html' }, contents = { mainFrame } as unknown as WebContents;
  const calls = Object.fromEntries(Object.keys(AGENT_CHANNELS).map((method) => [method, vi.fn(async () => method)]));
  const assistant = { handlers: calls, answer: vi.fn(), setOnScreen: vi.fn(), dropped: vi.fn() };
  const dispose = registerFluxIpc({
    ipc: { handle: (channel: string, run: never) => { invoked.set(channel, run); }, removeHandler: (channel: string) => { invoked.delete(channel); }, on: (channel: string, run: never) => { heard.set(channel, run); }, removeAllListeners: (channel: string) => { heard.delete(channel); } },
    getContents: () => contents, isTrustedUrl: (url: string) => url.startsWith('file:'), assistant,
  } as unknown as FluxIpcDeps);
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent & IpcMainEvent;
  return { invoked, heard, calls, assistant, dispose, event };
}

it('answers every call of the assistant, and only from its own window', async () => {
  const { invoked, heard, calls, assistant, dispose, event } = register();
  const strangers = [{ ...event, sender: {} }, { ...event, senderFrame: { url: 'file:///app/index.html' } }, { ...event, senderFrame: null }] as (IpcMainInvokeEvent & IpcMainEvent)[];
  for (const [method, channel] of Object.entries(AGENT_CHANNELS)) {
    for (const stranger of strangers) await expect(invoked.get(channel)!(stranger, {})).rejects.toThrow('Invalid IPC sender');
    expect(calls[method]).not.toHaveBeenCalled();
    await expect(invoked.get(channel)!(event, { id: 1 })).resolves.toBe(method);
    expect(calls[method]).toHaveBeenCalledExactlyOnceWith(event, { id: 1 });
  }
  for (const stranger of strangers) heard.get(ASSISTANT_CHANNELS.dropped)!(stranger, '/private/file');
  expect(assistant.dropped).not.toHaveBeenCalled();
  heard.get(ASSISTANT_CHANNELS.dropped)!(event, '/photos/one.jpg');
  expect(assistant.dropped).toHaveBeenCalledExactlyOnceWith('/photos/one.jpg');
  await expect(invoked.get(ASSISTANT_CHANNELS.answer)!(event, 'a', 'yes')).rejects.toThrow();
  await invoked.get(ASSISTANT_CHANNELS.answer)!(event, 'a', 'allow-once');
  expect(assistant.answer).toHaveBeenCalledExactlyOnceWith('a', 'allow-once');
  dispose();
  expect(invoked.size + heard.size).toBe(0);
});

it('opens the pages where providers give out keys, and no others', () => {
  const pages = PROVIDER_COPY.flatMap(({ keyPage }) => (keyPage ? [keyPage.url] : []));
  expect(pages).toHaveLength(PROVIDER_KEY_ORIGINS.length);
  for (const page of pages) expect(navigationPolicy.isApprovedExternalUrl(page)).toBe(true);
  expect(navigationPolicy.isApprovedExternalUrl('https://example.com/')).toBe(false);
});
