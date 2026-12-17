/**
 * Orders quitting around the stream runtime. Nothing in Cast's shutdown (the `isShuttingDown` flag, the NDI teardown,
 * the persistence drain) may run until the operator has confirmed stopping what is live and the stream project has been
 * saved: cancelling must leave every output exactly as it was.
 */
export interface QuitGateDeps {
  /** True once the stream runtime exists; before that there is nothing to confirm or save. */
  hasStreamRuntime(): boolean;
  /** Confirms stopping live outputs (when any) and saves the stream project. Resolves false to cancel. */
  prepare(): Promise<boolean>;
  /** Starts the quit again once it is approved. */
  quit(): void;
}

interface Preventable { preventDefault(): void }

export class QuitGate {
  private approvedFlag = false;
  private preparing: Promise<boolean> | null = null;
  /** A quit arrived while a window close was being confirmed. */
  private quitRequested = false;

  constructor(private readonly deps: QuitGateDeps) {}

  get approved(): boolean { return this.approvedFlag; }
  /** The confirmation or the save is under way. */
  get isPreparing(): boolean { return this.preparing !== null; }

  /** Marks the quit approved without asking: termination signals and fatal errors never wait for a dialog. */
  approve(): void { this.approvedFlag = true; }

  /** `before-quit`. Returns true when Cast's own shutdown may begin now. */
  handleBeforeQuit(event: Preventable): boolean {
    if (this.approvedFlag) return true;
    if (!this.deps.hasStreamRuntime()) {
      this.approvedFlag = true;
      return true;
    }
    event.preventDefault();
    if (this.preparing) {
      this.quitRequested = true;
      return false;
    }
    this.preparing = this.deps.prepare().then(
      (proceed) => proceed,
      () => false,
    ).then((proceed) => {
      this.preparing = null;
      if (!proceed) return false;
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
    if (this.preparing) return false;
    this.quitRequested = false;
    this.preparing = this.deps.prepare().catch(() => false);
    try {
      const proceed = await this.preparing;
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
 * stream project. A project that cannot be saved cancels the quit, as it does in LumaStream, and tells the operator.
 */
export function createStreamQuitPreparation(
  host: { confirmQuit(): Promise<boolean>; flush(): Promise<void> },
  onSaveError: (error: unknown) => void,
): () => Promise<boolean> {
  return async () => {
    if (!(await host.confirmQuit())) return false;
    try {
      await host.flush();
    } catch (error) {
      onSaveError(error);
      return false;
    }
    return true;
  };
}
