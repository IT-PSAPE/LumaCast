// Decides what happens when the user (or the OS) asks LumaCloud to quit.
// Downloads and queued work can simply be cancelled. An operation that is
// verifying, replacing or removing an installed app cannot: stopping it
// halfway is exactly how an app ends up half-installed. So quitting while one
// runs asks the user, and "Quit after it finishes" waits for it to settle.
import type { OperationSnapshot } from '../shared/desktop-api';
import { isUncancellableActive } from './suite/operations';

/** Restarting into LumaCloud's own update ends the running app just as quitting does. */
export type QuitPurpose = 'quit' | 'restart';
export type QuitChoice = 'wait' | 'cancel';

export interface QuitGuardDeps {
  operations: () => OperationSnapshot[];
  /** Stops an operation that can still be stopped; its download may be continued later. */
  cancel: (operationId: string) => Promise<void>;
  /** Subscribes to operation changes; returns the unsubscribe. */
  onOperationChange: (listener: () => void) => () => void;
  /** Asks the user what to do about the operations that cannot be stopped. */
  confirm: (busy: OperationSnapshot[], purpose: QuitPurpose) => Promise<QuitChoice>;
  quit: () => void;
  /** Keeps operations from starting to change the disk, without cancelling them. */
  pause: () => void;
  resume: () => void;
}

const ACTIVE = new Set(['queued', 'downloading', 'verifying', 'closing', 'installing', 'removing']);

export function createQuitGuard(deps: QuitGuardDeps) {
  let proceeding = false;
  let deciding = false;

  const busy = (): OperationSnapshot[] => deps.operations().filter((op) => isUncancellableActive(op.status));

  const cancelWhatCanBeCancelled = async (): Promise<void> => {
    const cancellable = deps
      .operations()
      .filter((op) => ACTIVE.has(op.status) && !isUncancellableActive(op.status));
    await Promise.all(cancellable.map((op) => deps.cancel(op.id).catch(() => undefined)));
  };

  const waitUntilSettled = (): Promise<void> =>
    new Promise((resolve) => {
      let unsubscribe: () => void = () => undefined;
      const check = (): void => {
        if (busy().length === 0) {
          unsubscribe();
          resolve();
        }
      };
      unsubscribe = deps.onOperationChange(check);
      check();
    });

  /** Resolves true once nothing is changing the disk any more, false when the user would rather stay. */
  async function settle(purpose: QuitPurpose, stopOthers: () => Promise<void>): Promise<boolean> {
    if (deciding) return false;
    deciding = true;
    try {
      const running = busy();
      if (running.length > 0 && (await deps.confirm(running, purpose)) === 'cancel') return false;
      // Stop everything that has not started changing the disk, so nothing new
      // begins while an active operation finishes. One can also cross the point
      // of no return while it is being cancelled; never quit through it.
      await stopOthers();
      await waitUntilSettled();
      return true;
    } finally {
      deciding = false;
    }
  }

  async function quitWhenSettled(): Promise<void> {
    if (!(await settle('quit', cancelWhatCanBeCancelled))) return;
    proceeding = true;
    deps.quit();
  }

  return {
    /**
     * Ask before restarting into an update. Its installer starts before the app
     * asks to quit, which is too late to protect an operation. The others are only
     * paused: the restart can still fail, and quitting cancels them anyway.
     */
    async readyToRestart(): Promise<boolean> {
      if (deciding) return false;
      deps.pause();
      let ready = false;
      try {
        ready = await settle('restart', async () => {});
        return ready;
      } finally {
        if (!ready) deps.resume();
      }
    },
    /** LumaCloud keeps running after all: let the operations go on. */
    restartFailed: () => deps.resume(),
    /** Wire to `app.on('before-quit')`. Prevents the quit until it is safe. */
    handleBeforeQuit(event: { preventDefault: () => void }): void {
      if (proceeding) return;
      event.preventDefault();
      void quitWhenSettled();
    },
  };
}

/** Copy for the confirmation dialog. */
export function describeBusyOperations(busy: readonly OperationSnapshot[], purpose: QuitPurpose): { message: string; detail: string; wait: string } {
  const first = busy[0];
  const verb = first?.kind === 'uninstall' ? 'An uninstall' : 'An install';
  return {
    message: `${verb} is in progress`,
    detail: purpose === 'quit'
      ? 'Quitting now could leave the app half-installed. LumaCloud will quit as soon as it finishes.'
      : 'Restarting now could leave the app half-installed. LumaCloud will restart as soon as it finishes.',
    wait: purpose === 'quit' ? 'Quit after it finishes' : 'Restart after it finishes',
  };
}
