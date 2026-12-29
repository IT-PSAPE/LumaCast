// Decides what happens when the user (or the OS) asks LumaCloud to quit.
// Downloads and queued work can simply be cancelled. An operation that is
// verifying, replacing or removing an installed app cannot: stopping it
// halfway is exactly how an app ends up half-installed. So quitting while one
// runs asks the user, and "Quit after it finishes" waits for it to settle.
import type { OperationSnapshot } from '../shared/desktop-api';
import { isUncancellableActive } from './suite/operations';

export type QuitChoice = 'wait' | 'cancel';

export interface QuitGuardDeps {
  operations: () => OperationSnapshot[];
  /** Stops an operation that can still be stopped; its download may be continued later. */
  cancel: (operationId: string) => Promise<void>;
  /** Subscribes to operation changes; returns the unsubscribe. */
  onOperationChange: (listener: () => void) => () => void;
  /** Asks the user what to do about the operations that cannot be stopped. */
  confirm: (busy: OperationSnapshot[]) => Promise<QuitChoice>;
  quit: () => void;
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

  async function run(): Promise<void> {
    try {
      const running = busy();
      if (running.length > 0) {
        if ((await deps.confirm(running)) === 'cancel') return;
        // Stop everything that has not started changing the disk, so nothing
        // new begins while the active operation finishes.
        await cancelWhatCanBeCancelled();
        await waitUntilSettled();
      } else {
        await cancelWhatCanBeCancelled();
        // An operation can cross the point of no return while it is being
        // cancelled; never quit through it.
        await waitUntilSettled();
      }
      proceeding = true;
      deps.quit();
    } finally {
      deciding = false;
    }
  }

  return {
    /** Wire to `app.on('before-quit')`. Prevents the quit until it is safe. */
    handleBeforeQuit(event: { preventDefault: () => void }): void {
      if (proceeding) return;
      event.preventDefault();
      if (deciding) return;
      deciding = true;
      void run();
    },
  };
}

/** Copy for the confirmation dialog. */
export function describeBusyOperations(busy: readonly OperationSnapshot[]): { message: string; detail: string } {
  const first = busy[0];
  const verb = first?.kind === 'uninstall' ? 'An uninstall' : 'An install';
  return {
    message: `${verb} is in progress`,
    detail:
      'Quitting now could leave the app half-installed. LumaCloud will quit as soon as it finishes.',
  };
}
