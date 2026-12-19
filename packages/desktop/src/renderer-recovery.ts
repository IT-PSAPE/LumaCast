/**
 * Renderer crash/hang recovery policy for the main window.
 *
 * Pure of Electron: every side effect is injected so the policy (blackout,
 * one automatic reload, loop guard, prompt, hang watchdog) is unit-testable.
 * `createAppWindow` wires the real `webContents`/`dialog` calls in.
 *
 * Policy:
 *  1. A renderer failure always runs the app's `beforeRecovery` hook first (an app
 *     that streams frames from its renderer blanks its outputs there).
 *  2. The first failure in a window triggers one automatic reload.
 *  3. A second failure within `loopWindowMs` of an automatic reload is a
 *     reload loop: show a Reload / Quit prompt instead of reloading again.
 *  4. `unresponsive` is not acted on immediately (long imports legitimately
 *     block); only if the window has not become `responsive` again within
 *     `hangGraceMs` is the renderer forcefully crashed, which re-enters the
 *     path above through `render-process-gone`.
 */

export type RendererRecoveryChoice = 'reload' | 'quit';

export interface RendererGoneDetails {
  reason: string;
  exitCode?: number;
}

export interface RendererRecoveryDeps {
  now(): number;
  /** App hook run before any recovery action. May reject; recovery continues regardless. */
  beforeRecovery(): void | Promise<void>;
  reload(): void;
  /** Force a hung renderer to exit so it surfaces as `render-process-gone`. */
  forceCrash(): void;
  /** Native dialog offering Reload / Quit. */
  prompt(): Promise<RendererRecoveryChoice>;
  quit(): void;
  isShuttingDown(): boolean;
  isWindowDestroyed(): boolean;
  log(message: string, detail?: unknown): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface RendererRecoveryOptions {
  /** A second failure inside this window after an automatic reload prompts. */
  loopWindowMs?: number;
  /** How long `unresponsive` may last before the renderer is force-crashed. */
  hangGraceMs?: number;
}

export const DEFAULT_LOOP_WINDOW_MS = 60_000;
export const DEFAULT_HANG_GRACE_MS = 15_000;

/** `clean-exit` is a normal renderer shutdown, not a crash. */
export function isRendererCrashReason(reason: string): boolean {
  return reason !== 'clean-exit';
}

export type RendererRecoveryAction = 'ignore' | 'reload' | 'prompt';

/** The pure decision: what to do for a failure given the last automatic reload. */
export function decideRendererRecovery(input: {
  now: number;
  lastAutoReloadAt: number | null;
  loopWindowMs: number;
}): Exclude<RendererRecoveryAction, 'ignore'> {
  if (input.lastAutoReloadAt !== null && input.now - input.lastAutoReloadAt < input.loopWindowMs) {
    return 'prompt';
  }
  return 'reload';
}

export interface RendererRecovery {
  onProcessGone(details: RendererGoneDetails): Promise<RendererRecoveryAction>;
  onUnresponsive(): void;
  onResponsive(): void;
  dispose(): void;
}

export function createRendererRecovery(
  deps: RendererRecoveryDeps,
  options: RendererRecoveryOptions = {},
): RendererRecovery {
  const loopWindowMs = options.loopWindowMs ?? DEFAULT_LOOP_WINDOW_MS;
  const hangGraceMs = options.hangGraceMs ?? DEFAULT_HANG_GRACE_MS;
  let lastAutoReloadAt: number | null = null;
  let promptOpen = false;
  let hangTimer: unknown = null;

  function clearHangTimer(): void {
    if (hangTimer === null) return;
    deps.clearTimer(hangTimer);
    hangTimer = null;
  }

  async function runBeforeRecovery(): Promise<void> {
    try {
      await deps.beforeRecovery();
    } catch (error) {
      deps.log('beforeRecovery failed during renderer recovery', error);
    }
  }

  async function onProcessGone(details: RendererGoneDetails): Promise<RendererRecoveryAction> {
    clearHangTimer();
    if (!isRendererCrashReason(details.reason)) return 'ignore';
    if (deps.isShuttingDown() || deps.isWindowDestroyed()) return 'ignore';
    if (promptOpen) return 'ignore';

    await runBeforeRecovery();
    if (deps.isShuttingDown() || deps.isWindowDestroyed()) return 'ignore';

    const now = deps.now();
    const action = decideRendererRecovery({ now, lastAutoReloadAt, loopWindowMs });
    if (action === 'reload') {
      lastAutoReloadAt = now;
      deps.log('renderer failed; reloading automatically', details);
      deps.reload();
      return 'reload';
    }

    promptOpen = true;
    deps.log('renderer failed again inside the loop window; prompting', details);
    try {
      const choice = await deps.prompt();
      if (choice === 'quit') {
        deps.quit();
      } else {
        // The operator explicitly chose to retry: allow one fresh automatic
        // reload window afterwards.
        lastAutoReloadAt = null;
        if (!deps.isShuttingDown() && !deps.isWindowDestroyed()) deps.reload();
      }
    } finally {
      promptOpen = false;
    }
    return 'prompt';
  }

  function onUnresponsive(): void {
    if (hangTimer !== null || deps.isShuttingDown()) return;
    hangTimer = deps.setTimer(() => {
      hangTimer = null;
      if (deps.isShuttingDown() || deps.isWindowDestroyed()) return;
      deps.log('renderer unresponsive past grace; forcing crash for recovery');
      deps.forceCrash();
    }, hangGraceMs);
  }

  return {
    onProcessGone,
    onUnresponsive,
    onResponsive: clearHangTimer,
    dispose: clearHangTimer,
  };
}
