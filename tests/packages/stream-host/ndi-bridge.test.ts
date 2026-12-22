import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@lumacast/stream-model';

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
