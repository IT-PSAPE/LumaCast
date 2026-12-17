// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ShutdownCoordinator, type ShutdownDependencies } from '../../../../packages/stream-host/src/shutdown-coordinator';

function setup(overrides: Partial<ShutdownDependencies> = {}) {
  const order: string[] = [];
  const deps: ShutdownDependencies = {
    liveActivity: () => ({ streamOutputs: 1, recordings: 0 }),
    confirmLive: vi.fn(async () => true),
    flush: vi.fn(async () => { order.push('flush'); }),
    teardown: vi.fn(async () => { order.push('teardown'); }),
    killAll: vi.fn(() => { order.push('kill'); }),
    prepareForTermination: vi.fn(),
    quit: vi.fn(() => { order.push('quit'); }),
    onError: vi.fn(),
    ...overrides,
  };
  return { deps, order, coordinator: new ShutdownCoordinator(deps) };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ShutdownCoordinator', () => {
  it('confirms, flushes, tears down, kills, then quits when live', async () => {
    const { coordinator, deps, order } = setup();
    const event = { preventDefault: vi.fn() };
    coordinator.handleBeforeQuit(event);
    await tick();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(deps.confirmLive).toHaveBeenCalledOnce();
    expect(order).toEqual(['flush', 'teardown', 'kill', 'quit']);
    expect(coordinator.isComplete).toBe(true);
  });

  it('does nothing further when the operator cancels', async () => {
    const { coordinator, deps } = setup({ confirmLive: vi.fn(async () => false) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.flush).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(coordinator.isComplete).toBe(false);
    expect(coordinator.isShuttingDown).toBe(false);
  });

  it('does not ask when idle', async () => {
    const { coordinator, deps } = setup({ liveActivity: () => ({ streamOutputs: 0, recordings: 0 }) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.confirmLive).not.toHaveBeenCalled();
    expect(deps.quit).toHaveBeenCalledOnce();
  });

  it('asks once for a window close followed by the resulting quit', async () => {
    const { coordinator, deps } = setup();
    await expect(coordinator.prepareWindowClose()).resolves.toBe(true);
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.confirmLive).toHaveBeenCalledOnce();
  });

  it('window close resolves false on cancel without flushing', async () => {
    const { coordinator, deps } = setup({ confirmLive: vi.fn(async () => false) });
    await expect(coordinator.prepareWindowClose()).resolves.toBe(false);
    expect(deps.flush).not.toHaveBeenCalled();
  });

  it.each([true, false])('shares a pending close confirmation with quit when approved is %s', async (approved) => {
    let answer!: (value: boolean) => void;
    const { coordinator, deps } = setup({
      confirmLive: vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; })),
    });
    const closing = coordinator.prepareWindowClose();
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    expect(deps.confirmLive).toHaveBeenCalledOnce();
    answer(approved);
    expect(await closing).toBe(approved);
    await tick();
    expect(deps.quit).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(deps.prepareForTermination).not.toHaveBeenCalled();
  });

  it.each([
    ['quit', 'quit'], ['quit', 'window close'], ['window close', 'quit'], ['window close', 'window close'],
  ] as const)('asks again on %s after a failed %s save', async (retry, request) => {
    const error = new Error('disk');
    const { coordinator, deps } = setup({
      flush: vi.fn(async (): Promise<void> => undefined).mockRejectedValueOnce(error),
    });
    if (request === 'quit') {
      coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
      await tick();
      expect(deps.onError).toHaveBeenCalledWith(error, 'flush', false);
    } else {
      await expect(coordinator.prepareWindowClose()).rejects.toBe(error);
    }
    expect(deps.teardown).not.toHaveBeenCalled();
    if (retry === 'quit') {
      coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
      await tick();
      expect(coordinator.isComplete).toBe(true);
    } else {
      expect(await coordinator.prepareWindowClose()).toBe(true);
    }
    expect(deps.confirmLive).toHaveBeenCalledTimes(2);
  });

  it('stays open and reports when persistence fails', async () => {
    const { coordinator, deps } = setup({ flush: vi.fn(async () => { throw new Error('disk'); }) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.onError).toHaveBeenCalled();
    expect(deps.teardown).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('kills children even when graceful teardown throws', async () => {
    const error = new Error('stuck');
    const { coordinator, deps } = setup({ teardown: vi.fn(async () => { throw error; }) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.onError).toHaveBeenCalledWith(error, 'teardown', false);
    expect(deps.killAll).toHaveBeenCalled();
    expect(deps.quit).toHaveBeenCalled();
  });

  it('runs the full shutdown from will-quit without confirmation when before-quit was skipped', async () => {
    const { coordinator, deps, order } = setup();
    const event = { preventDefault: vi.fn() };
    coordinator.handleWillQuit(event);
    await tick();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(deps.confirmLive).not.toHaveBeenCalled();
    expect(order).toEqual(['flush', 'teardown', 'kill', 'quit']);
    const second = { preventDefault: vi.fn() };
    coordinator.handleWillQuit(second);
    expect(second.preventDefault).not.toHaveBeenCalled();
  });

  it('forceQuit skips confirmation and process exit kills children', async () => {
    const { coordinator, deps } = setup();
    coordinator.forceQuit();
    expect(deps.quit).toHaveBeenCalledOnce();
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.confirmLive).not.toHaveBeenCalled();
    coordinator.handleProcessExit();
    expect(deps.killAll).toHaveBeenCalled();
  });

  it.each(['quit', 'window close'] as const)('forces shutdown without waiting for an open %s confirmation', async (request) => {
    let answer!: (approved: boolean) => void;
    let finishFlush!: () => void;
    const { coordinator, deps, order } = setup({
      confirmLive: vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; })),
      flush: vi.fn(() => new Promise<void>((resolve) => { order.push('flush'); finishFlush = resolve; })),
    });
    const closing = request === 'window close' ? coordinator.prepareWindowClose() : null;
    if (request === 'quit') coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    coordinator.forceQuit();
    coordinator.forceQuit();
    // Electron's app.quit emits before-quit.
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.confirmLive).toHaveBeenCalledOnce();
    expect(deps.prepareForTermination).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.prepareForTermination).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.flush).mock.invocationCallOrder[0]!);
    expect(order).toEqual(['quit', 'flush']);
    expect(deps.teardown).not.toHaveBeenCalled();
    if (closing) expect(await closing).toBe(false);
    finishFlush();
    await tick();
    expect(order).toEqual(['quit', 'flush', 'teardown', 'kill', 'quit']);
    expect(coordinator.isComplete).toBe(true);
    answer(true);
    await tick();
    expect(deps.flush).toHaveBeenCalledOnce();
    expect(deps.teardown).toHaveBeenCalledOnce();
  });

  it('reports forced flush and teardown failures while still killing children and quitting', async () => {
    const flushError = new Error('disk');
    const teardownError = new Error('recording');
    const { coordinator, deps, order } = setup({
      flush: vi.fn(async () => { throw flushError; }),
      teardown: vi.fn(async () => { throw teardownError; }),
    });
    coordinator.forceQuit();
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.onError).toHaveBeenCalledWith(flushError, 'flush', true);
    expect(deps.onError).toHaveBeenCalledWith(teardownError, 'teardown', true);
    expect(order).toEqual(['quit', 'kill', 'quit']);
    expect(coordinator.isComplete).toBe(true);
  });

  it.each(['flush', 'teardown'] as const)('marks termination during an ordinary %s', async (phase) => {
    let fail!: (error: Error) => void;
    const pending = () => new Promise<void>((_resolve, reject) => { fail = reject; });
    const { coordinator, deps } = setup(phase === 'flush' ? { flush: vi.fn(pending) } : { teardown: vi.fn(pending) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.prepareForTermination).not.toHaveBeenCalled();
    coordinator.forceQuit();
    expect(deps.prepareForTermination).toHaveBeenCalledOnce();
    const error = new Error(phase);
    fail(error);
    await tick();
    expect(deps.onError).toHaveBeenCalledWith(error, phase, true);
    expect(deps.killAll).toHaveBeenCalledOnce();
    expect(coordinator.isComplete).toBe(true);
  });
});
