import { isLive, type LiveActivity } from './live-quit-policy';

export interface ShutdownDependencies {
  liveActivity: () => LiveActivity;
  /** Shows the Stop and quit / Cancel confirmation. Resolves true to proceed. */
  confirmLive: (activity: LiveActivity) => Promise<boolean>;
  /** Waits for pending persistence. Rejection aborts the shutdown. */
  flush: () => Promise<void>;
  /** Gracefully stops outputs, finalizes recordings and stops helpers. */
  teardown: () => Promise<void>;
  /** Synchronous last resort that kills every child process. Must be idempotent. */
  killAll: () => void;
  quit: () => void;
  onError: (error: unknown) => void;
}

interface Preventable { preventDefault(): void }

/**
 * Owns quit/close ordering: confirm when live, flush persistence, tear down,
 * and always kill children before the process goes away.
 */
export class ShutdownCoordinator {
  private complete = false;
  private liveApproved = false;
  private task: Promise<void> | null = null;

  constructor(private readonly deps: ShutdownDependencies) {}

  get isComplete(): boolean { return this.complete; }
  get isShuttingDown(): boolean { return this.task !== null; }

  private async confirmIfLive(): Promise<boolean> {
    if (this.liveApproved) return true;
    const activity = this.deps.liveActivity();
    if (!isLive(activity)) return true;
    const approved = await this.deps.confirmLive(activity);
    if (approved) this.liveApproved = true;
    return approved;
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
      this.start(true);
      return;
    }
    this.deps.killAll();
  }

  /** Window `close`: confirm when live, then flush. Resolves false when cancelled. */
  async prepareWindowClose(): Promise<boolean> {
    if (!(await this.confirmIfLive())) return false;
    await this.deps.flush();
    return true;
  }

  /** Signals, session end and process exit: skip confirmation, never leave children behind. */
  forceQuit(): void {
    this.liveApproved = true;
    this.deps.quit();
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
      if (!skipConfirmation && !(await this.confirmIfLive())) return;
      await this.deps.flush();
    } catch (error) {
      this.deps.onError(error);
      return;
    }
    try {
      await this.deps.teardown();
    } catch (error) {
      this.deps.onError(error);
    } finally {
      this.deps.killAll();
    }
    this.complete = true;
    this.deps.quit();
  }
}
