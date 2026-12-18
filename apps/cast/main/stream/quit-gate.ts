/**
 * Orders quitting around the stream runtime. Nothing in Cast's shutdown (the `isShuttingDown` flag, the NDI teardown,
 * the persistence drain) may run until the operator has confirmed stopping what is live and the stream project has been
 * saved: cancelling must leave every output exactly as it was.
 */
export interface QuitGateDeps {
  /** True once the stream runtime exists; before that there is nothing to confirm or save. */
  hasStreamRuntime(): boolean;
  /** Confirms and saves, unless a forced quit supersedes the request. */
  prepare(isCurrent: () => boolean): Promise<boolean>;
  /** Saves accepted work without waiting for a confirmation. */
  flush(): Promise<void>;
  /** Marks termination and cancels recording encoding. */
  prepareForTermination(): void;
  onForceError(error: unknown): void;
  /** Starts the quit again once it is approved. */
  quit(): void;
}

interface Preventable { preventDefault(): void }

export class QuitGate {
  private approvedFlag = false;
  private preparing: Promise<boolean> | null = null;
  /** A quit arrived while a window close was being confirmed. */
  private quitRequested = false;
  private forced = false;

  constructor(private readonly deps: QuitGateDeps) {}

  get approved(): boolean { return this.approvedFlag; }
  get isForced(): boolean { return this.forced; }
  /** The confirmation or the save is under way. */
  get isPreparing(): boolean { return this.preparing !== null; }

  /** Marks the quit approved without asking: termination signals and fatal errors never wait for a dialog. */
  approve(): void { this.approvedFlag = true; }

  /** Signals and session end must save without waiting for an open confirmation. */
  forceQuit(): void {
    if (this.forced) return;
    this.forced = true;
    if (this.deps.hasStreamRuntime()) {
      try { this.deps.prepareForTermination(); }
      catch (error) { this.deps.onForceError(error); }
    }
    if (this.approvedFlag) return;
    void (async () => {
      try {
        if (this.deps.hasStreamRuntime()) await this.deps.flush();
      } catch (error) {
        this.deps.onForceError(error);
      }
      if (!this.approvedFlag) {
        this.approvedFlag = true;
        this.deps.quit();
      }
    })();
  }

  /** `before-quit`. Returns true when Cast's own shutdown may begin now. */
  handleBeforeQuit(event: Preventable): boolean {
    if (this.approvedFlag) return true;
    if (this.forced) {
      event.preventDefault();
      return false;
    }
    if (!this.deps.hasStreamRuntime()) {
      this.approvedFlag = true;
      return true;
    }
    event.preventDefault();
    if (this.preparing) {
      this.quitRequested = true;
      return false;
    }
    this.preparing = this.deps.prepare(() => !this.forced).then(
      (proceed) => proceed,
      () => false,
    ).then((proceed) => {
      this.preparing = null;
      if (!proceed || this.forced) return false;
      this.approvedFlag = true;
      this.deps.quit();
      return true;
    });
    return false;
  }

  /**
   * Window `close`. Resolves true when the window may close now: the operator confirmed and the project is saved,
   * or the runtime never started, or the app is already quitting with approval. A quit asked for meanwhile takes over
   * and closes the window itself.
   */
  async prepareWindowClose(): Promise<boolean> {
    if (this.approvedFlag || !this.deps.hasStreamRuntime()) return true;
    if (this.preparing || this.forced) return false;
    this.quitRequested = false;
    this.preparing = this.deps.prepare(() => !this.forced).catch(() => false);
    try {
      const proceed = await this.preparing;
      if (this.forced) return false;
      if (!proceed || !this.quitRequested) return proceed;
      this.approvedFlag = true;
      this.deps.quit();
      return false;
    } finally {
      this.preparing = null;
    }
  }
}

/**
 * What `QuitGate.prepare` does: confirm stopping what is live (nothing changes if the operator cancels), then save the
 * stream project. A project that cannot be saved asks the operator: cancelling keeps everything running, and
 * continuing without saving lets the quit or close go ahead, so a failing disk can never trap them in the app.
 */
export function createStreamQuitPreparation(
  host: { confirmQuit(): Promise<boolean>; flush(): Promise<void> },
  confirmDiscard: (error: unknown) => Promise<boolean>,
): (isCurrent?: () => boolean) => Promise<boolean> {
  return async (isCurrent = () => true) => {
    if (!(await host.confirmQuit()) || !isCurrent()) return false;
    try {
      await host.flush();
    } catch (error) {
      if (!isCurrent() || !(await confirmDiscard(error).catch(() => false))) return false;
    }
    return isCurrent();
  };
}
