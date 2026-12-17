import type { Event, WebContents } from 'electron';
import type { StreamHost } from './create-stream-host';

export interface UnloadGateDependencies {
  /** The page may go: a close or quit was confirmed and its project saved. */
  isApproved: () => boolean;
  /** A close or quit is being prepared; it unloads the page itself once approved. */
  isClosing: () => boolean;
  /** Reports a project that could not be saved; the page stays. */
  onError: (error: unknown) => void;
  /** Runs only after the operator approves and the project is saved. */
  beforeReload?: () => void | Promise<void>;
  /** Arms renderer recovery immediately before the reload. */
  onReload?: () => void;
}

/**
 * The studio renderer refuses every unload (`beforeunload`) so an unsaved project revision is never lost. Any window
 * that hosts it must attach this gate, or it could never close, quit or reload: an approved close or quit goes ahead,
 * and a reload is issued again once the operator agreed to stop what is live and the project is saved.
 */
export function attachUnloadGate(
  contents: Pick<WebContents, 'on' | 'reload' | 'reloadIgnoringCache' | 'isDestroyed'>,
  host: Pick<StreamHost, 'confirmReload' | 'flush' | 'resume'>,
  deps: UnloadGateDependencies,
): (ignoreCache?: boolean) => Promise<void> {
  let reloadTask: Promise<void> | null = null;
  let reloadApproved = false;
  const reload = async (ignoreCache: boolean): Promise<void> => {
    if (!(await host.confirmReload()) || deps.isClosing()) return;
    await host.flush('reload');
    // A confirmed close owns the same flush. Release only a reload-owned freeze.
    if (deps.isClosing()) { host.resume('reload'); return; }
    if (contents.isDestroyed()) return;
    try {
      await deps.beforeReload?.();
    } catch (error) {
      host.resume('reload');
      throw error;
    }
    if (deps.isClosing()) { host.resume('reload'); return; }
    if (contents.isDestroyed()) return;
    deps.onReload?.();
    reloadApproved = true;
    try {
      if (ignoreCache) contents.reloadIgnoringCache();
      else contents.reload();
    } catch (error) {
      reloadApproved = false;
      host.resume('reload');
      throw error;
    }
  };
  const requestReload = (ignoreCache = false): Promise<void> => {
    if (reloadTask) return reloadTask;
    if (deps.isClosing()) return Promise.resolve();
    reloadTask = reload(ignoreCache).catch(deps.onError).finally(() => { reloadTask = null; });
    return reloadTask;
  };
  contents.on('will-prevent-unload', (event: Event) => {
    if (deps.isApproved() || reloadApproved) {
      reloadApproved = false;
      // Prevents the renderer's prevention: the page unloads.
      event.preventDefault();
      return;
    }
    void requestReload();
  });
  // A page without a beforeunload handler may reload without emitting
  // will-prevent-unload. Do not carry approval into the next page.
  contents.on('did-navigate', () => { reloadApproved = false; });
  return requestReload;
}
