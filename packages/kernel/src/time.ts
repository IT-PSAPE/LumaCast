// Moved from app/core/utils.ts (#219). Implementation is byte-identical:
// app/database/test-support.ts patches the ambient `Date` global for
// deterministic runs (#200) — that patch depends on `nowIso` still calling
// `new Date()` exactly as written here.
export const nowIso = (): string => new Date().toISOString();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Formats an elapsed timestamp using the app's compact relative-time labels. */
export function formatRelativeAge(timestamp: number, now: number): string {
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
