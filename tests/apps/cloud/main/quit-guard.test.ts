import { describe, expect, it, vi } from 'vitest';
import { createQuitGuard, describeBusyOperations, type QuitChoice } from '../../../../apps/cloud/main/quit-guard';
import type { OperationSnapshot, OperationStatus } from '../../../../apps/cloud/shared/desktop-api';

vi.mock('electron', () => ({}));

function op(id: string, status: OperationStatus, kind: OperationSnapshot['kind'] = 'install'): OperationSnapshot {
  return {
    id,
    app: 'cast',
    kind,
    version: '1.0.0',
    status,
    progress: { transferred: 0, total: null, percent: null, bytesPerSecond: null },
    error: null,
    errorCode: null,
    verification: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null,
  };
}

function setup(initial: OperationSnapshot[], choice: QuitChoice = 'wait') {
  let operations = initial;
  const listeners = new Set<() => void>();
  const cancelled: string[] = [];
  const quit = vi.fn();
  const confirm = vi.fn(async () => choice);
  const guard = createQuitGuard({
    operations: () => operations,
    cancel: async (id) => {
      cancelled.push(id);
      operations = operations.map((o) => (o.id === id ? op(id, 'cancelled') : o));
      listeners.forEach((l) => l());
    },
    onOperationChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    confirm,
    quit,
  });
  const set = (next: OperationSnapshot[]) => {
    operations = next;
    listeners.forEach((l) => l());
  };
  const press = () => {
    const event = { preventDefault: vi.fn() };
    guard.handleBeforeQuit(event);
    return event;
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { press, set, cancelled, quit, confirm, flush, listeners };
}

describe('quit guard', () => {
  it('prevents the first quit, cancels downloads, then quits (no operation running)', async () => {
    const t = setup([op('a', 'downloading'), op('b', 'queued')]);
    const event = t.press();
    expect(event.preventDefault).toHaveBeenCalled();
    await t.flush();
    expect(t.cancelled.sort()).toEqual(['a', 'b']);
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.quit).toHaveBeenCalledTimes(1);
  });

  it('lets the follow-up quit through once it has decided to proceed', async () => {
    const t = setup([]);
    t.press();
    await t.flush();
    const second = t.press();
    expect(second.preventDefault).not.toHaveBeenCalled();
  });

  it.each(['verifying', 'installing', 'removing'] as const)('asks before quitting during %s', async (status) => {
    const t = setup([op('a', status)], 'cancel');
    t.press();
    await t.flush();
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.quit).not.toHaveBeenCalled();
    expect(t.cancelled).toEqual([]);
  });

  it('"Quit after it finishes" waits for the operation, cancels queued work, then quits', async () => {
    const t = setup([op('a', 'installing'), op('b', 'queued')], 'wait');
    t.press();
    await t.flush();
    expect(t.cancelled).toEqual(['b']);
    expect(t.quit).not.toHaveBeenCalled();
    t.set([op('a', 'done'), op('b', 'cancelled')]);
    await t.flush();
    expect(t.quit).toHaveBeenCalledTimes(1);
    expect(t.listeners.size).toBe(0);
  });

  it('ignores repeated quit requests while it is deciding or waiting', async () => {
    const t = setup([op('a', 'installing')], 'wait');
    t.press();
    t.press();
    await t.flush();
    t.press();
    await t.flush();
    expect(t.confirm).toHaveBeenCalledTimes(1);
  });

  it('can be asked again after the user chose Cancel', async () => {
    const t = setup([op('a', 'installing')], 'cancel');
    t.press();
    await t.flush();
    t.press();
    await t.flush();
    expect(t.confirm).toHaveBeenCalledTimes(2);
  });

  it('names the kind of operation in the prompt copy', () => {
    expect(describeBusyOperations([op('a', 'removing', 'uninstall')]).message).toBe('An uninstall is in progress');
    expect(describeBusyOperations([op('a', 'installing', 'update')]).message).toBe('An install is in progress');
  });
});
