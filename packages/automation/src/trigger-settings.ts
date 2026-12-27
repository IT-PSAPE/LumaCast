// What a trigger needs besides its source, read out of its stored `config`.
import type { Id } from '@lumacast/kernel';
import { FORMER_STREAM_OUTPUTS, STREAM_OUTPUTS, type ClockTime, type TriggerBinding, type TriggerType } from './model';
import { isClockTime } from './time-condition';

type Config = TriggerBinding['config'];

export interface ClockSettings {
  time: ClockTime;
  /** Days of the week it runs on, in order. 0 is Sunday. */
  days: number[];
}

/** The source of an output trigger that means YouTube, Zoom or a custom server, whichever it is. */
export const ANY_STREAM = 'stream';
export const TRIGGER_PAGES = ['show', 'stream'] as const;
export type TriggerPage = (typeof TRIGGER_PAGES)[number];

export function clockSettings({ time, days }: Config): ClockSettings | null {
  if (!isClockTime(time) || !Array.isArray(days) || days.length === 0) return null;
  const valid = days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) && new Set(days).size === days.length;
  return valid ? { time, days: [...days as number[]].sort((a, b) => a - b) } : null;
}

/** Seconds left on a countdown, or gone by on a stopwatch. */
export function reachedSeconds({ seconds }: Config): number | null {
  return typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 0 ? seconds : null;
}

export function triggerSceneName({ name }: Config): string | null {
  return typeof name === 'string' && name.length > 0 ? name : null;
}

/** Why a trigger could never fire as written, or null. Slide triggers are left as they always were. */
export function triggerProblem(triggerType: TriggerType, sourceId: Id | null, config: Config): string | null {
  switch (triggerType) {
    case 'slide.activate':
    case 'slide.take':
    case 'slide.exit':
    case 'app.startup':
      return null;
    case 'clock.time':
      return clockSettings(config) ? null : 'config needs a `time` as "HH:mm" and `days`, a list of weekdays from 0 (Sunday) to 6';
    case 'page.opened':
      return (TRIGGER_PAGES as readonly (string | null)[]).includes(sourceId) ? null : `sourceId must be one of [${TRIGGER_PAGES.join(', ')}]`;
    case 'output.started':
    case 'output.stopped':
    case 'output.failed':
      return ([ANY_STREAM, ...STREAM_OUTPUTS, ...FORMER_STREAM_OUTPUTS] as (string | null)[]).includes(sourceId) ? null : `sourceId must be one of [${[ANY_STREAM, ...STREAM_OUTPUTS].join(', ')}]`;
    case 'timer.reached':
      if (reachedSeconds(config) === null) return 'config needs `seconds`, a whole number';
      break;
    default:
      break;
  }
  return sourceId ? null : 'sourceId must say what to watch';
}
