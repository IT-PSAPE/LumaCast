import { getPriority, setPriority, constants } from 'node:os';
import { app, powerSaveBlocker } from 'electron';

/** The app starts processes of its own while it is live, and Chromium sets the priority of some again. */
const LOOK_EVERY_MS = 2_000;
const { PRIORITY_ABOVE_NORMAL } = constants.priority;

/**
 * While anything goes out, the app comes before other programs that keep the processor busy, and neither the computer
 * nor its display goes to sleep. macOS and Linux let only an administrator raise a priority. Returns a function that
 * ends it.
 */
export function putLiveFirst(isLive: () => boolean): () => void {
  /** What was raised, and what it had before. Chromium keeps some of its processes higher than others. */
  const raised = new Map<number, number>();
  let blocker: number | null = null;

  function raise(pid: number): void {
    try {
      const priority = getPriority(pid);
      // A lower number comes first.
      if (priority <= PRIORITY_ABOVE_NORMAL) return;
      setPriority(pid, PRIORITY_ABOVE_NORMAL);
      raised.set(pid, priority);
    } catch { /* It has ended, or the system does not allow it. */ }
  }

  function restore(pid: number, priority: number): void {
    try {
      if (getPriority(pid) === PRIORITY_ABOVE_NORMAL) setPriority(pid, priority);
    } catch { /* It has ended. */ }
  }

  function look(live: boolean): void {
    if (live) {
      blocker ??= powerSaveBlocker.start('prevent-display-sleep');
      for (const { pid } of app.getAppMetrics()) raise(pid);
      return;
    }
    if (blocker !== null) powerSaveBlocker.stop(blocker);
    blocker = null;
    for (const [pid, priority] of raised) restore(pid, priority);
    raised.clear();
  }

  const timer = setInterval(() => look(isLive()), LOOK_EVERY_MS);
  return () => {
    clearInterval(timer);
    look(false);
  };
}
