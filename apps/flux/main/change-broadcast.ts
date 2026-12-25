import type { ChangeEvent } from '@lumacast/photo-library';

const PROGRESS_MS = 100;

/**
 * Tells the window that the library changed. What a person or the assistant
 * did goes out at once; progress and background news are gathered. A selection
 * made in the window is not sent back to it.
 */
export function createChangeBroadcaster(send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => {
    clearTimeout(timer);
    timer = undefined;
    send();
  };
  return {
    onChange(change?: ChangeEvent) {
      if (change?.kind === 'jobs' || change?.kind === 'background') timer ??= setTimeout(now, PROGRESS_MS);
      else if (change?.kind !== 'selection' || change.source !== 'UI') now();
    },
    dispose: () => clearTimeout(timer),
  };
}
