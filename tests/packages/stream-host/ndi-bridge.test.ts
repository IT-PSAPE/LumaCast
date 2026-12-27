import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStreamApi, IPC_CHANNELS } from '@lumacast/stream-model';

const channels = vi.hoisted(() => [] as { port1: { close: () => void }; port2: { close: () => void } }[]);
vi.mock('electron', () => ({
  ipcMain: {}, utilityProcess: {},
  MessageChannelMain: class { port1 = { close: vi.fn() }; port2 = { close: vi.fn() }; constructor() { channels.push(this); } },
}));
vi.mock('../../../packages/stream-host/src/ipc', () => ({ isTrustedInvocation: () => true }));
const { registerNdiIpc } = await import('../../../packages/stream-host/src/ndi-bridge');

class Host extends EventEmitter {
  sent: { command: { requestId: string; type: string }; ports: unknown[] }[] = [];
  kill = vi.fn();
  postMessage(command: { requestId: string; type: string }, ports: unknown[]) { this.sent.push({ command, ports }); }
  answer(value: unknown) { this.emit('message', { requestId: this.sent.at(-1)!.command.requestId, ok: true, value }); }
}

function setup() {
  const hosts: Host[] = [];
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const contents = { postMessage: vi.fn() };
  registerNdiIpc(() => contents as never, () => true, 'host.js', {
    fork: (() => { const host = new Host(); hosts.push(host); return host; }) as never,
    ipc: { handle: (channel: string, handler: never) => handlers.set(channel, handler), removeHandler: vi.fn() } as never,
  });
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: contents }, ...args);
  return { hosts, contents, call };
}
const settings = { senderName: 'test', width: 2, height: 2, frameRateN: 60, frameRateD: 1 };

describe('Stream NDI bridge', () => {
  beforeEach(() => { channels.length = 0; });

  it.each([
    ['receiver', IPC_CHANNELS.ndiStartReceive, { name: 'camera' }, 'native', IPC_CHANNELS.ndiStopReceive],
    ['sender', IPC_CHANNELS.ndiStartSend, settings, 'test', IPC_CHANNELS.ndiStopSend],
  ])('gives each end of the %s port to its owner and stops quietly after a host crash', async (_name, start, input, reply, stop) => {
    const { hosts, contents, call } = setup();
    const starting = call(start, input);
    expect(hosts[0]!.sent[0]!.ports).toEqual([channels[0]!.port2]);
    expect(contents.postMessage).not.toHaveBeenCalled();
    hosts[0]!.answer(reply);
    const id = await starting;
    expect(contents.postMessage).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.ndiMediaPort, id, [channels[0]!.port1]);
    // The renderer sees its port close, and asks to stop, before main sees the exit.
    const stopping = call(stop, id);
    hosts[0]!.emit('exit', 1);
    await expect(stopping).resolves.toBeUndefined();
  });

  it('starts every live receiver while previews run, and refuses only a third preview', async () => {
    const { hosts, call } = setup();
    const start = (bandwidth?: string) => call(IPC_CHANNELS.ndiStartReceive, { name: 'camera' }, false, bandwidth);
    // Nothing is answered yet, so this also covers receivers that are still starting.
    const starting = [start('lowest'), start('lowest'), ...Array.from({ length: 8 }, () => start())];
    const sent = hosts[0]!.sent.map(({ command }) => command);
    expect(sent.map((command) => (command as unknown as { bandwidth: string }).bandwidth)).toEqual(['lowest', 'lowest', ...Array(8).fill('highest')]);
    await expect(start('lowest')).rejects.toThrow('two NDI previews');
    await expect(start('highest')).rejects.toThrow('eight NDI receivers');
    sent.forEach(({ requestId }) => hosts[0]!.emit('message', { requestId, ok: true, value: `native-${requestId}` }));
    const [preview] = await Promise.all(starting);
    await expect(start('lowest')).rejects.toThrow('two NDI previews');
    await expect(start()).rejects.toThrow('eight NDI receivers');
    const stopping = call(IPC_CHANNELS.ndiStopReceive, preview);
    hosts[0]!.answer(undefined);
    await stopping;
    const again = start('lowest');
    hosts[0]!.answer('native-again');
    await expect(again).resolves.toEqual(expect.any(String));
  });

  it('keeps the NDI process while a preview closes slowly, but not for a live receiver', async () => {
    vi.useFakeTimers();
    try {
      const { hosts, call } = setup();
      const open = async (bandwidth: string) => {
        const starting = call(IPC_CHANNELS.ndiStartReceive, { name: 'camera' }, false, bandwidth);
        hosts[0]!.answer(`native-${bandwidth}`);
        return starting;
      };
      const [preview, live] = [await open('lowest'), await open('highest')];
      const closing = call(IPC_CHANNELS.ndiStopReceive, preview);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(hosts[0]!.kill).not.toHaveBeenCalled();
      hosts[0]!.answer(undefined);
      await closing;
      const stopping = call(IPC_CHANNELS.ndiStopReceive, live);
      await vi.advanceTimersByTimeAsync(20_000);
      await stopping;
      expect(hosts[0]!.kill).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('is asked for a preview through the window API', () => {
    const invoke = vi.fn();
    const ipcRenderer = { invoke, on: vi.fn(), send: vi.fn(), removeListener: vi.fn() };
    const api = createStreamApi({ ipcRenderer: ipcRenderer as never, getPathForFile: () => '', platform: 'win32' });
    void api.ndi!.startReceive({ name: 'camera' }, false, 'lowest');
    expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.ndiStartReceive, { name: 'camera' }, false, 'lowest');
  });

  it.each(['low', 0, null, {}])('refuses the receive bandwidth %j before it reaches the host', async (bandwidth) => {
    const { hosts, call } = setup();
    await expect(call(IPC_CHANNELS.ndiStartReceive, { name: 'camera' }, false, bandwidth)).rejects.toThrow('bandwidth must be highest or lowest');
    expect(hosts).toEqual([]);
  });

  it('closes both ports when the host refuses or exits during a start', async () => {
    const { hosts, contents, call } = setup();
    const starting = call(IPC_CHANNELS.ndiStartReceive, { name: 'camera' });
    hosts[0]!.emit('exit', 1);
    await expect(starting).rejects.toThrow('exited');
    expect(channels[0]!.port1.close).toHaveBeenCalledOnce();
    expect(channels[0]!.port2.close).toHaveBeenCalledOnce();
    expect(contents.postMessage).not.toHaveBeenCalled();
  });

  it('replaces the host when the window closes before taking its port', async () => {
    const { hosts, contents, call } = setup();
    contents.postMessage.mockImplementationOnce(() => { throw new Error('destroyed'); });
    const starting = call(IPC_CHANNELS.ndiStartSend, settings);
    hosts[0]!.answer('test');
    await expect(starting).rejects.toThrow('destroyed');
    expect(hosts[0]!.kill).toHaveBeenCalledOnce();
    const again = call(IPC_CHANNELS.ndiStartSend, settings);
    hosts[1]!.answer('test');
    await expect(again).resolves.toEqual(expect.any(String));
  });
});
