// Turns what a caller can see (a clock, timer states, Stream's outputs) into the
// triggers that fire. Each compares now with before, so what was already true when
// watching began fires nothing.
import type { Id } from '@lumacast/kernel';
import { IDLE_TIMER_RUN_STATE, resolveTimerReading, type Timer, type TimerReading, type TimerRunState } from '@lumacast/composition';
import type { AutomationTriggerEventDetail } from './events';
import { STREAM_OUTPUTS, type StreamOutput, type TriggerBinding } from './model';
import type { AutomationClock, AutomationTimerHandle } from './runtime';
import { ANY_STREAM, clockSettings, reachedSeconds, triggerSceneName } from './trigger-settings';

type Bindings = readonly TriggerBinding[];

const byBinding = ({ triggerType, sourceId, id }: TriggerBinding): AutomationTriggerEventDetail => ({ triggerType, sourceId, bindingId: id });

// ─── Time of day ────────────────────────────────────────────────────

const MINUTE_MS = 60_000;

/** Calls `onMinute` as each minute begins. Minutes that pass while the computer sleeps are left out, not caught up on. */
export function watchMinutes(clock: AutomationClock, onMinute: (minute: Date) => void): () => void {
  let handle: AutomationTimerHandle;
  let last = Math.floor(clock.now() / MINUTE_MS);
  const wait = (): void => {
    handle = clock.setTimeout(() => {
      const minute = Math.floor(clock.now() / MINUTE_MS);
      // A minute back is a timer that woke early, or a clock corrected by a moment.
      const isNew = minute !== last && minute !== last - 1;
      if (isNew) last = minute;
      wait();
      if (isNew) onMinute(new Date(minute * MINUTE_MS));
    }, MINUTE_MS - (clock.now() % MINUTE_MS));
  };
  wait();
  return () => { clock.clearTimeout(handle); };
}

/** The clock triggers set for this minute, on this computer's local time. */
export function clockTriggers(bindings: Bindings, minute: Date): AutomationTriggerEventDetail[] {
  const time = `${String(minute.getHours()).padStart(2, '0')}:${String(minute.getMinutes()).padStart(2, '0')}`;
  return bindings.filter((binding) => {
    const settings = binding.triggerType === 'clock.time' ? clockSettings(binding.config) : null;
    return settings !== null && settings.time === time && settings.days.includes(minute.getDay());
  }).map(byBinding);
}

// ─── Timers ─────────────────────────────────────────────────────────

interface SeenTimer {
  timer: Timer;
  run: TimerRunState;
  reading: TimerReading;
}
export interface SeenTimers {
  atMs: number;
  timers: ReadonlyMap<Id, SeenTimer>;
}

/** Longer than this between two looks and the computer was asleep, or nobody was watching: what a timer passed meanwhile is old news. */
const MISSED_MS = 5_000;

export function seeTimers(timers: readonly Timer[], runStates: Readonly<Record<Id, TimerRunState>>, nowMs: number): SeenTimers {
  return {
    atMs: nowMs,
    timers: new Map(timers.map((timer) => {
      const run = runStates[timer.id] ?? IDLE_TIMER_RUN_STATE;
      return [timer.id, { timer, run, reading: resolveTimerReading(timer, run, nowMs) }];
    })),
  };
}

/** Started from the top, which carrying on after a pause is not. */
function startedFromTop(before: SeenTimer, now: SeenTimer): boolean {
  if (now.timer.kind === 'countdown-to-time' || now.run.status !== 'running') return false;
  return before.run.status === 'idle' || (now.run.accumulatedMs === 0 && now.run.startedAtMs !== before.run.startedAtMs);
}

const isOver = ({ reading: { phase } }: SeenTimer): boolean => phase === 'finished' || phase === 'overrun';

function passed(before: SeenTimer, now: SeenTimer, started: boolean, atSeconds: number): boolean {
  if (now.timer.kind !== 'countdown-to-time' && now.run.status !== 'running') return false;
  const direction = now.timer.kind === 'elapsed' ? 1 : -1;
  const from = started ? resolveTimerReading(now.timer, IDLE_TIMER_RUN_STATE, 0).seconds : before.reading.seconds;
  const toGo = (atSeconds - from) * direction;
  // A timer that starts exactly at the time has reached it. One that was already there has not reached it again.
  return (started ? toGo >= 0 : toGo > 0) && (now.reading.seconds - atSeconds) * direction >= 0;
}

export function timerTriggers(bindings: Bindings, before: SeenTimers, now: SeenTimers): AutomationTriggerEventDetail[] {
  const fired: AutomationTriggerEventDetail[] = [];
  const missed = now.atMs - before.atMs > MISSED_MS;
  for (const [id, seen] of now.timers) {
    const previous = before.timers.get(id);
    if (!previous) continue;
    const started = startedFromTop(previous, seen);
    if (started) fired.push({ triggerType: 'timer.started', sourceId: id });
    // Setting a countdown to another time is not the same as getting there.
    if (!started && (missed || previous.timer.targetTime !== seen.timer.targetTime)) continue;
    for (const binding of bindings) {
      if (binding.triggerType !== 'timer.reached' || binding.sourceId !== id) continue;
      const seconds = reachedSeconds(binding.config);
      if (seconds !== null && passed(previous, seen, started, seconds)) fired.push(byBinding(binding));
    }
    if (isOver(seen) && (started || !isOver(previous))) fired.push({ triggerType: 'timer.ended', sourceId: id });
  }
  return fired;
}

// ─── Stream ─────────────────────────────────────────────────────────

export type StreamOutputState = 'off' | 'starting' | 'on' | 'paused' | 'error';
/** Every output that is live, and what each one's state was. An output that is reconnecting stays live. */
export interface SeenOutputs {
  states: Readonly<Record<StreamOutput, StreamOutputState>>;
  live: ReadonlySet<StreamOutput>;
}

const STREAMS: readonly StreamOutput[] = ['youtube', 'zoom', 'custom'];

export function seeOutputs(before: SeenOutputs | null, states: SeenOutputs['states']): SeenOutputs {
  return {
    states,
    live: new Set(STREAM_OUTPUTS.filter((id) => {
      const state = states[id];
      return state === 'on' || state === 'paused' || (state === 'starting' && before?.live.has(id));
    })),
  };
}

export function outputTriggers(before: SeenOutputs, now: SeenOutputs): AutomationTriggerEventDetail[] {
  const fired: AutomationTriggerEventDetail[] = [];
  const compare = (sourceId: string, wasLive: boolean, isLive: boolean, failed: boolean): void => {
    if (isLive && !wasLive) fired.push({ triggerType: 'output.started', sourceId });
    if (wasLive && !isLive) fired.push({ triggerType: 'output.stopped', sourceId });
    if (failed) fired.push({ triggerType: 'output.failed', sourceId });
  };
  const failed = (id: StreamOutput): boolean => now.states[id] === 'error' && before.states[id] !== 'error';
  for (const id of STREAM_OUTPUTS) compare(id, before.live.has(id), now.live.has(id), failed(id));
  const any = (seen: SeenOutputs): boolean => STREAMS.some((id) => seen.live.has(id));
  compare(ANY_STREAM, any(before), any(now), STREAMS.some(failed));
  return fired;
}

/** The triggers of the scene that just went on Program. One made on another computer is found by the scene's name. */
export function sceneTriggers(bindings: Bindings, scenes: readonly { id: Id; name: string }[], programSceneId: Id): AutomationTriggerEventDetail[] {
  return bindings.filter((binding) => (
    binding.triggerType === 'scene.live'
    && findNamed(scenes, binding.sourceId, triggerSceneName(binding.config))?.id === programSceneId
  )).map(byBinding);
}

/** A Stream scene or source by id, or else by name. */
export function findNamed<T extends { id: Id; name: string }>(list: readonly T[], id: Id | null, name: string | null): T | undefined {
  return list.find((entry) => entry.id === id) ?? list.find((entry) => entry.name === name);
}
