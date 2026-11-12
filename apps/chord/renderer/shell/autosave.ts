// Crash-recovery autosave. While the document has unsaved changes it is
// snapshotted to main's recovery area at most once per `intervalMs` (a
// throttle with a trailing write, so a long uninterrupted edit still saves
// every interval and the most a crash can lose is one interval of work).
// The snapshot is removed as soon as it is no longer needed: the document
// was saved (no longer dirty), replaced by a different document (the user
// saved or discarded it first), or closed without saving (`discard`).
import type { StoreApi } from 'zustand';
import type { ChordDesktopAPI } from '../../shared/desktop-api';
import type { ChordStore } from '../store/types';

export const AUTOSAVE_INTERVAL_MS = 2000;

interface AutosaveDeps {
  api: Pick<ChordDesktopAPI, 'writeRecovery' | 'clearRecovery'>;
  store: Pick<StoreApi<ChordStore>, 'getState' | 'subscribe'>;
  intervalMs?: number;
  /** Called when a snapshot write or clear fails; autosave keeps trying on the next change. */
  onError?: (error: unknown) => void;
}

export interface Autosave {
  /** Deletes the current document's snapshot (it is being discarded on close). */
  discard(): Promise<void>;
  /** Writes the dirty document now, if it is dirty (e.g. a close was vetoed after `discard`). */
  rearm(): void;
  dispose(): void;
}

export function createAutosave({ api, store, intervalMs = AUTOSAVE_INTERVAL_MS, onError = () => {} }: AutosaveDeps): Autosave {
  // Ids that may have a snapshot on disk, so a clean/replaced document only
  // triggers an IPC call when there is something to delete.
  const onDisk = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = store.getState();
  // `getDocumentSession` reads the live counter, so the session a snapshot
  // belonged to has to be captured by value.
  let lastSession = last.getDocumentSession();

  const clear = (id: string): Promise<void> => {
    onDisk.delete(id);
    return api.clearRecovery(id).catch(onError);
  };

  function cancelTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function writeNow(): void {
    cancelTimer();
    const state = store.getState();
    if (!state.dirty) return;
    const { project, path } = state.document;
    onDisk.add(project.id);
    api.writeRecovery({ project, path }).catch(onError);
  }

  function schedule(): void {
    if (timer !== null) return;
    timer = setTimeout(writeNow, intervalMs);
  }

  function reconcile(state: ChordStore): void {
    const previousId = last.document.project.id;
    const id = state.document.project.id;
    const session = state.getDocumentSession();
    const replaced = session !== lastSession;
    last = state;
    lastSession = session;

    if (replaced) {
      // The old document is gone; its snapshot would resurrect discarded work.
      cancelTimer();
      if (onDisk.has(previousId) && previousId !== id) void clear(previousId);
    }
    if (!state.dirty) {
      cancelTimer();
      if (onDisk.has(id)) void clear(id);
      return;
    }
    schedule();
  }

  const unsubscribe = store.subscribe((state) => {
    if (state.document === last.document && state.dirty === last.dirty && state.getDocumentSession() === lastSession) return;
    reconcile(state);
  });
  // A document restored before this ran (or already dirty) still needs a snapshot.
  if (last.dirty) schedule();

  return {
    discard() {
      cancelTimer();
      return clear(store.getState().document.project.id);
    },
    rearm() {
      if (store.getState().dirty) writeNow();
    },
    dispose() {
      cancelTimer();
      unsubscribe();
    },
  };
}
