import type { Event, WebContents } from 'electron';
import type { StreamHost } from './create-stream-host';

export interface UnloadGateDependencies {
  /** The page may go: a close or quit was confirmed and its project saved. */
  isApproved: () => boolean;
  /** A close or quit is being prepared; it unloads the page itself once approved. */
  isClosing: () => boolean;
  /** Reports a project that could not be saved; the page stays. */
  onError: (error: unknown) => void;
}

/**
 * The studio renderer refuses every unload (`beforeunload`) so an unsaved project revision is never lost. Any window
 * that hosts it must attach this gate, or it could never close, quit or reload: an approved close or quit goes ahead,
 * and a reload is issued again once the operator agreed to stop what is live and the project is saved.
 */
export function attachUnloadGate(
  contents: Pick<WebContents, 'on' | 'reload' | 'isDestroyed'>,
  host: Pick<StreamHost, 'confirmReload' | 'flush' | 'resume'>,
  deps: UnloadGateDependencies,
): void {
  let reloadTask: Promise<void> | null = null;
  let reloadApproved = false;
  const reload = async (): Promise<void> => {
    if (!(await host.confirmReload())) return;
    await host.flush();
    // The close or quit saves again when it goes ahead; if it is cancelled, the page must accept edits.
    if (deps.isClosing()) { host.resume(); return; }
    if (contents.isDestroyed()) return;
    reloadApproved = true;
    contents.reload();
  };
  contents.on('will-prevent-unload', (event: Event) => {
    if (deps.isApproved() || reloadApproved) {
      reloadApproved = false;
      // Prevents the renderer's prevention: the page unloads.
      event.preventDefault();
      return;
    }
    if (reloadTask || deps.isClosing()) return;
    reloadTask = reload().catch(deps.onError).finally(() => { reloadTask = null; });
  });
}
