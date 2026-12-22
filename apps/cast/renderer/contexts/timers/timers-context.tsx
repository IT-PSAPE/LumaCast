// First-class timers — renderer runtime.
//
// Timers are a global named entity: their persisted config lives in the
// project snapshot (via `useProjectContent`) and flows through the same
// `castApi` + `mutatePatch` path every other snapshot-table mutation uses
// (see `slide-tag-manager.tsx` for the pattern this mirrors). Run state
// (start/pause/reset) is volatile — never persisted — because this is a
// single-BrowserWindow app: it lives here as plain React state, not IPC.
//
// This provider is the sole place that ticks: it recomputes `readings` on a
// 250ms interval only while something is actually moving (a timer running,
// or a countdown-to-time timer, which is always wall-clock-live regardless
// of its run state), and otherwise only recomputes on input change. Every
// `BindingProvider` value in the app reads `timerReadings` from here so the
// live show, NDI outputs, and editor previews all agree on one clock.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import {
  IDLE_TIMER_RUN_STATE,
  pauseTimerRun,
  resetTimerRun,
  resolveTimerReading,
  startTimerRun,
  type Timer,
  type TimerReading,
  type TimerRunState,
} from '@lumacast/composition';
import type { TimerCreateInput } from '@lumacast/protocol';
import { useCast } from '../app-context';
import { useProjectContent } from '../use-project-content';
import { admitLive, admitLiveAll, useFollowsHost, useSessionStore } from '../session/session-store';
import { PERFORMED, performRefused, useLivePort, type LivePort } from '../session/live-ports';
import { useLatest } from '../../hooks/use-latest';
import { castApi } from '@renderer/runtime/cast-gateway';

const READING_TICK_MS = 250;

export interface TimersContextValue {
  /** Snapshot timers sorted by persisted `order`. */
  timers: Timer[];
  timersById: ReadonlyMap<Id, Timer>;
  runStates: Readonly<Record<Id, TimerRunState>>;
  /** Live reading per timer id — recomputed on the rule described above. */
  readings: Readonly<Record<Id, TimerReading>>;
  createTimer(input?: Partial<Pick<Timer, 'name' | 'kind' | 'durationSeconds' | 'format'>>): Promise<Timer | null>;
  updateTimer(id: Id, patch: Partial<Omit<Timer, 'id' | 'createdAt' | 'updatedAt'>>): Promise<void>;
  deleteTimer(id: Id): Promise<void>;
  duplicateTimer(id: Id): Promise<Timer | null>;
  start(id: Id): void;
  pause(id: Id): void;
  toggle(id: Id): void;
  reset(id: Id): void;
  startAll(): void;
  pauseAll(): void;
  resetAll(): void;
}

type TimerCommand = 'start' | 'pause' | 'reset';
const TIMER_COMMANDS: Record<TimerCommand, (state: TimerRunState, nowMs: number) => TimerRunState> = {
  start: startTimerRun, pause: pauseTimerRun, reset: resetTimerRun,
};
const TIMER_INTENTS = { 'timer.start': 'start', 'timer.pause': 'pause', 'timer.reset': 'reset' } as const;

const TimersContext = createContext<TimersContextValue | null>(null);

/** Whether a timer's reading can still change without any run-state action. */
function tickingTimer(timer: Timer, runStates: Readonly<Record<Id, TimerRunState>>): boolean {
  if (timer.kind === 'countdown-to-time') return true;
  return (runStates[timer.id] ?? IDLE_TIMER_RUN_STATE).status === 'running';
}

/**
 * Recomputes every timer's reading, preserving both the outer object and each
 * unchanged `TimerReading` by reference when nothing text/phase/color-visible
 * changed — readers keyed off a single reading (a timers-panel row, a bound
 * text element) skip re-rendering when their own timer didn't move.
 */
function computeReadings(
  timers: readonly Timer[],
  runStates: Readonly<Record<Id, TimerRunState>>,
  nowMs: number,
  prev: Readonly<Record<Id, TimerReading>>,
  hostClockOffsetMs: number,
): Readonly<Record<Id, TimerReading>> {
  let changed = Object.keys(prev).length !== timers.length;
  const next: Record<Id, TimerReading> = {};
  for (const timer of timers) {
    const state = runStates[timer.id] ?? IDLE_TIMER_RUN_STATE;
    // Run states are already on this machine's clock. A time of day is not: everyone counts to the host's.
    const reading = resolveTimerReading(timer, state, timer.kind === 'countdown-to-time' ? nowMs + hostClockOffsetMs : nowMs);
    const prevReading = prev[timer.id];
    if (prevReading && prevReading.text === reading.text && prevReading.phase === reading.phase && prevReading.color === reading.color) {
      next[timer.id] = prevReading;
    } else {
      next[timer.id] = reading;
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function TimersProvider({ children }: { children: ReactNode }) {
  const { mutatePatch } = useCast();
  const { timers, timersById } = useProjectContent();
  const [runStates, setRunStates] = useState<Readonly<Record<Id, TimerRunState>>>({});
  const [readings, setReadings] = useState<Readonly<Record<Id, TimerReading>>>({});

  const follows = useFollowsHost();
  const hostClockOffsetMs = useSessionStore(({ session }) => (session.phase === 'active' ? session.clockOffsetMs : 0));

  // Deleting a timer (or it disappearing from the snapshot for any reason)
  // drops its run state — nothing else references it by then.
  useEffect(() => {
    if (follows) return;
    setRunStates((prev) => {
      const staleIds = Object.keys(prev).filter((id) => !timersById.has(id as Id));
      if (staleIds.length === 0) return prev;
      const next = { ...prev };
      for (const id of staleIds) delete next[id];
      return next;
    });
  }, [follows, timersById]);

  const shouldTick = useMemo(
    () => timers.some((timer) => tickingTimer(timer, runStates)),
    [timers, runStates],
  );

  useEffect(() => {
    // One immediate recompute whenever the inputs change (config edits while
    // running must apply right away), plus a 250ms tick while anything is
    // still moving. A single `nowMs` per tick keeps every timer's reading
    // computed against the same instant.
    setReadings((prev) => computeReadings(timers, runStates, Date.now(), prev, hostClockOffsetMs));
    if (!shouldTick) return undefined;
    const intervalId = window.setInterval(() => {
      setReadings((prev) => computeReadings(timers, runStates, Date.now(), prev, hostClockOffsetMs));
    }, READING_TICK_MS);
    return () => window.clearInterval(intervalId);
  }, [timers, runStates, shouldTick, hostClockOffsetMs]);

  const createTimerRow = useCallback(async (input: TimerCreateInput): Promise<Timer | null> => {
    let created: Timer | null = null;
    await mutatePatch(async () => {
      const patch = await castApi.createTimer(input);
      created = patch.upserts.timers?.[0] ?? null;
      return patch;
    });
    return created;
  }, [mutatePatch]);

  const createTimer = useCallback((input?: Partial<Pick<Timer, 'name' | 'kind' | 'durationSeconds' | 'format'>>) => (
    createTimerRow({
      name: input?.name,
      kind: input?.kind,
      durationSeconds: input?.durationSeconds,
      format: input?.format,
    })
  ), [createTimerRow]);

  const updateTimer = useCallback(async (id: Id, patch: Partial<Omit<Timer, 'id' | 'createdAt' | 'updatedAt'>>) => {
    await mutatePatch(() => castApi.updateTimer({ id, ...patch }));
  }, [mutatePatch]);

  const deleteTimer = useCallback(async (id: Id) => {
    await mutatePatch(() => castApi.deleteTimer(id));
  }, [mutatePatch]);

  const duplicateTimer = useCallback(async (id: Id) => {
    const source = timersById.get(id);
    if (!source) return null;
    return createTimerRow({
      name: `${source.name} copy`,
      kind: source.kind,
      durationSeconds: source.durationSeconds,
      targetTime: source.targetTime,
      elapsedStartSeconds: source.elapsedStartSeconds,
      elapsedEndSeconds: source.elapsedEndSeconds,
      allowOverrun: source.allowOverrun,
      format: source.format,
      thresholds: source.thresholds,
    });
  }, [createTimerRow, timersById]);

  /** Every timer in `ids` moves at one instant, so timers started together stay together. */
  const run = useCallback((command: TimerCommand, ids: readonly Id[]) => {
    const now = Date.now();
    setRunStates((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = TIMER_COMMANDS[command](prev[id] ?? IDLE_TIMER_RUN_STATE, now);
      return next;
    });
  }, []);

  const operate = useCallback((command: TimerCommand, id: Id) => {
    if (admitLive({ type: `timer.${command}`, timerId: id })) run(command, [id]);
  }, [run]);
  const operateAll = useCallback((command: TimerCommand) => {
    const ids = timers.map((timer) => timer.id);
    if (admitLiveAll(ids.map((timerId) => ({ type: `timer.${command}`, timerId })))) run(command, ids);
  }, [run, timers]);

  const start = useCallback((id: Id) => operate('start', id), [operate]);
  const pause = useCallback((id: Id) => operate('pause', id), [operate]);
  const reset = useCallback((id: Id) => operate('reset', id), [operate]);
  const runStatesRef = useLatest(runStates);
  const toggle = useCallback((id: Id) => {
    operate(runStatesRef.current[id]?.status === 'running' ? 'pause' : 'start', id);
  }, [operate, runStatesRef]);
  const startAll = useCallback(() => operateAll('start'), [operateAll]);
  const pauseAll = useCallback(() => operateAll('pause'), [operateAll]);
  const resetAll = useCallback(() => operateAll('reset'), [operateAll]);

  useLivePort('timers', useMemo<LivePort>(() => ({
    read: () => ({ timers: runStates }),
    apply(state, toLocal) {
      setRunStates(Object.fromEntries(Object.entries(state.timers).map(([id, runState]) => [
        id, { ...runState, startedAtMs: runState.startedAtMs === null ? null : toLocal(runState.startedAtMs) },
      ])));
    },
    perform(intent) {
      if (intent.type !== 'timer.start' && intent.type !== 'timer.pause' && intent.type !== 'timer.reset') return undefined;
      if (!timersById.has(intent.timerId)) return performRefused('That timer is no longer in the project');
      run(TIMER_INTENTS[intent.type], [intent.timerId]);
      return PERFORMED;
    },
  }), [run, runStates, timersById]));

  const value = useMemo<TimersContextValue>(() => ({
    timers,
    timersById,
    runStates,
    readings,
    createTimer,
    updateTimer,
    deleteTimer,
    duplicateTimer,
    start,
    pause,
    toggle,
    reset,
    startAll,
    pauseAll,
    resetAll,
  }), [
    timers, timersById, runStates, readings, createTimer, updateTimer, deleteTimer,
    duplicateTimer, start, pause, toggle, reset, startAll, pauseAll, resetAll,
  ]);

  return <TimersContext.Provider value={value}>{children}</TimersContext.Provider>;
}

export function useTimers(): TimersContextValue {
  const ctx = useContext(TimersContext);
  if (!ctx) throw new Error('useTimers must be used within TimersProvider');
  return ctx;
}
