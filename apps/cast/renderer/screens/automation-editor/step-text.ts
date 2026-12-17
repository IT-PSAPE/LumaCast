// Every word the flow uses for its own parts, so the canvas, the outline and the
// property panels always say the same thing.
import { describeCue, describeTimeCondition, OTHERWISE, type DescribeCueContext, type TimeCondition, type TriggerType } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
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
  'app.startup': 'LumaCast starts',
};
