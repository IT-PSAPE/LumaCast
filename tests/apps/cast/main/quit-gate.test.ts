import { describe, expect, it, vi } from 'vitest';
import { QuitGate, createStreamQuitPreparation } from '../../../../apps/cast/main/stream/quit-gate';

function fixture(started = true) {
  const quit = vi.fn();
  let settle: (proceed: boolean) => void = () => undefined;
  const prepare = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
  const gate = new QuitGate({ hasStreamRuntime: () => started, prepare, quit });
  return { gate, quit, prepare, settle: (proceed: boolean) => settle(proceed) };
}
const event = () => ({ preventDefault: vi.fn() });
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('quit gate', () => {
  it('lets Cast quit straight away when Stream was never opened', () => {
    const f = fixture(false);
    const e = event();
    expect(f.gate.handleBeforeQuit(e)).toBe(true);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.gate.approved).toBe(true);
  });

  it('holds Cast shutdown back until the operator confirms, then quits again with approval', async () => {
    const f = fixture();
    const first = event();
    expect(f.gate.handleBeforeQuit(first)).toBe(false);
    expect(first.preventDefault).toHaveBeenCalled();
    expect(f.gate.approved).toBe(false);
    f.settle(true);
    await flush();
    expect(f.gate.approved).toBe(true);
    expect(f.quit).toHaveBeenCalledTimes(1);
    const second = event();
    expect(f.gate.handleBeforeQuit(second)).toBe(true);
    expect(second.preventDefault).not.toHaveBeenCalled();
  });

  it('cancelling leaves the gate closed so nothing of Cast shuts down, and the next quit asks again', async () => {
    const f = fixture();
    expect(f.gate.handleBeforeQuit(event())).toBe(false);
    f.settle(false);
    await flush();
    expect(f.gate.approved).toBe(false);
    expect(f.quit).not.toHaveBeenCalled();
    expect(f.gate.handleBeforeQuit(event())).toBe(false);
    expect(f.prepare).toHaveBeenCalledTimes(2);
  });

  it('treats a failed preparation as a cancel', async () => {
    const f = fixture();
    f.prepare.mockReturnValueOnce(Promise.reject(new Error('boom')));
    expect(f.gate.handleBeforeQuit(event())).toBe(false);
    await flush();
    expect(f.gate.approved).toBe(false);
    expect(f.quit).not.toHaveBeenCalled();
  });

  it('asks once for repeated quit requests while the dialog is open', () => {
    const f = fixture();
    f.gate.handleBeforeQuit(event());
    const again = event();
    expect(f.gate.handleBeforeQuit(again)).toBe(false);
    expect(again.preventDefault).toHaveBeenCalled();
    expect(f.prepare).toHaveBeenCalledTimes(1);
  });

  it('signals and fatal errors approve without asking', () => {
    const f = fixture();
    f.gate.approve();
    const e = event();
    expect(f.gate.handleBeforeQuit(e)).toBe(true);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(f.prepare).not.toHaveBeenCalled();
  });

  it('window close follows the same confirmation and does not ask while a quit dialog is open', async () => {
    const f = fixture();
    const closing = f.gate.prepareWindowClose();
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect(await f.gate.prepareWindowClose()).toBe(false);
    f.settle(true);
    expect(await closing).toBe(true);
    const never = fixture(false);
    expect(await never.gate.prepareWindowClose()).toBe(true);
    const approved = fixture();
    approved.gate.approve();
    expect(await approved.gate.prepareWindowClose()).toBe(true);
    expect(approved.prepare).not.toHaveBeenCalled();
  });

  it('a quit asked for while a window close is being confirmed is not lost', async () => {
    const f = fixture();
    const closing = f.gate.prepareWindowClose();
    const quitting = event();
    expect(f.gate.handleBeforeQuit(quitting)).toBe(false);
    expect(quitting.preventDefault).toHaveBeenCalled();
    f.settle(true);
    expect(await closing).toBe(false);
    expect(f.quit).toHaveBeenCalledTimes(1);
    expect(f.gate.approved).toBe(true);
    expect(f.prepare).toHaveBeenCalledTimes(1);

    const cancelled = fixture();
    const cancelledClose = cancelled.gate.prepareWindowClose();
    cancelled.gate.handleBeforeQuit(event());
    cancelled.settle(false);
    expect(await cancelledClose).toBe(false);
    expect(cancelled.quit).not.toHaveBeenCalled();
    expect(cancelled.gate.approved).toBe(false);
    const next = cancelled.gate.prepareWindowClose();
    cancelled.settle(true);
    expect(await next).toBe(true);
  });
});

describe('stream quit preparation', () => {
  it('confirms first, then flushes: cancel never saves or stops anything', async () => {
    const order: string[] = [];
    const host = {
      confirmQuit: vi.fn(async () => { order.push('confirm'); return false; }),
      flush: vi.fn(async () => { order.push('flush'); }),
    };
    expect(await createStreamQuitPreparation(host, vi.fn())()).toBe(false);
    expect(order).toEqual(['confirm']);
  });

  it('proceeds only after the confirmation and the save have both succeeded', async () => {
    const order: string[] = [];
    const host = {
      confirmQuit: vi.fn(async () => { order.push('confirm'); return true; }),
      flush: vi.fn(async () => { order.push('flush'); }),
    };
    expect(await createStreamQuitPreparation(host, vi.fn())()).toBe(true);
    expect(order).toEqual(['confirm', 'flush']);
  });

  it('cancels the quit and reports a project that cannot be saved', async () => {
    const failure = new Error('disk full');
    const onSaveError = vi.fn();
    const host = { confirmQuit: async () => true, flush: async () => { throw failure; } };
    expect(await createStreamQuitPreparation(host, onSaveError)()).toBe(false);
    expect(onSaveError).toHaveBeenCalledWith(failure);
  });
});
