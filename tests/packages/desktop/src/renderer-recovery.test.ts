import { describe, expect, it, vi } from 'vitest';
import {
  createRendererRecovery,
  decideRendererRecovery,
  isRendererCrashReason,
  type RendererRecoveryChoice,
  type RendererRecoveryDeps,
} from '../../../../packages/desktop/src/renderer-recovery';

function harness(overrides: Partial<RendererRecoveryDeps> = {}) {
  let time = 1_000_000;
  const timers: Array<{ cb: () => void; ms: number; cleared: boolean }> = [];
  const deps = {
    now: () => time,
    beforeRecovery: vi.fn(async () => {}),
    reload: vi.fn(),
    forceCrash: vi.fn(),
    prompt: vi.fn(async (): Promise<RendererRecoveryChoice> => 'reload'),
    quit: vi.fn(),
    isShuttingDown: () => false,
    isWindowDestroyed: () => false,
    log: vi.fn(),
    setTimer: (cb: () => void, ms: number) => { const t = { cb, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (h: unknown) => { (h as { cleared: boolean }).cleared = true; },
    ...overrides,
  } satisfies RendererRecoveryDeps;
  return { deps, timers, advance: (ms: number) => { time += ms; } };
}

describe('decideRendererRecovery', () => {
  it('reloads when there was no prior automatic reload or it is outside the window', () => {
    expect(decideRendererRecovery({ now: 100, lastAutoReloadAt: null, loopWindowMs: 60 })).toBe('reload');
    expect(decideRendererRecovery({ now: 200, lastAutoReloadAt: 100, loopWindowMs: 60 })).toBe('reload');
  });
  it('prompts when a failure repeats inside the loop window', () => {
    expect(decideRendererRecovery({ now: 150, lastAutoReloadAt: 100, loopWindowMs: 60 })).toBe('prompt');
  });
  it('treats clean-exit as not a crash', () => {
    expect(isRendererCrashReason('clean-exit')).toBe(false);
    expect(isRendererCrashReason('crashed')).toBe(true);
  });
});

describe('createRendererRecovery', () => {
  it('runs the beforeRecovery hook before the single automatic reload', async () => {
    const order: string[] = [];
    const { deps } = harness({
      beforeRecovery: vi.fn(async () => { order.push('hook'); }),
      reload: vi.fn(() => { order.push('reload'); }),
    });
    const recovery = createRendererRecovery(deps);
    await expect(recovery.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
    expect(order).toEqual(['hook', 'reload']);
    expect(deps.prompt).not.toHaveBeenCalled();
  });

  it('ignores clean exits and shutdown', async () => {
    const a = harness();
    await expect(createRendererRecovery(a.deps).onProcessGone({ reason: 'clean-exit' })).resolves.toBe('ignore');
    expect(a.deps.beforeRecovery).not.toHaveBeenCalled();
    const b = harness({ isShuttingDown: () => true });
    await expect(createRendererRecovery(b.deps).onProcessGone({ reason: 'crashed' })).resolves.toBe('ignore');
    expect(b.deps.reload).not.toHaveBeenCalled();
  });

  it('still reloads when the hook fails', async () => {
    const { deps } = harness({ beforeRecovery: vi.fn(async () => { throw new Error('ndi'); }) });
    await expect(createRendererRecovery(deps).onProcessGone({ reason: 'oom' })).resolves.toBe('reload');
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });

  it('prompts instead of looping when the reload fails again, and quits on request', async () => {
    const h = harness({ prompt: vi.fn(async (): Promise<RendererRecoveryChoice> => 'quit') });
    const recovery = createRendererRecovery(h.deps);
    await recovery.onProcessGone({ reason: 'crashed' });
    h.advance(5_000);
    await expect(recovery.onProcessGone({ reason: 'crashed' })).resolves.toBe('prompt');
    expect(h.deps.reload).toHaveBeenCalledTimes(1);
    expect(h.deps.quit).toHaveBeenCalledTimes(1);
  });

  it('reloads after an operator-chosen Reload and re-arms automatic recovery', async () => {
    const h = harness();
    const recovery = createRendererRecovery(h.deps);
    await recovery.onProcessGone({ reason: 'crashed' });
    h.advance(1_000);
    await recovery.onProcessGone({ reason: 'crashed' });
    expect(h.deps.reload).toHaveBeenCalledTimes(2);
    h.advance(1_000);
    await expect(recovery.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
  });

  it('allows another automatic reload once the loop window has passed', async () => {
    const h = harness();
    const recovery = createRendererRecovery(h.deps, { loopWindowMs: 60_000 });
    await recovery.onProcessGone({ reason: 'crashed' });
    h.advance(61_000);
    await expect(recovery.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
    expect(h.deps.prompt).not.toHaveBeenCalled();
  });

  it('force-crashes a renderer that stays unresponsive past the grace period only', () => {
    const h = harness();
    const recovery = createRendererRecovery(h.deps, { hangGraceMs: 10_000 });
    recovery.onUnresponsive();
    recovery.onUnresponsive();
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(10_000);
    recovery.onResponsive();
    expect(h.timers[0]!.cleared).toBe(true);
    expect(h.deps.forceCrash).not.toHaveBeenCalled();

    recovery.onUnresponsive();
    h.timers[1]!.cb();
    expect(h.deps.forceCrash).toHaveBeenCalledTimes(1);
  });
});
