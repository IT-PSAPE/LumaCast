export function isSameDay(a: Date, b: Date): boolean {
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

/** `Goes live at 10 AM` today, `Goes live Wed 19:00` after that. */
export function formatGoesLive(startsAt: number, now: number = Date.now()): string {
  const value = new Date(startsAt).toISOString();
  const start = formatScheduleShort(value, now);
  return start === formatScheduleClock(value) ? `Goes live at ${start}` : `Goes live ${start}`;
}
