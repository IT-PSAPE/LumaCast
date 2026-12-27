import type { VideoSize } from '../canvas/output-scaling';

/** Sharp on a tile at twice the pixel density. */
const STILL_SIZE = { width: 480, height: 270 };
const STILL_TIMEOUT_MS = 5000;

/** A small picture as a data URL, or null when there is none to show. */
export type Still = string | null;
/** Takes one still and closes whatever it opened before it settles, also when `signal` cuts it short. */
export type TakeStill<Item> = (item: Item, signal: AbortSignal) => Promise<Still>;
/** Takes a still of each item. Returns how to stop: from then on nothing is reported. */
export type StillQueue = <Item>(items: readonly Item[], take: TakeStill<Item>, onStill: (item: Item, still: Still) => void) => () => void;

export function drawStill(picture: CanvasImageSource, { width, height }: VideoSize): Still {
  const scale = Math.min(1, STILL_SIZE.width / width, STILL_SIZE.height / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const drawing = canvas.getContext('2d', { alpha: false });
  if (!drawing) return null;
  drawing.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

/**
 * Lets at most `limit` stills open something at a time. A still holds its place until it has closed that again, even
 * after it was stopped or gave up, so the limit also holds across a refresh or a pane that is left and opened again.
 */
export function createStillQueue(limit: number): StillQueue {
  let running = 0;
  const waiting: Array<() => Promise<void>> = [];
  const next = () => {
    while (running < limit) {
      const job = waiting.shift();
      if (!job) return;
      running += 1;
      void job().finally(() => { running -= 1; next(); });
    }
  };
  return (items, take, onStill) => {
    let stopped = false;
    const open = new Set<AbortController>();
    waiting.push(...items.map((item) => async () => {
      if (stopped) return;
      const attempt = new AbortController();
      const settle = (still: Still) => {
        if (attempt.signal.aborted) return;
        onStill(item, still);
        attempt.abort();
      };
      open.add(attempt);
      const timer = setTimeout(() => settle(null), STILL_TIMEOUT_MS);
      try { settle(await take(item, attempt.signal)); }
      catch { settle(null); }
      finally { clearTimeout(timer); open.delete(attempt); }
    }));
    next();
    return () => {
      stopped = true;
      for (const attempt of open) attempt.abort();
    };
  };
}
