/**
 * Tiny publish/subscribe channel for screen-reader announcements that do not
 * come from project-state diffs (keyboard nudges, dock resizing and reordering).
 * The polite live region in `chrome/operator-announcer.tsx` is the only subscriber.
 */
type Listener = (message: string) => void;

const listeners = new Set<Listener>();

export function announce(message: string): void {
  if (!message) return;
  for (const listener of listeners) listener(message);
}

export function subscribeToAnnouncements(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
