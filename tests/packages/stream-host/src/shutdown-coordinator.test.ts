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

  it('stays open and reports when persistence fails', async () => {
    const { coordinator, deps } = setup({ flush: vi.fn(async () => { throw new Error('disk'); }) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
    expect(deps.onError).toHaveBeenCalled();
    expect(deps.teardown).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('kills children even when graceful teardown throws', async () => {
    const { coordinator, deps } = setup({ teardown: vi.fn(async () => { throw new Error('stuck'); }) });
    coordinator.handleBeforeQuit({ preventDefault: vi.fn() });
    await tick();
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
});
