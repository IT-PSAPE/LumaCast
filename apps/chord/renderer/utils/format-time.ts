// Pure time-display formatting, shared by the transport bar's readout, the
// timeline ruler's tick labels, the status bar and screen-reader announcements.

function pad(value: number, width = 2): string {
  return String(Math.max(0, Math.trunc(value))).padStart(width, '0');
}

/** `MM:SS:FF` — minutes, seconds, and the frame within the current second at `fps`. */
export function formatTimecode(ms: number, fps: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(totalMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const frame = fps > 0 ? Math.floor(((totalMs % 1000) / 1000) * fps) : 0;
  return `${pad(minutes)}:${pad(seconds)}:${pad(frame)}`;
}

/**
 * `M:SS.mmm` — the one clock format the app shows (transport readout, ruler,
 * status bar, cue timing fields, announcements): minutes unpadded, seconds,
 * milliseconds.
 */
export function formatClock(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(totalMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${pad(seconds)}.${pad(totalMs % 1000, 3)}`;
}

/** A locale time for a snapshot, e.g. "2:32 PM" today or "Nov 11, 2:32 PM" on another day. */
export function formatRecoveryTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'an earlier session';
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
}
