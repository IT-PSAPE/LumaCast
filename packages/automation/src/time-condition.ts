import type { ClockTime, TimeCondition } from './model';

const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isClockTime(value: unknown): value is ClockTime {
  return typeof value === 'string' && CLOCK_TIME.test(value);
}

function minutesOf(time: ClockTime): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** Whether a condition holds at `now`, read on this computer's local clock. */
export function matchesTime(when: TimeCondition, now: Date): boolean {
  const minute = now.getHours() * 60 + now.getMinutes();
  switch (when.kind) {
    case 'before': return minute < minutesOf(when.time);
    case 'after': return minute >= minutesOf(when.time);
    case 'at': return minute === minutesOf(when.time);
    case 'between': {
      const from = minutesOf(when.from);
      const to = minutesOf(when.to);
      return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
    }
  }
}

/** The words on a path's label: "Before 11:00". `formatTime` writes each time the way the reader's clock does. */
export function describeTimeCondition(when: TimeCondition, formatTime: (time: ClockTime) => string = (time) => time): string {
  switch (when.kind) {
    case 'before': return `Before ${formatTime(when.time)}`;
    case 'after': return `After ${formatTime(when.time)}`;
    case 'between': return `${formatTime(when.from)} to ${formatTime(when.to)}`;
    case 'at': return `At ${formatTime(when.time)}`;
  }
}
