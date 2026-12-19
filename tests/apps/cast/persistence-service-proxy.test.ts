import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PersistenceServiceProxy,
  type PersistenceHostTransport,
} from '../../../apps/cast/main/persistence/persistence-service-proxy';
import type {
  PersistenceHostCommand,
  PersistenceHostEvent,
} from '../../../apps/cast/main/persistence/persistence-protocol';

const repositoryOptions = { dbPath: ':memory:', userDataPath: '/test', documentsPath: '/test', seed: false };

class Host implements PersistenceHostTransport {
  readonly sent: PersistenceHostCommand[] = [];
  readonly kill = vi.fn();
  private message: (event: PersistenceHostEvent) => void = () => {};
  private exit: (code: number | null) => void = () => {};
  failSend: unknown = null;

  postMessage(command: PersistenceHostCommand) {
    if (this.failSend) throw this.failSend;
    this.sent.push(command);
  }
  onMessage(listener: (event: PersistenceHostEvent) => void) {
    this.message = listener;
    return () => { this.message = () => {}; };
  }
  onExit(listener: (code: number | null) => void) {
    this.exit = listener;
    return () => { this.exit = () => {}; };
  }
  receive(event: PersistenceHostEvent) { this.message(event); }
  exited(code: number | null) { this.exit(code); }
}

afterEach(() => vi.useRealTimers());

describe('persistence service transport', () => {
  it('queues cloned edits until ready and correlates results and errors by request id', async () => {
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    expect(host.sent).toEqual([{ type: 'initialize', options: repositoryOptions }]);
    const patch = { title: 'Original' };
    const first = service.renamePlaylist('playlist', patch.title);
    patch.title = 'Changed';
    const second = service.getSnapshot();
    expect(host.sent).toHaveLength(1);
    host.receive({ type: 'ready' });
    expect(host.sent.slice(1)).toEqual([
      { type: 'call', requestId: 1, method: 'renamePlaylist', args: ['playlist', 'Original'] },
      { type: 'call', requestId: 2, method: 'getSnapshot', args: [] },
    ]);
    host.receive({ type: 'result', requestId: 99, result: 'late' });
    host.receive({ type: 'error', requestId: 99, error: { name: 'Error', message: 'late' } });
    host.receive({ type: 'error', requestId: 2, error: { name: 'DatabaseError', message: 'locked', code: 'SQLITE_BUSY' } });
    host.receive({ type: 'result', requestId: 1, result: { saved: true } });
    await expect(first).resolves.toEqual({ saved: true });
    await expect(second).rejects.toMatchObject({ name: 'DatabaseError', message: 'locked', code: 'SQLITE_BUSY' });
    const closing = service.destroy();
    expect(host.sent.at(-1)).toEqual({ type: 'shutdown', requestId: 3 });
    host.receive({ type: 'closed', requestId: 88 });
    expect(host.kill).not.toHaveBeenCalled();
    host.receive({ type: 'closed', requestId: 3 });
    await closing;
    expect(host.kill).toHaveBeenCalledOnce();
    expect(service.destroy()).toBe(closing);
  });

  it('clones object arguments before queuing and rejects non-cloneable input without breaking the host', async () => {
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    const changes = { name: 'Before' };
    const edit = service.updateStage(changes as never);
    changes.name = 'After';
    await expect(service.applyPatch((() => {}) as never)).rejects.toThrow('applyPatch arguments is not structured clone-safe');
    host.receive({ type: 'ready' });
    expect(host.sent[1]).toMatchObject({ method: 'updateStage', args: [{ name: 'Before' }] });
    host.receive({ type: 'result', requestId: 1, result: {} });
    await edit;
    const closing = service.destroy();
    host.receive({ type: 'closed', requestId: 2 });
    await closing;
  });

  it('replays progress to new listeners and isolates listener failures', async () => {
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    host.receive({ type: 'progress', progress: { operation: 'initialize', phase: 'opening' } });
    const listener = vi.fn();
    const unsubscribe = service.onProgress(listener);
    service.onProgress(() => { throw new Error('view detached'); });
    expect(listener).toHaveBeenCalledWith({ operation: 'initialize', phase: 'opening' });
    host.receive({ type: 'progress', requestId: 4, progress: { operation: 'restoreFromSnapshot', phase: 'running' } });
    expect(listener).toHaveBeenLastCalledWith({ operation: 'restoreFromSnapshot', phase: 'running', requestId: 4 });
    unsubscribe();
    host.receive({ type: 'progress', progress: { operation: 'initialize', phase: 'ready' } });
    expect(listener).toHaveBeenCalledTimes(2);
    host.receive({ type: 'ready' });
    const closing = service.destroy();
    host.receive({ type: 'closed', requestId: 1 });
    await closing;
  });

  it('drains accepted work before shutdown even when destroy is requested before readiness', async () => {
    vi.useFakeTimers();
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    const edit = service.getSnapshot();
    const idle = service.whenIdle(100);
    const closing = service.destroy(50);
    await expect(service.getSnapshot()).rejects.toThrow('shutting down');
    host.receive({ type: 'ready' });
    expect(host.sent.slice(1).map((command) => command.type)).toEqual(['call', 'shutdown']);
    host.receive({ type: 'result', requestId: 1, result: 'snapshot' });
    await edit;
    await vi.advanceTimersByTimeAsync(10);
    await idle;
    host.receive({ type: 'closed', requestId: 2 });
    await closing;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports a delayed shutdown once and waits for the host to finish safely', async () => {
    vi.useFakeTimers();
    const host = new Host();
    const delayed = vi.fn(() => { throw new Error('UI unavailable'); });
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions, onShutdownDelayed: delayed });
    host.receive({ type: 'ready' });
    const closing = service.destroy(25);
    await vi.advanceTimersByTimeAsync(100);
    expect(delayed).toHaveBeenCalledExactlyOnceWith(25);
    expect(host.kill).not.toHaveBeenCalled();
    host.receive({ type: 'closed', requestId: 1 });
    await closing;
    expect(host.kill).toHaveBeenCalledOnce();
  });

  it('settles shutdown after a host exit and rejects outstanding requests', async () => {
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    host.receive({ type: 'ready' });
    const pending = expect(service.getSnapshot()).rejects.toThrow('exited before graceful shutdown');
    const closing = service.destroy();
    host.exited(null);
    await Promise.all([pending, closing]);
    expect(host.kill).toHaveBeenCalledOnce();
  });

  it('finishes shutdown even when killing an already-exited host throws', async () => {
    const host = new Host();
    host.kill.mockImplementation(() => { throw new Error('already exited'); });
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    host.receive({ type: 'ready' });
    const closing = service.destroy();
    expect(() => host.exited(0)).not.toThrow();
    await expect(closing).resolves.toBeUndefined();
    expect(() => host.exited(0)).not.toThrow();
    expect(host.kill).toHaveBeenCalledOnce();
  });

  it('fails all requests on an unexpected exit and isolates fatal callback failures', async () => {
    const host = new Host();
    const fatal = vi.fn(() => { throw new Error('reporter failed'); });
    host.kill.mockImplementation(() => { throw new Error('already exited'); });
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions, onFatal: fatal });
    const rejected = expect(service.getSnapshot()).rejects.toThrow('unexpectedly with code 7');
    host.exited(7);
    await rejected;
    await expect(service.getSnapshot()).rejects.toThrow('Persistence service is fatal');
    expect(fatal).toHaveBeenCalledOnce();
    host.receive({ type: 'ready' });
    expect(host.sent).toHaveLength(1);
    host.kill.mockImplementation(() => {});
    await service.destroy();
  });

  it('handles initialization, send and fatal-message failures', async () => {
    const initHost = new Host();
    initHost.failSend = new Error('cannot initialize');
    const onFatal = vi.fn();
    const init = new PersistenceServiceProxy({ transport: initHost, repositoryOptions, onFatal });
    await expect(init.getSnapshot()).rejects.toThrow('cannot initialize');
    expect(onFatal).toHaveBeenCalledOnce();
    await init.destroy();

    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    host.receive({ type: 'ready' });
    host.failSend = 'send failed';
    await expect(service.getSnapshot()).rejects.toThrow('send failed');
    await service.destroy();

    const fatalHost = new Host();
    const fatalService = new PersistenceServiceProxy({ transport: fatalHost, repositoryOptions });
    const pending = expect(fatalService.getSnapshot()).rejects.toMatchObject({ name: 'FutureSchemaVersionError', foundVersion: 9 });
    fatalHost.receive({ type: 'fatal', error: { name: 'FutureSchemaVersionError', message: 'new schema', foundVersion: 9 } });
    await pending;
    await fatalService.destroy();
  });

  it('keeps a host alive when the shutdown message cannot be sent and reports the delay', async () => {
    vi.useFakeTimers();
    const host = new Host();
    const delayed = vi.fn();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions, onShutdownDelayed: delayed });
    host.receive({ type: 'ready' });
    const pending = expect(service.getSnapshot()).rejects.toThrow('send failed');
    host.failSend = 'send failed';
    const closing = service.destroy();
    await pending;
    expect(delayed).toHaveBeenCalledExactlyOnceWith(0);
    expect(host.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(delayed).toHaveBeenCalledOnce();
    host.exited(1);
    await closing;
  });

  it('normalizes non-error transport failures and reports a fatal host only once', async () => {
    const host = new Host();
    host.failSend = 'channel unavailable';
    const fatal = vi.fn();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions, onFatal: fatal });
    await expect(service.getSnapshot()).rejects.toThrow('channel unavailable');
    host.exited(1);
    host.receive({ type: 'fatal', error: { name: 'Error', message: 'late failure' } });
    expect(fatal).toHaveBeenCalledOnce();
    await service.destroy();
  });

  it('bounds waiting for idle without cancelling the work', async () => {
    vi.useFakeTimers();
    const host = new Host();
    const service = new PersistenceServiceProxy({ transport: host, repositoryOptions });
    await service.whenIdle(5);
    host.receive({ type: 'ready' });
    const work = service.getSnapshot();
    const idle = service.whenIdle(15);
    await vi.advanceTimersByTimeAsync(15);
    await idle;
    host.receive({ type: 'result', requestId: 1, result: 'finished' });
    await expect(work).resolves.toBe('finished');
    const closing = service.destroy();
    host.receive({ type: 'closed', requestId: 2 });
    await closing;
  });
});
