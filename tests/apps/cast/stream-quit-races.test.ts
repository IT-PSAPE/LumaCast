import { describe, expect, it, vi } from 'vitest';
import { createStreamQuitPreparation, QuitGate, type QuitGateDeps } from '../../../apps/cast/main/stream/quit-gate';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function dependencies(overrides: Partial<QuitGateDeps> = {}): QuitGateDeps {
  return { hasStreamRuntime: () => true, prepare: vi.fn().mockResolvedValue(true),
    flush: vi.fn().mockResolvedValue(undefined), prepareForTermination: vi.fn(),
    onForceError: vi.fn(), quit: vi.fn(), ...overrides };
}

describe('Stream quit gate races', () => {
  it('allows a cold or already approved window to close without prompting', async () => {
    const deps = dependencies({ hasStreamRuntime: () => false });
    const gate = new QuitGate(deps);
    const event = { preventDefault: vi.fn() };
    expect(await gate.prepareWindowClose()).toBe(true);
    expect(gate.handleBeforeQuit(event)).toBe(true);
    expect(gate.approved).toBe(true);
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(gate.handleBeforeQuit(event)).toBe(true);
  });

  it('coalesces repeated quit requests, including a rejected preparation', async () => {
    const pending = deferred<boolean>();
    const deps = dependencies({ prepare: vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('failed')) });
    const gate = new QuitGate(deps);
    const event = { preventDefault: vi.fn() };
    expect(gate.handleBeforeQuit(event)).toBe(false);
    expect(gate.isPreparing).toBe(true);
    expect(gate.handleBeforeQuit(event)).toBe(false);
    expect(await gate.prepareWindowClose()).toBe(false);
    pending.resolve(false);
    await vi.waitFor(() => expect(gate.isPreparing).toBe(false));
    expect(deps.quit).not.toHaveBeenCalled();
    expect(gate.handleBeforeQuit(event)).toBe(false);
    await vi.waitFor(() => expect(gate.isPreparing).toBe(false));
    expect(deps.quit).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledTimes(3);
  });

  it('supersedes a pending quit with forced shutdown and reports synchronous termination errors', async () => {
    const pending = deferred<boolean>();
    const flush = deferred<void>();
    const deps = dependencies({ prepare: () => pending.promise, flush: () => flush.promise,
      prepareForTermination: () => { throw new Error('encoder'); } });
    const gate = new QuitGate(deps);
    const event = { preventDefault: vi.fn() };
    gate.handleBeforeQuit(event);
    gate.forceQuit();
    expect(gate.isForced).toBe(true);
    expect(deps.onForceError).toHaveBeenCalledWith(expect.objectContaining({ message: 'encoder' }));
    expect(gate.handleBeforeQuit(event)).toBe(false);
    pending.resolve(true);
    await vi.waitFor(() => expect(gate.isPreparing).toBe(false));
    expect(deps.quit).not.toHaveBeenCalled();
    flush.resolve();
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledOnce());
    expect(gate.approved).toBe(true);
  });

  it('checks cancellation after confirmation and after a successful flush', async () => {
    const confirm = deferred<boolean>();
    const host = { confirmQuit: () => confirm.promise, flush: vi.fn().mockResolvedValue(undefined) };
    let current = true;
    const prepare = createStreamQuitPreparation(host, vi.fn());
    const result = prepare(() => current);
    current = false;
    confirm.resolve(true);
    expect(await result).toBe(false);
    expect(host.flush).not.toHaveBeenCalled();
    current = true;
    host.flush.mockImplementationOnce(async () => { current = false; });
    expect(await prepare(() => current)).toBe(false);
    expect(host.flush).toHaveBeenCalledOnce();
  });

  it('does not offer discard after cancellation during a failed flush', async () => {
    let current = true;
    const discard = vi.fn();
    const host = { confirmQuit: async () => true, flush: async () => { current = false; throw new Error('disk'); } };
    expect(await createStreamQuitPreparation(host, discard)(() => current)).toBe(false);
    expect(discard).not.toHaveBeenCalled();
  });
});
