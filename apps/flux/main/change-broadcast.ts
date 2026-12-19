import { createCoalescedNotifier } from './coalesced-notifier';

/** Shape of `PhotoService` change events; a bare `change` is a catalog mutation. */
export type CatalogChange = { kind?: 'jobs' | 'selection' | 'missing'; source?: string } | undefined;

export interface ChangeBroadcasterOptions {
  /** Sends the one renderer notification. */
  send: () => void;
  /** Drops derived caches of photos that left the library. */
  prune: () => void;
  delayMs?: number;
}

/**
 * The only path by which catalog changes reach the renderer. Export-job
 * progress is coalesced; a catalog mutation flushes any pending progress
 * notification into itself so it is delivered once; selection changes made by
 * the UI itself are not echoed back (the renderer already holds them), while
 * an agent's selection change is.
 */
export function createChangeBroadcaster(options: ChangeBroadcasterOptions) {
  const notifier = createCoalescedNotifier(options.send, options.delayMs);
  return {
    onChange(change?: CatalogChange) {
      switch (change?.kind) {
        case 'jobs':
          notifier.schedule();
          return;
        case 'selection':
          if (change.source !== 'UI') options.send();
          return;
        case 'missing':
          options.send();
          return;
        default:
          options.prune();
          if (!notifier.flush()) options.send();
      }
    },
    dispose: () => notifier.dispose(),
  };
}
