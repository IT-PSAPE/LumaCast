import { getPriority, setPriority, constants } from 'node:os';
import { app, powerSaveBlocker } from 'electron';

/** The app starts processes of its own while it is live, and Chromium sets the priority of some again. */
const LOOK_EVERY_MS = 2_000;
const { PRIORITY_ABOVE_NORMAL, PRIORITY_NORMAL } = constants.priority;

/**
 * While anything goes out, the app comes before other programs that keep the processor busy, and neither the computer
 * nor its display goes to sleep. macOS and Linux let only an administrator raise a priority. Returns a function that
 * ends it.
 */
export function putLiveFirst(isLive: () => boolean): () => void {
  const raised = new Set<number>();
  let blocker: number | null = null;

  function set(pid: number, priority: number): boolean {
    try {
      if (getPriority(pid) !== priority) setPriority(pid, priority);
      return true;
    } catch {
      // It has ended, or the system does not allow it.
      return false;
    }
  }

  function look(live: boolean): void {
    if (live) {
      blocker ??= powerSaveBlocker.start('prevent-display-sleep');
      for (const { pid } of app.getAppMetrics()) if (set(pid, PRIORITY_ABOVE_NORMAL)) raised.add(pid);
      return;
    }
    if (blocker !== null) powerSaveBlocker.stop(blocker);
    blocker = null;
    for (const pid of raised) set(pid, PRIORITY_NORMAL);
    raised.clear();
  }

  const timer = setInterval(() => look(isLive()), LOOK_EVERY_MS);
  return () => {
    clearInterval(timer);
    look(false);
  };
}
