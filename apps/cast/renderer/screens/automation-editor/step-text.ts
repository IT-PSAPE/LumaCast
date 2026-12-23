// Every word the flow uses for its own parts, so the canvas, the outline and the
// property panels always say the same thing.
import {
  clockSettings, describeCue, describeTimeCondition, OTHERWISE, reachedSeconds,
  type CueKind, type DescribeCueContext, type TimeCondition, type TriggerBinding, type TriggerType,
} from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { formatDurationInput } from '@renderer/utils/duration-input';
import type { DraftStep } from './automation-draft';

export const STEP_WORDS = {
  cue: 'Cue',
  wait: 'Wait',
  parallel: 'Parallel',
  branch: 'Branch',
  join: 'When all finish',
  decision: 'Decision',
  decisionCheck: 'Time of day',
  path: 'Path',
  otherwise: 'Otherwise',
  trigger: 'Trigger',
} as const;

export const branchName = (index: number): string => `${STEP_WORDS.branch} ${index + 1}`;

const MINUTE_MS = 60_000;

export type WaitUnit = 'seconds' | 'minutes';

/** The unit a wait reads best in: whole and half minutes in minutes, the rest in seconds. */
export function waitUnit(ms: number): WaitUnit {
  return ms >= MINUTE_MS && ms % (MINUTE_MS / 2) === 0 ? 'minutes' : 'seconds';
}

export const unitMs = (unit: WaitUnit): number => (unit === 'minutes' ? MINUTE_MS : 1000);

export function formatWait(ms: number): string {
  const unit = waitUnit(ms);
  return `${Number((ms / unitMs(unit)).toFixed(3))} ${unit === 'minutes' ? 'min' : 's'}`;
}

/** What is left of a wait that is running. */
export function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return seconds < 60 ? `${seconds} s` : formatElapsed(seconds * 1000);
}

/** A run's length, as on a stopwatch: 0:03. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A time of day as this computer writes it, so a label reads like the time field beside it. */
export function formatClockTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export const describePath = (when: TimeCondition): string => describeTimeCondition(when, formatClockTime);

/** One line for a step, as in the outline. */
export function describeStep(step: DraftStep, context: DescribeCueContext): string {
  if (step.kind === 'cue') return describeCue({ kind: step.cueKind, payload: step.payload }, context);
  if (step.kind === 'wait') return `${STEP_WORDS.wait} ${formatWait(step.durationMs)}`;
  return STEP_WORDS[step.kind];
}

export function pathName(step: Extract<DraftStep, { kind: 'decision' }>, pathId: Id): string {
  if (pathId === OTHERWISE) return STEP_WORDS.otherwise;
  const path = step.paths.find((candidate) => candidate.id === pathId);
  return path ? describePath(path.when) : STEP_WORDS.path;
}

export const TRIGGER_WHEN: Record<TriggerType, string> = {
  'slide.activate': 'Slide is activated',
  'slide.take': 'Slide is taken',
  'slide.exit': 'Slide is exited',
  'item.live': 'Item goes live',
  'item.exit': 'Item is exited',
  'overlay.shown': 'Overlay is shown',
  'overlay.hidden': 'Overlay is hidden',
  'media.started': 'Media starts playing',
  'media.ended': 'Media plays to the end',
  'clock.time': 'Clock reaches a time',
  'timer.started': 'Timer starts',
  'timer.reached': 'Timer reaches a time',
  'timer.ended': 'Timer ends',
  'scene.live': 'Scene goes on Program',
  'output.started': 'Stream or recording starts',
  'output.stopped': 'Stream or recording stops',
  'output.failed': 'Stream or recording fails',
  'app.startup': 'LumaCast starts',
  'page.opened': 'Page is opened',
};

interface Group<T> {
  label: string;
  kinds: readonly T[];
}

/** The order triggers are offered in. */
export const TRIGGER_GROUPS: readonly Group<TriggerType>[] = [
  { label: 'Show', kinds: ['slide.activate', 'slide.take', 'slide.exit', 'item.live', 'item.exit', 'overlay.shown', 'overlay.hidden', 'media.started', 'media.ended'] },
  { label: 'Time', kinds: ['clock.time', 'timer.started', 'timer.reached', 'timer.ended'] },
  { label: 'Stream', kinds: ['scene.live', 'output.started', 'output.stopped', 'output.failed'] },
  { label: 'App', kinds: ['app.startup', 'page.opened'] },
];

/** The order cues are offered in, wherever one is picked. */
export const CUE_GROUPS: readonly Group<CueKind>[] = [
  { label: 'Show', kinds: ['overlay.activate', 'mediaLayer.set', 'video.arm', 'audio.arm', 'stage.set', 'slide.next', 'slide.previous', 'slide.show'] },
  { label: 'Clear', kinds: ['overlay.clear', 'overlay.clearAll', 'video.clear', 'audio.clear', 'stage.clear', 'layer.clear', 'layer.clearAll'] },
  { label: 'Timers', kinds: ['timer.start', 'timer.pause', 'timer.reset'] },
  { label: 'Stream', kinds: ['scene.show', 'source.show', 'source.hide', 'source.mute', 'source.unmute', 'output.start', 'output.stop', 'replay.save'] },
  { label: 'Automations', kinds: ['flow.lifecycle'] },
];

const TRIGGER_WORDS: Record<Exclude<TriggerType, 'clock.time' | 'timer.reached'>, string> = {
  'slide.activate': 'Activate',
  'slide.take': 'Take',
  'slide.exit': 'Exit',
  'item.live': 'Live',
  'item.exit': 'Exit',
  'overlay.shown': 'Shown',
  'overlay.hidden': 'Hidden',
  'media.started': 'Starts',
  'media.ended': 'Ends',
  'timer.started': 'Starts',
  'timer.ended': 'Ends',
  'scene.live': 'On Program',
  'output.started': 'Starts',
  'output.stopped': 'Stops',
  'output.failed': 'Fails',
  'app.startup': 'Startup',
  'page.opened': 'Opened',
};

/** What a trigger waits for, in the word or two that follow its source. */
export function triggerWord({ triggerType, config }: Pick<TriggerBinding, 'triggerType' | 'config'>): string {
  if (triggerType === 'clock.time') return describeDays(clockSettings(config)?.days ?? []);
  if (triggerType === 'timer.reached') return `At ${formatDurationInput(reachedSeconds(config) ?? 0)}`;
  return TRIGGER_WORDS[triggerType];
}

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** A weekday as this computer names it. 0 is Sunday, as 2 January 2000 was. */
export function weekdayName(day: number, length: 'long' | 'short' | 'narrow'): string {
  return new Date(2000, 0, 2 + day).toLocaleDateString([], { weekday: length });
}

function describeDays(days: readonly number[]): string {
  if (days.length === 7) return 'Every day';
  const set = days.join();
  if (set === '1,2,3,4,5') return 'Weekdays';
  if (set === '0,6') return 'Weekends';
  return days.map((day) => weekdayName(day, days.length === 1 ? 'long' : 'short')).join(', ');
}
