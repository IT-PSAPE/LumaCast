import { isLive, type LiveActivity } from './live-quit-policy';

export interface ShutdownDependencies {
  liveActivity: () => LiveActivity;
  /** Shows the Stop and quit / Cancel confirmation. Resolves true to proceed. */
  confirmLive: (activity: LiveActivity) => Promise<boolean>;
  /** Waits for pending persistence. Rejection aborts an ordinary shutdown. */
  flush: () => Promise<void>;
  /** Gracefully stops outputs, finalizes recordings and stops helpers. */
  teardown: () => Promise<void>;
  /** Synchronous last resort that kills every child process. Must be idempotent. */
  killAll: () => void;
  /** Marks termination and cancels recording encoding before the forced drain. */
  prepareForTermination: () => void;
  quit: () => void;
  onError: (error: unknown, phase: 'termination' | 'flush' | 'teardown', forced: boolean) => void;
}

interface Preventable { preventDefault(): void }

/**
 * Owns quit/close ordering: confirm when live, flush persistence, tear down,
 * and always kill children before the process goes away.
 */
export class ShutdownCoordinator {
  private complete = false;
  private liveApproved = false;
  private confirmation: Promise<boolean> | null = null;
  private task: Promise<void> | null = null;
  private forced = false;
  private readonly forceWaiters = new Set<() => void>();

  constructor(private readonly deps: ShutdownDependencies) {}

  get isComplete(): boolean { return this.complete; }
  get isShuttingDown(): boolean { return this.task !== null; }

  private async confirmIfLive(): Promise<boolean> {
    if (this.forced || this.liveApproved) return true;
    if (this.confirmation) return this.confirmation;
    const activity = this.deps.liveActivity();
    if (!isLive(activity)) return true;
    const confirmation = this.confirmActivity(activity);
    this.confirmation = confirmation;
    try {
      return await confirmation;
    } finally {
      if (this.confirmation === confirmation) this.confirmation = null;
    }
  }

  private async confirmActivity(activity: LiveActivity): Promise<boolean> {
    // A session end must not wait for an already-open confirmation.
    let wake!: () => void;
    const forced = new Promise<true>((resolve) => {
      wake = () => resolve(true);
      this.forceWaiters.add(wake);
    });
    try {
      const approved = await Promise.race([this.deps.confirmLive(activity), forced]);
      if (this.forced) return true;
      if (approved) this.liveApproved = true;
      return approved;
    } finally {
      this.forceWaiters.delete(wake);
    }
  }

  /** `before-quit`. Defers quitting until the shutdown sequence has finished. */
  handleBeforeQuit(event: Preventable): void {
    if (this.complete) return;
    event.preventDefault();
    this.start(false);
  }

  /** `will-quit`. Covers paths that reach will-quit without completing before-quit. */
  handleWillQuit(event: Preventable): void {
    if (!this.complete) {
      event.preventDefault();
      this.markForced();
      this.start(true);
      return;
    }
    this.deps.killAll();
  }

  /** Window `close`: confirm when live, then flush. Resolves false when cancelled. */
  async prepareWindowClose(): Promise<boolean> {
    try {
      if (!(await this.confirmIfLive()) || this.forced) return false;
      await this.deps.flush();
      return !this.forced;
    } catch (error) {
      if (this.forced) return false;
      this.liveApproved = false;
      throw error;
    }
  }

  /** Signals, session end and process exit: skip confirmation, never leave children behind. */
  forceQuit(): void {
    if (this.forced || this.complete) return;
    this.markForced();
    this.deps.quit();
  }

  private markForced(): void {
    if (this.forced) return;
    this.forced = true;
    try { this.deps.prepareForTermination(); }
    catch (error) { this.deps.onError(error, 'termination', true); }
    for (const wake of this.forceWaiters) wake();
    this.forceWaiters.clear();
  }

  /** `process.on('exit')`: synchronous, idempotent kill of anything still running. */
  handleProcessExit(): void {
    this.deps.killAll();
  }

  private start(skipConfirmation: boolean): void {
    if (this.task) return;
    this.task = this.run(skipConfirmation).finally(() => { this.task = null; });
  }

  private async run(skipConfirmation: boolean): Promise<void> {
    try {
      if (!skipConfirmation && !(await this.confirmIfLive()) && !this.forced) return;
      await this.deps.flush();
    } catch (error) {
      this.liveApproved = false;
      this.deps.onError(error, 'flush', this.forced);
      if (!this.forced) return;
    }
    try {
      await this.deps.teardown();
    } catch (error) {
      this.deps.onError(error, 'teardown', this.forced);
    } finally {
      this.deps.killAll();
    }
    this.complete = true;
    this.deps.quit();
  }
}
