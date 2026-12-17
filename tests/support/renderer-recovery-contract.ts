import { describe, expect, it, vi } from 'vitest';

type RecoveryChoice = 'reload' | 'quit';
type RecoveryAction = 'ignore' | 'reload' | 'prompt';
interface RecoveryDependencies {
  now(): number;
  beforeRecovery(): void | Promise<void>;
  reload(): void;
  forceCrash(): void;
  prompt(): Promise<RecoveryChoice>;
  quit(): void;
  isShuttingDown(): boolean;
  isWindowDestroyed(): boolean;
  log(message: string, detail?: unknown): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}
interface RecoveryOptions {
  loopWindowMs?: number;
  hangGraceMs?: number;
}
interface RecoveryContract {
  decideRendererRecovery(input: { now: number; lastAutoReloadAt: number | null; loopWindowMs: number }): 'reload' | 'prompt';
  isRendererCrashReason(reason: string): boolean;
  createRendererRecovery(deps: RecoveryDependencies, options?: RecoveryOptions): {
    onProcessGone(details: { reason: string }): Promise<RecoveryAction>;
    onUnresponsive(): void;
    onResponsive(): void;
    dispose(): void;
  };
}

function harness(overrides: Partial<RecoveryDependencies> = {}) {
  let time = 1_000_000;
  const timers: Array<{ cb: () => void; ms: number; cleared: boolean }> = [];
  const deps: RecoveryDependencies = {
    now: () => time,
    beforeRecovery: vi.fn(async () => {}),
    reload: vi.fn(),
    forceCrash: vi.fn(),
    prompt: vi.fn(async (): Promise<RecoveryChoice> => 'reload'),
    quit: vi.fn(),
    isShuttingDown: () => false,
    isWindowDestroyed: () => false,
    log: vi.fn(),
    setTimer: (cb, ms) => { const timer = { cb, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (handle) => { (handle as { cleared: boolean }).cleared = true; },
    ...overrides,
  };
  return { deps, timers, advance: (ms: number) => { time += ms; } };
}

/** The apps use different recovery hooks and independent policy implementations. */
export function testRendererRecoveryContract(api: RecoveryContract): void {
  describe('renderer recovery contract', () => {
    it('distinguishes clean exits and reloads outside the loop window', () => {
      expect(api.isRendererCrashReason('clean-exit')).toBe(false);
      expect(api.isRendererCrashReason('crashed')).toBe(true);
      for (const [lastAutoReloadAt, now, expected] of [
        [null, 100, 'reload'], [100, 150, 'prompt'], [100, 160, 'reload'], [100, 200, 'reload'],
      ] as const) {
        expect(api.decideRendererRecovery({ now, lastAutoReloadAt, loopWindowMs: 60 }), `last reload ${lastAutoReloadAt}, now ${now}`)
          .toBe(expected);
      }
    });

    it('runs the app hook before reload and continues if it fails', async () => {
      const order: string[] = [];
      const h = harness({
        beforeRecovery: vi.fn(async () => { order.push('hook'); }),
        reload: vi.fn(() => { order.push('reload'); }),
      });
      await expect(api.createRendererRecovery(h.deps).onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
      expect(order).toEqual(['hook', 'reload']);
      expect(h.deps.prompt).not.toHaveBeenCalled();

      const failure = new Error('hook failed');
      const failed = harness({ beforeRecovery: vi.fn(async () => { throw failure; }) });
      await expect(api.createRendererRecovery(failed.deps).onProcessGone({ reason: 'oom' })).resolves.toBe('reload');
      expect(failed.deps.reload).toHaveBeenCalledTimes(1);
      expect(failed.deps.log).toHaveBeenCalledWith(expect.stringContaining('failed'), failure);
    });

    it('ignores clean exits, shutdown and destroyed windows', async () => {
      for (const [reason, overrides] of [
        ['clean-exit', {}],
        ['crashed', { isShuttingDown: () => true }],
        ['crashed', { isWindowDestroyed: () => true }],
      ] as const) {
        const h = harness(overrides);
        await expect(api.createRendererRecovery(h.deps).onProcessGone({ reason })).resolves.toBe('ignore');
        expect(h.deps.beforeRecovery, reason).not.toHaveBeenCalled();
        expect(h.deps.reload, reason).not.toHaveBeenCalled();
      }
    });

    it('prompts on repeated crashes and re-arms after an operator retry or the window expires', async () => {
      const quit = harness({ prompt: vi.fn(async (): Promise<RecoveryChoice> => 'quit') });
      const quitting = api.createRendererRecovery(quit.deps);
      await expect(quitting.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
      quit.advance(5_000);
      await expect(quitting.onProcessGone({ reason: 'crashed' })).resolves.toBe('prompt');
      expect(quit.deps.reload).toHaveBeenCalledTimes(1);
      expect(quit.deps.quit).toHaveBeenCalledTimes(1);

      const retry = harness();
      const retrying = api.createRendererRecovery(retry.deps, { loopWindowMs: 60_000 });
      await expect(retrying.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
      retry.advance(1_000);
      await expect(retrying.onProcessGone({ reason: 'crashed' })).resolves.toBe('prompt');
      expect(retry.deps.reload).toHaveBeenCalledTimes(2);
      retry.advance(1_000);
      await expect(retrying.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
      retry.advance(60_000);
      await expect(retrying.onProcessGone({ reason: 'crashed' })).resolves.toBe('reload');
      expect(retry.deps.prompt).toHaveBeenCalledTimes(1);
    });

    it('cancels the hang timer on recovery and forces a crash only after the grace period', () => {
      const h = harness();
      const recovery = api.createRendererRecovery(h.deps, { hangGraceMs: 10_000 });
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
      recovery.onUnresponsive();
      recovery.dispose();
      expect(h.timers[2]!.cleared).toBe(true);
    });
  });
}
