import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersistenceHostEvent } from '../../../apps/cast/main/persistence/persistence-protocol';

const state = vi.hoisted(() => ({
  fork: vi.fn(),
  repositories: [] as Array<{ options: { onProgress: (value: object) => void }; close: () => void }>,
}));

vi.mock('electron', () => ({ utilityProcess: { fork: state.fork } }));
vi.mock('@lumacast/persistence-sqlite', () => ({
  CastRepository: class {
    constructor(options: { onProgress: (value: object) => void }) {
      state.repositories.push({ options, close: () => {} });
      options.onProgress({ operation: 'initialize', phase: 'migrating' });
    }
    getSnapshot() { return { saved: true }; }
    close() { state.repositories.at(-1)?.close(); }
  },
}));

const originalParentPort = Object.getOwnPropertyDescriptor(process, 'parentPort');
afterEach(() => {
  if (originalParentPort) Object.defineProperty(process, 'parentPort', originalParentPort);
  else Reflect.deleteProperty(process, 'parentPort');
  vi.restoreAllMocks();
  state.fork.mockReset();
  state.repositories.length = 0;
});

describe('persistence utility process', () => {
  it('requires an Electron parent port', async () => {
    vi.resetModules();
    Object.defineProperty(process, 'parentPort', { configurable: true, value: null });
    await expect(import('../../../apps/cast/main/persistence/persistence-host')).rejects.toThrow('process.parentPort is null');
  });

  it('routes utility messages through the repository and closes it on shutdown', async () => {
    vi.resetModules();
    const events: PersistenceHostEvent[] = [];
    const parent = Object.assign(new EventEmitter(), { postMessage: (event: PersistenceHostEvent) => events.push(event) });
    Object.defineProperty(process, 'parentPort', { configurable: true, value: parent });
    await import('../../../apps/cast/main/persistence/persistence-host');
    parent.emit('message', { data: { type: 'initialize', options: { dbPath: ':memory:' } } });
    parent.emit('message', { data: { type: 'call', requestId: 1, method: 'getSnapshot', args: [] } });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'result', requestId: 1, result: { saved: true } }));
    expect(state.repositories[0]?.options).toMatchObject({ dbPath: ':memory:', onProgress: expect.any(Function) });
    expect(events).toContainEqual({ type: 'progress', progress: { operation: 'initialize', phase: 'migrating' } });
    const close = vi.fn();
    state.repositories[0]!.close = close;
    parent.emit('message', { data: { type: 'shutdown', requestId: 2 } });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'closed', requestId: 2 }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('forwards commands, events, output, exits and unsubscriptions to Electron', async () => {
    const host = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), postMessage: vi.fn(), kill: vi.fn(),
    });
    state.fork.mockReturnValue(host);
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { forkPersistenceHost } = await import('../../../apps/cast/main/persistence/utility-process-transport');
    const transport = forkPersistenceHost('/fake/persistence-host.js');
    expect(state.fork).toHaveBeenCalledWith('/fake/persistence-host.js', [], { serviceName: 'persistence-host', stdio: 'pipe' });
    host.stdout.emit('data', Buffer.from('ready'));
    host.stderr.emit('data', 'warning');
    expect(stdout).toHaveBeenCalledWith('[persistence-host] ready');
    expect(stderr).toHaveBeenCalledWith('[persistence-host] warning');
    const message = vi.fn();
    const exit = vi.fn();
    const removeMessage = transport.onMessage(message);
    const removeExit = transport.onExit(exit);
    transport.postMessage({ type: 'shutdown', requestId: 1 });
    expect(host.postMessage).toHaveBeenCalledWith({ type: 'shutdown', requestId: 1 });
    host.emit('message', { type: 'closed', requestId: 1 });
    host.emit('exit', 0);
    expect(message).toHaveBeenCalledWith({ type: 'closed', requestId: 1 });
    expect(exit).toHaveBeenCalledWith(0);
    removeMessage();
    removeExit();
    host.emit('message', { type: 'ready' });
    host.emit('exit', 1);
    expect(message).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledOnce();
    transport.kill();
    expect(host.kill).toHaveBeenCalledOnce();
  });
});
