import { describe, expect, it, vi } from 'vitest';
import {
  PersistenceHostDispatcher,
  type PersistenceRepository,
} from '../../../apps/cast/main/persistence/persistence-host-dispatcher';
import {
  cloneForPersistenceTransport,
  deserializePersistenceError,
  isPersistenceMethodName,
  serializePersistenceError,
  type PersistenceHostEvent,
  type PersistenceMethodName,
} from '../../../apps/cast/main/persistence/persistence-protocol';
import { startPersistenceShell } from '../../../apps/cast/main/persistence/start-persistence-shell';

const options = { dbPath: ':memory:', userDataPath: '/test', documentsPath: '/test', seed: false };

describe('persistence host dispatch', () => {
  it('serializes calls and shutdown behind initialization and an in-flight write', async () => {
    const events: PersistenceHostEvent[] = [];
    const order: string[] = [];
    let finishWrite!: () => void;
    const write = new Promise<void>((resolve) => { finishWrite = resolve; });
    const repository = {
      async renamePlaylist(id: string, title: string) {
        order.push('write');
        await write;
        return { id, title };
      },
      getSnapshot() { order.push('read'); return { saved: true }; },
    } as unknown as PersistenceRepository;
    const host = new PersistenceHostDispatcher({
      createRepository: (_options, progress) => {
        order.push('open');
        progress({ operation: 'initialize', phase: 'migrating' });
        return { repository, close: () => { order.push('close'); } };
      },
      emit: (event) => events.push(event),
    });
    host.accept({ type: 'initialize', options });
    host.accept({ type: 'call', requestId: 1, method: 'renamePlaylist', args: ['p', 'Title'] });
    host.accept({ type: 'call', requestId: 2, method: 'getSnapshot', args: [] });
    host.accept({ type: 'shutdown', requestId: 3 });
    host.accept({ type: 'call', requestId: 4, method: 'getSnapshot', args: [] });
    expect(events[0]).toMatchObject({ type: 'error', requestId: 4, error: { message: 'Persistence host is shutting down' } });
    await vi.waitFor(() => expect(order).toEqual(['open', 'write']));
    expect(events).toContainEqual({ type: 'ready' });
    expect(events).toContainEqual({ type: 'progress', progress: { operation: 'initialize', phase: 'migrating' } });
    finishWrite();
    await host.whenIdle();
    expect(order).toEqual(['open', 'write', 'read', 'close']);
    expect(events.slice(-3)).toEqual([
      { type: 'result', requestId: 1, result: { id: 'p', title: 'Title' } },
      { type: 'result', requestId: 2, result: { saved: true } },
      { type: 'closed', requestId: 3 },
    ]);
    host.accept({ type: 'shutdown', requestId: 5 });
    host.accept({ type: 'initialize', options });
    expect(order).toHaveLength(4);
  });

  it('reports initialization and shutdown failures and preserves per-request errors', async () => {
    const events: PersistenceHostEvent[] = [];
    const host = new PersistenceHostDispatcher({
      createRepository: () => { throw Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' }); },
      emit: (event) => events.push(event),
    });
    host.accept({ type: 'call', requestId: 1, method: 'getSnapshot', args: [] });
    host.accept({ type: 'initialize', options });
    host.accept({ type: 'initialize', options });
    host.accept({ type: 'shutdown', requestId: 2 });
    await host.whenIdle();
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'error', requestId: 1, error: expect.objectContaining({ message: 'Persistence host is not ready' }) }),
      expect.objectContaining({ type: 'fatal', error: expect.objectContaining({ message: 'locked', code: 'SQLITE_BUSY' }) }),
      expect.objectContaining({ type: 'fatal', error: expect.objectContaining({ message: 'Persistence host was initialized more than once' }) }),
      { type: 'closed', requestId: 2 },
    ]));

    const closeFailure = new PersistenceHostDispatcher({
      createRepository: () => ({
        repository: {} as PersistenceRepository,
        close: () => { throw new Error('close failed'); },
      }),
      emit: (event) => events.push(event),
    });
    closeFailure.accept({ type: 'initialize', options });
    closeFailure.accept({ type: 'shutdown', requestId: 3 });
    await closeFailure.whenIdle();
    expect(events.at(-1)).toMatchObject({ type: 'fatal', error: { message: 'close failed' } });
  });

  it('validates the method, reports results that cannot be sent and emits operation progress around successful work', async () => {
    const events: PersistenceHostEvent[] = [];
    const restore = vi.fn((_backup: unknown, callbacks: { onProgress: (progress: object) => void }) => {
      callbacks.onProgress({ operation: 'restoreProjectBackup', phase: 'copying', completed: 2, total: 3 });
      return { restored: true };
    });
    const repository = {
      restoreProjectBackup: restore,
      getSnapshot: () => ({ unsupported: () => {} }),
      listCues: () => { throw 'repository failed'; },
    } as unknown as PersistenceRepository;
    const host = new PersistenceHostDispatcher({
      createRepository: () => ({ repository, close: () => {} }),
      // As the port does: whatever is sent is copied, or refused.
      emit: (event) => events.push(structuredClone(event)),
    });
    host.accept({ type: 'initialize', options });
    const send = (requestId: number, method: string, args: unknown[] = []) =>
      host.accept({ type: 'call', requestId, method: method as PersistenceMethodName, args });
    send(1, '__proto__');
    send(2, 'listTimers');
    send(3, 'getSnapshot');
    send(4, 'listCues');
    send(5, 'restoreProjectBackup', [{ version: 1 }]);
    await host.whenIdle();
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'error', requestId: 1, error: expect.objectContaining({ message: 'Unsupported persistence method: __proto__' }) }),
      expect.objectContaining({ type: 'error', requestId: 2, error: expect.objectContaining({ message: 'Persistence method is unavailable: listTimers' }) }),
      expect.objectContaining({ type: 'error', requestId: 3, error: expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('structured clone-safe') }) }),
      expect.objectContaining({ type: 'error', requestId: 4, error: { name: 'Error', message: 'repository failed' } }),
      { type: 'progress', requestId: 5, progress: { operation: 'restoreProjectBackup', phase: 'running', completed: 0, total: 1 } },
      { type: 'progress', requestId: 5, progress: { operation: 'restoreProjectBackup', phase: 'copying', completed: 2, total: 3 } },
      { type: 'progress', requestId: 5, progress: { operation: 'restoreProjectBackup', phase: 'complete', completed: 1, total: 1 } },
      { type: 'result', requestId: 5, result: { restored: true } },
    ]));
    expect(restore).toHaveBeenCalledWith({ version: 1 }, { onProgress: expect.any(Function) });
    host.accept({ type: 'shutdown', requestId: 6 });
    await host.whenIdle();
  });
});

it('round-trips persistence errors and rejects uncloneable transport data', () => {
  const source = Object.assign(new Error('newer schema'), { name: 'FutureSchemaVersionError', code: 42, foundVersion: 9, supportedVersion: 7 });
  const serialized = serializePersistenceError(source);
  expect(deserializePersistenceError(serialized)).toMatchObject({
    name: source.name, message: source.message, stack: source.stack, code: 42, foundVersion: 9, supportedVersion: 7,
  });
  expect(serializePersistenceError('bad')).toEqual({ name: 'Error', message: 'bad' });
  expect(deserializePersistenceError({ name: 'Error', message: 'bad' }).message).toBe('bad');
  const input = { nested: ['value'] };
  const copy = cloneForPersistenceTransport(input, 'input');
  input.nested[0] = 'changed';
  expect(copy).toEqual({ nested: ['value'] });
  expect(() => cloneForPersistenceTransport({ fn: () => {} }, 'input')).toThrow('input is not structured clone-safe');
  expect(isPersistenceMethodName('getSnapshot')).toBe(true);
  expect(isPersistenceMethodName('constructor')).toBe(false);
});

it('registers the persistence service before opening the window', () => {
  const order: string[] = [];
  const service = {};
  expect(startPersistenceShell({
    createService: () => { order.push('create'); return service; },
    registerHandlers: (created) => { expect(created).toBe(service); order.push('register'); },
    createWindow: () => { order.push('window'); },
  })).toBe(service);
  expect(order).toEqual(['create', 'register', 'window']);
});
