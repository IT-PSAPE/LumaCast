/** Joins the parts of a detail line that are known; unknown parts are left out. */
export function joinDetail(parts: ReadonlyArray<string | null | undefined | false>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** `10 AM` / `10:30 AM`, or `10:00` / `10:30` on a 24-hour clock; '' when the value is not a date. */
export function formatScheduleClock(value: string, locale?: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  // A bare hour only reads as a time next to AM or PM.
  const { hour12 } = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions();
  return date.toLocaleTimeString(locale, date.getMinutes() === 0 && hour12 ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
}

/** `10 AM` today, `Wed 19:00` within the week, `Sun 27 Dec, 10:00` after that; '' when the time is unknown. */
export function formatScheduleShort(value: string, now: number = Date.now()): string {
  const clock = formatScheduleClock(value);
  if (!clock) return '';
  const date = new Date(value);
  if (isSameDay(date, new Date(now))) return clock;
  const daysAhead = (new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000;
  const weekday = date.toLocaleDateString(undefined, { weekday: 'short' });
  return daysAhead > 0 && daysAhead < 7 ? `${weekday} ${clock}` : `${weekday} ${date.getDate()} ${date.toLocaleDateString(undefined, { month: 'short' })}, ${clock}`;
}

/** `Scheduled for today, 10:00` or `Scheduled for Mon 3 Nov, 10:00`; '' when the time is unknown. */
export function formatScheduledFor(value: string, now: number = Date.now()): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const clock = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = isSameDay(date, new Date(now))
    ? 'today'
    : date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return `Scheduled for ${day}, ${clock}`;
}

/** `1.8 GB`, or null when the size is unknown. */
export function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** `6,000 kbps`, or null when unknown. */
export function formatKbps(kbps: number | null | undefined): string | null {
  if (kbps === null || kbps === undefined || !Number.isFinite(kbps) || kbps <= 0) return null;
  return `${new Intl.NumberFormat().format(Math.round(kbps))} kbps`;
}
