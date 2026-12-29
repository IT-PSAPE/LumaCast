import { expect, it, vi } from 'vitest';
import { createQuitGuard, describeBusyOperations, type QuitChoice } from '../../../apps/cloud/main/quit-guard';
import type { OperationSnapshot, OperationStatus } from '../../../apps/cloud/shared/desktop-api';

function setUp(statuses: Record<string, OperationStatus>, choice: QuitChoice = 'wait') {
  const listeners = new Set<() => void>();
  const set = (id: string, status: OperationStatus) => { statuses[id] = status; listeners.forEach((listener) => listener()); };
  const quit = vi.fn();
  const pause = vi.fn();
  const resume = vi.fn();
  const confirm = vi.fn(async () => choice);
  const cancel = vi.fn(async (id: string) => set(id, 'cancelled'));
  const guard = createQuitGuard({
    operations: () => Object.entries(statuses).map(([id, status]) => ({ id, status, kind: 'update' }) as OperationSnapshot),
    onOperationChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    cancel, confirm, quit, pause, resume,
  });
  const event = { preventDefault: vi.fn() };
  return { guard, set, quit, confirm, cancel, event, pause, resume };
}

it('waits for an install before restarting into an update, and only pauses the rest', async () => {
  const { guard, set, confirm, cancel, quit, pause, resume } = setUp({ cast: 'installing', flux: 'downloading', recast: 'queued' });
  const ready = vi.fn();
  void guard.readyToRestart().then(ready);
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith([expect.objectContaining({ id: 'cast' })], 'restart'));
  expect(pause).toHaveBeenCalledOnce();
  expect(ready).not.toHaveBeenCalled();
  set('cast', 'done');
  await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(true));
  expect(resume).not.toHaveBeenCalled();
  guard.restartFailed();
  expect(resume).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
});

it('changes nothing when the user stays, and asks once at a time', async () => {
  const { guard, confirm, cancel, resume } = setUp({ cast: 'installing', flux: 'downloading' }, 'cancel');
  expect(await Promise.all([guard.readyToRestart(), guard.readyToRestart()])).toEqual([false, false]);
  expect(confirm).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});

it('still guards a quit, and lets it through once everything settled', async () => {
  const { guard, set, quit, event } = setUp({ cast: 'removing' });
  guard.handleBeforeQuit(event);
  guard.handleBeforeQuit(event);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  await Promise.resolve();
  expect(quit).not.toHaveBeenCalled();
  set('cast', 'done');
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
  guard.handleBeforeQuit(event);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
});

it('names what the wait ends in', () => {
  const busy = [{ kind: 'update' } as OperationSnapshot];
  expect(describeBusyOperations(busy, 'quit').wait).toBe('Quit after it finishes');
  expect(describeBusyOperations(busy, 'restart').wait).toBe('Restart after it finishes');
});
