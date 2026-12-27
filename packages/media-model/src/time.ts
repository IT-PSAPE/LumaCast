import type { Part, Trim } from './types';

/** "0:41:05", or "1:29:03.6" with tenths. Hours always show. */
export function formatTime(seconds: number, options: { tenths?: boolean } = {}): string {
  const scale = options.tenths ? 10 : 1;
  // Round once, as a whole number, before splitting: rounding the seconds alone can show 60.
  const units = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * scale)) : 0;
  const total = Math.floor(units / scale);
  const two = (value: number) => String(value).padStart(2, '0');
  const text = `${Math.floor(total / 3600)}:${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
  return options.tenths ? `${text}.${units % 10}` : text;
}

const number = String.raw`(\d+(?:\.\d*)?|\.\d+)`;
const clock = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d*)?|\.\d+)$/;
const spoken = new RegExp(
  `^(?:${number}h(?:(?:ou)?rs?)?)?(?:${number}m(?:in(?:ute)?s?)?)?(?:${number}s(?:ec(?:ond)?s?)?)?$`,
);

/** Seconds from "1:02:03.4", "2:03", "95" or "1h 2m 3s". Null when it is not a time. */
export function parseTime(text: string): number | null {
  const input = text.trim().toLowerCase().replace(',', '.').replace(/\s*:\s*/g, ':');
  if (!input) return null;
  const digits = clock.exec(input);
  if (digits) {
    const [, hours, minutes, seconds] = digits;
    if ((minutes !== undefined && Number(seconds) >= 60) || (hours !== undefined && Number(minutes) >= 60)) return null;
    return tidy(Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds));
  }
  // "1 2" is not a time, so spaces only go once the plain numbers have been ruled out.
  const words = spoken.exec(input.replace(/\s+/g, ''));
  if (!words) return null;
  return tidy(Number(words[1] ?? 0) * 3600 + Number(words[2] ?? 0) * 60 + Number(words[3] ?? 0));
}

function tidy(seconds: number): number | null {
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) / 1000 : null;
}

/** Length of the result in seconds, after trimming and the speed change. */
export function keptDuration(trim: Trim, duration: number, speed = 1): number {
  return partsOf(trim, duration).reduce((sum, { start, end }) => sum + Math.max(0, end - start), 0) / speed;
}

/** The parts that are kept, in order. Always at least one, which has no length or less when the times are wrong. */
export function partsOf({ start, end, cuts = [] }: Trim, duration: number): Part[] {
  const starts = [Math.max(0, start), ...cuts.map((cut) => cut.end)];
  const ends = [...cuts.map((cut) => cut.start), Math.min(end ?? duration, duration)];
  return starts.map((from, index) => ({ start: from, end: ends[index]! }));
}

/** Nothing is left out, apart from what rounding loses. */
export function keepsAll(trim: Trim, duration: number): boolean {
  return keptDuration(trim, duration) > duration - 0.001;
}
