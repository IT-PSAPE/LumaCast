// The host supplies playback, a performer for everything past it, a clock and
// progress events. This runtime owns cue execution, waits, cancellation and
// scope-based reversion.
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type {
  Cue,
  CueClearLayer,
  CueKind,
  LifecycleAction,
  LifecycleTarget,
  Automation,
  AutomationStep,
  OnScopeExit,
  ScopeLevel,
  TriggerBinding,
  TriggerType,
} from './model';
import { CUE_KIND_LABELS, TRIGGER_TYPE_LABELS } from './describe-cue';
import { OTHERWISE, normalizeWaitMs } from './steps';
import { matchesTime } from './time-condition';
import type { AutomationProgressEvent, AutomationRunOutcome } from './run-view';

// ─── Ports ──────────────────────────────────────────────────────────
//
// The runtime never reaches out to `window`, Electron, or any app/renderer
// feature directly. Every side-effectful dependency is an injected port with
// a narrow, locally-declared interface so this package stays structurally
// (not nominally) compatible with the app's real implementations — no
// `packages/automation -> app` import is ever needed.

/** Mirrors app's `PlaybackCommandPort` (`app/renderer/contexts/playback/playback-context.tsx`) structurally. */
export interface AutomationPlaybackPort {
  activateOverlay(overlayId: Id): void;
  clearOverlay(overlayId: Id): void;
  clearAllOverlays(): void;
  setMediaLayerAsset(assetId: Id): void;
  armVideo(assetId: Id): void;
  clearVideo(): void;
  armAudio(assetId: Id): void;
  clearAudio(): void;
  setCurrentStageId(id: Id | null): void;
  clearLayer(layer: CueClearLayer): void;
  clearAllLayers(): void;
}

/**
 * Carries out the cues that reach past playback: slides, timers and Stream. Resolves once it is done. Rejects with the
 * reason, in words for the operator.
 */
export type AutomationCuePerformer = (cue: Pick<Cue, 'kind' | 'payload'>) => Promise<void>;

/** Opaque handle returned by `AutomationClock.setTimeout`; passed back verbatim to `clearTimeout`. */
export type AutomationTimerHandle = unknown;

/** Injectable scheduler/clock so the runtime is deterministic under test (real impl: `window.setTimeout`/`Date.now`). */
export interface AutomationClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): AutomationTimerHandle;
  clearTimeout(handle: AutomationTimerHandle): void;
}

/** Categories the runtime records; a subset of app's `ObsEventCategory` so the port stays structurally assignable to `recordObsEvent`. */
export type AutomationObsCategory = 'automation';
export type AutomationObsLevel = 'info' | 'warn' | 'error';

/** Mirrors `recordObsEvent` from `app/renderer/features/observability/metrics-store.ts`. Optional: a runtime with no observability port simply records nothing. */
export interface AutomationObservabilityPort {
  record(category: AutomationObsCategory, message: string, details?: Record<string, unknown>, level?: AutomationObsLevel): void;
}

export interface AutomationRuntimePorts {
  playback: AutomationPlaybackPort;
  perform?: AutomationCuePerformer;
  clock: AutomationClock;
  observability?: AutomationObservabilityPort;
  /** Optional status-line text sink (automation aborted/ran messages); omit to run silently. */
  onStatusText?: (text: string) => void;
  /** Optional progress sink for the run view. A sink that throws never breaks a run. */
  onProgress?: (event: AutomationProgressEvent) => void;
}

// ─── Automation Run bookkeeping ─────────────────────────────────────────
//
// One triggered execution of an Automation, bound to a concrete Scope context.
// Lives in the runtime's registry so Scope exit sweeps and `flow.lifecycle`
// Cues can target it. Triggers stack — each fire creates a new Run, never
// deduped.
export interface AutomationRun {
  runId: string;
  automationId: Id;
  scope: ScopeLevel;
  /** A bare slide id for `'slide'` scope; a typed `ItemRef` for `'item'` scope; `null` for `'global'`. */
  boundContextId: Id | ItemRef | null;
  onScopeExit: OnScopeExit;
  appliedCues: Set<Cue>;
  aborters: Set<() => void>;
  cancelled: boolean;
}

const MIN_LOOP_INTERVAL_MS = 16;

/** A trigger that fires this often is setting itself off: its automation leads back to it. */
const RUNAWAY_FIRES = 8;
const RUNAWAY_WINDOW_MS = 5000;

/** What undoes a cue that goes through the performer. Nothing here ends a stream or a recording: undo must never do that. */
const PERFORMED_INVERSE: Partial<Record<CueKind, CueKind>> = {
  'timer.start': 'timer.reset',
  'source.show': 'source.hide',
  'source.hide': 'source.show',
  'source.mute': 'source.unmute',
  'source.unmute': 'source.mute',
};

export type AutomationRunRegistry = ReadonlyMap<string, AutomationRun>;

/** Resolves early when the run is cancelled, so a slow cue never holds up the end of its run. */
function unlessCancelled(work: Promise<void>, run: AutomationRun): Promise<void> {
  return new Promise((resolve) => {
    const settle = (): void => {
      run.aborters.delete(settle);
      resolve();
    };
    run.aborters.add(settle);
    void work.then(settle);
  });
}

/** The Scope an Automation Run is bound to, resolved from a trigger by `resolveAutomationScope`. */
export interface AutomationScopeContext {
  scope: ScopeLevel;
  boundContextId: Id | ItemRef | null;
  onScopeExit: OnScopeExit;
}

/** `'item'` scope binds to an `ItemRef`, which is a fresh object per resolution — compare by
 * type+id rather than reference identity. */
function itemRefsEqual(left: ItemRef | null, right: ItemRef | null): boolean {
  if (left === null || right === null) return left === right;
  return left.type === right.type && left.id === right.id;
}

function sameScope(left: AutomationRun, right: AutomationRun): boolean {
  if (left.scope !== right.scope) return false;
  if (left.scope === 'item') return itemRefsEqual(left.boundContextId as ItemRef | null, right.boundContextId as ItemRef | null);
  return left.boundContextId === right.boundContextId;
}

// A delay that can be aborted mid-flight. Aborting resolves the promise so the
// awaiting automation loop unwinds immediately instead of hanging. A 0ms delay with
// a run still schedules a task so a step-less loop yields (and can be
// cancelled) rather than spinning synchronously.
function cancellableDelay(ms: number, run: AutomationRun | null, clock: AutomationClock): Promise<void> {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (run?.cancelled || (safeMs === 0 && !run)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = clock.setTimeout(() => {
      run?.aborters.delete(abort);
      resolve();
    }, safeMs);
    const abort = () => {
      clock.clearTimeout(timer);
      resolve();
    };
    run?.aborters.add(abort);
  });
}

// Cancel: stop a Run's pending waits and future loop iterations.
// Already-applied effects stay on screen.
function cancelRun(run: AutomationRun): void {
  run.cancelled = true;
  for (const abort of run.aborters) abort();
  run.aborters.clear();
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// What one Automation Run needs while it walks its steps. A bare Cue has none.
interface RunContext {
  run: AutomationRun;
  resolveCue: (cueId: Id) => Cue | undefined;
  /** Cue observability events are recorded once per loop, on the first pass. */
  recordCueEvents: boolean;
  /** The first cue that failed without stopping the run, for the closing status text. */
  problem: string | null;
  /** Stops the whole run: wakes every wait and blocks every later cue, in every branch. */
  abort: (error: unknown) => void;
  emit: (event: DistributiveOmit<AutomationProgressEvent, 'runId'>) => void;
}

type CueResult = 'skipped' | 'applied' | { error: string };

/**
 * Resolve the Scope an Automation Run should bind to for a given trigger. The
 * Scope *level* is authored on the Automation; the concrete bound context (which
 * slide / item) is captured from the trigger's slide, falling back to global
 * when a trigger has none (manual run, timers, Stream, the clock, exits).
 * Exit automations run globally so the outgoing slide's expiry cannot cancel cleanup.
 * For `item.live` the caller passes the slide that brought the item live.
 */
export function resolveAutomationScope(
  automation: Automation,
  triggerType: TriggerType | null,
  sourceId: Id | null,
  resolveItemRef: (slideId: Id) => ItemRef | null,
): AutomationScopeContext {
  const isSlideTrigger = sourceId !== null && (triggerType === 'slide.take' || triggerType === 'slide.activate' || triggerType === 'item.live');
  let scope: ScopeLevel = automation.scopeLevel;
  let boundContextId: Id | ItemRef | null = null;
  if (scope === 'slide') {
    if (isSlideTrigger) boundContextId = sourceId;
    else scope = 'global';
  } else if (scope === 'item') {
    const itemRef = isSlideTrigger ? resolveItemRef(sourceId) : null;
    if (itemRef) boundContextId = itemRef;
    else scope = 'global';
  }
  return { scope, boundContextId, onScopeExit: automation.onScopeExit };
}

/** Data a caller supplies per `fireTrigger` call — plain lookups, not ports; the runtime never owns project data. */
export interface AutomationTriggerData {
  triggerBindings: TriggerBinding[];
  resolveCue: (cueId: Id) => Cue | undefined;
  resolveAutomation: (automationId: Id) => Automation | undefined;
  resolveItemRef: (slideId: Id) => ItemRef | null;
}

export interface AutomationRuntime {
  /** Active Automation Runs, keyed by run id. Read-only view for diagnostics/testing. */
  readonly runs: AutomationRunRegistry;
  /** Bare-Cue execution: unscoped, global, no lifecycle tracking, no progress events. */
  runCue(cue: Cue): Promise<void>;
  /** Start a tracked Automation Run bound to `scopeContext`; walks `automation.steps` and loops per `automation.loopEnabled`/`loopCount`. */
  startAutomationRun(automation: Automation, resolveCue: (cueId: Id) => Cue | undefined, scopeContext: AutomationScopeContext): Promise<void>;
  /** Scope exit sweep: expire Runs whose bound context no longer matches, applying each Run's authored on-exit behavior (Cancel, Revert, or none). A Run that has already ended is still reverted. Global Runs never exit. */
  handleScopeChange(newSlideId: Id | null, resolveItemRef: (slideId: Id) => ItemRef | null): void;
  /** Track live slide identity, expire outgoing scopes, then fire its Exit bindings once. */
  setLiveSlide(newSlideId: Id | null, data: AutomationTriggerData): void;
  /** Cancel or Revert every Run matching `target` (an automation id, or `'*'` for all), excluding `selfRunId`. Includes ended Runs that still wait for their Scope exit. */
  applyLifecycle(action: LifecycleAction, target: LifecycleTarget, selfRunId: string | null): void;
  /**
   * Fire every enabled binding for `(triggerType, sourceId)`, or only `bindingId` when the caller already matched its
   * settings (fire-and-forget; stacks Runs, never dedupes). A binding that keeps setting itself off is held back.
   */
  fireTrigger(triggerType: TriggerType, sourceId: Id | null, data: AutomationTriggerData, bindingId?: Id): void;
}

/**
 * Build a fresh, isolated automation runtime: an empty Automation Run registry
 * plus the methods that operate on it. `getPorts` is read lazily on every
 * operation (not captured at construction) so a caller can keep one runtime
 * instance alive across renders while swapping in fresh port implementations
 * (e.g. a new `PlaybackCommandPort` identity) without losing in-flight Runs.
 */
export function createAutomationRuntime(getPorts: () => AutomationRuntimePorts): AutomationRuntime {
  const runs = new Map<string, AutomationRun>();
  /** Runs that have ended but whose effects still have to be undone when their scope exits. */
  const awaitingRevert = new Map<string, AutomationRun>();
  let runCounter = 0;
  let liveSlideId: Id | null = null;
  let liveItem: ItemRef | null = null;
  /** The live item is new and its first slide has not been activated yet. */
  let itemArriving = false;
  const recentFires = new Map<Id, number[]>();

  function nextRunId(): string {
    runCounter += 1;
    return `run_${getPorts().clock.now()}_${runCounter}`;
  }

  function perform(cue: Pick<Cue, 'kind' | 'payload'>): Promise<void> {
    return getPorts().perform?.(cue) ?? Promise.reject(new Error('This cue cannot run here'));
  }

  // Apply a Cue's side-effect through the playback command port, at once, or
  // through the performer, which takes its time. `flow.lifecycle`
  // is handled by the caller since it acts on the run registry rather than a
  // presentation layer.
  function applyCueAction(cue: Cue): Promise<void> | undefined {
    const { playback } = getPorts();
    switch (cue.kind) {
      case 'overlay.activate':
        playback.activateOverlay((cue.payload as { overlayId: Id }).overlayId);
        break;
      case 'overlay.clear':
        playback.clearOverlay((cue.payload as { overlayId: Id }).overlayId);
        break;
      case 'overlay.clearAll':
        playback.clearAllOverlays();
        break;
      case 'mediaLayer.set':
        playback.setMediaLayerAsset((cue.payload as { assetId: Id }).assetId);
        break;
      case 'video.arm':
        playback.armVideo((cue.payload as { assetId: Id }).assetId);
        break;
      case 'video.clear':
        playback.clearVideo();
        break;
      case 'audio.arm':
        playback.armAudio((cue.payload as { assetId: Id }).assetId);
        break;
      case 'audio.clear':
        playback.clearAudio();
        break;
      case 'stage.set':
        playback.setCurrentStageId((cue.payload as { stageId: Id }).stageId);
        break;
      case 'stage.clear':
        playback.setCurrentStageId(null);
        break;
      case 'layer.clear':
        playback.clearLayer((cue.payload as { layer: CueClearLayer }).layer);
        break;
      case 'layer.clearAll':
        playback.clearAudio();
        playback.clearAllLayers();
        break;
      case 'flow.lifecycle':
        break;
      default:
        return perform(cue);
    }
    return undefined;
  }

  // Revert: Cancel plus undo the Run's applied effects, in reverse order, via
  // each Cue's static inverse. Cues with no inverse (clears, lifecycle) are
  // skipped.
  function revertRun(run: AutomationRun): void {
    const { playback } = getPorts();
    cancelRun(run);
    const appliedCues = [...run.appliedCues];
    for (let i = appliedCues.length - 1; i >= 0; i -= 1) {
      const cue = appliedCues[i];
      switch (cue.kind) {
        case 'overlay.activate':
          playback.clearOverlay((cue.payload as { overlayId: Id }).overlayId);
          break;
        case 'mediaLayer.set':
          playback.clearLayer('media');
          break;
        case 'video.arm':
          playback.clearVideo();
          break;
        case 'audio.arm':
          playback.clearAudio();
          break;
        case 'stage.set':
          playback.setCurrentStageId(null);
          break;
        default: {
          const kind = PERFORMED_INVERSE[cue.kind];
          if (kind) void perform({ kind, payload: cue.payload }).catch((error: unknown) => recordFailure({ ...cue, kind }, error));
          break;
        }
      }
    }
  }

  function recordFailure(cue: Cue, error: unknown): void {
    getPorts().observability?.record('automation', 'Cue failed', { cueId: cue.id, cue: CUE_KIND_LABELS[cue.kind], error: errorMessage(error) }, 'error');
  }

  // An ended Run keeps its effects until its scope exits. Firing again in the same
  // scope takes over the earlier Run's effects, so a slide shown all day holds one entry.
  function awaitRevert(run: AutomationRun): void {
    if (run.scope === 'global' || run.onScopeExit !== 'revert' || run.appliedCues.size === 0) return;
    for (const earlier of awaitingRevert.values()) {
      if (earlier.automationId !== run.automationId || !sameScope(earlier, run)) continue;
      run.appliedCues = new Set([...earlier.appliedCues, ...run.appliedCues]);
      awaitingRevert.delete(earlier.runId);
    }
    awaitingRevert.set(run.runId, run);
  }

  function forgetRun(run: AutomationRun): void {
    runs.delete(run.runId);
    awaitingRevert.delete(run.runId);
  }

  // Cancel or Revert targeted Runs. `'*'` hits every Run; an automation id
  // hits every instance of that Automation. The invoking Run is spared so
  // a "reset everything" Automation can clear others and keep executing.
  function applyLifecycle(action: LifecycleAction, target: LifecycleTarget, selfRunId: string | null): void {
    const targets: AutomationRun[] = [];
    for (const run of [...awaitingRevert.values(), ...runs.values()]) {
      if (selfRunId && run.runId === selfRunId) continue;
      if (target === '*' || run.automationId === target) targets.push(run);
    }
    for (const run of targets) {
      if (action === 'revert') revertRun(run);
      else cancelRun(run);
      forgetRun(run);
    }
  }

  // Applies one Cue. A failure with the `abort` policy aborts the run instead of
  // throwing, so a failing branch can never become an unhandled rejection. A bare
  // Cue has no run to abort, so its failure is rethrown. Only a cue for the
  // performer answers with a promise; it never rejects for a run.
  function executeCue(cue: Cue, ctx: RunContext | null): CueResult | Promise<CueResult> {
    const { observability } = getPorts();
    const run = ctx?.run ?? null;
    if (run?.cancelled) return 'skipped';
    const recordCueEvents = ctx?.recordCueEvents ?? true;

    const succeed = (): CueResult => {
      if (recordCueEvents) observability?.record('automation', 'Cue ran', { cueId: cue.id, cue: CUE_KIND_LABELS[cue.kind] });
      return 'applied';
    };
    const failWith = (error: unknown): CueResult => {
      recordFailure(cue, error);
      if (cue.failurePolicy === 'abort') {
        if (!ctx) throw error;
        ctx.abort(error);
      } else if (ctx) ctx.problem ??= errorMessage(error);
      return { error: errorMessage(error) };
    };

    try {
      if (cue.kind === 'flow.lifecycle') {
        const { action, target } = cue.payload as { action: LifecycleAction; target: LifecycleTarget };
        applyLifecycle(action, target, run?.runId ?? null);
        return succeed();
      }
      const performing = applyCueAction(cue);
      // Noted before it is done: a Revert that comes meanwhile has to undo it as well.
      const alreadyApplied = run?.appliedCues.has(cue) ?? false;
      run?.appliedCues.add(cue);
      if (!performing) return succeed();
      return performing.then(() => (run?.cancelled ? 'skipped' : succeed()), (error: unknown) => {
        if (!alreadyApplied) run?.appliedCues.delete(cue);
        if (!run?.cancelled) return failWith(error);
        // Whoever cancelled the run has already ended it.
        recordFailure(cue, error);
        return 'skipped';
      });
    } catch (error) {
      return failWith(error);
    }
  }

  // Walk a list of steps in order. Stays synchronous until a step has to wait, so a
  // run's first cue applies before `startAutomationRun` yields.
  function runList(steps: readonly AutomationStep[], ctx: RunContext, from = 0): Promise<void> | undefined {
    for (let index = from; index < steps.length; index += 1) {
      if (ctx.run.cancelled) return undefined;
      const pending = runStep(steps[index], ctx);
      if (pending) return pending.then(() => runList(steps, ctx, index + 1));
    }
    return undefined;
  }

  function runStep(step: AutomationStep, ctx: RunContext): Promise<void> | undefined {
    const { run, emit } = ctx;
    const { clock } = getPorts();
    switch (step.kind) {
      case 'cue': {
        const cue = ctx.resolveCue(step.cueId);
        if (!cue) return undefined;
        const report = (result: CueResult): void => {
          if (result === 'skipped') return;
          emit(result === 'applied' ? { type: 'step', stepId: step.id, status: 'done' } : { type: 'step', stepId: step.id, status: 'failed', error: result.error });
        };
        const result = executeCue(cue, ctx);
        if (!(result instanceof Promise)) {
          report(result);
          return undefined;
        }
        emit({ type: 'step', stepId: step.id, status: 'running' });
        return unlessCancelled(result.then(report), run);
      }
      case 'wait': {
        const ms = normalizeWaitMs(step.durationMs);
        emit({ type: 'step', stepId: step.id, status: 'running', endsAt: clock.now() + ms });
        if (ms === 0) {
          emit({ type: 'step', stepId: step.id, status: 'done' });
          return undefined;
        }
        return cancellableDelay(ms, run, clock).then(() => {
          // Woken by Cancel or abort: the run's end reports it.
          if (!run.cancelled) emit({ type: 'step', stepId: step.id, status: 'done' });
        });
      }
      case 'parallel': {
        emit({ type: 'step', stepId: step.id, status: 'running' });
        // Every branch runs up to its first wait before this returns.
        const pending = step.branches.map((branch) => runList(branch.steps, ctx)).filter((promise) => promise !== undefined);
        const finish = (): void => {
          if (!run.cancelled) emit({ type: 'step', stepId: step.id, status: 'done' });
        };
        if (pending.length === 0) {
          finish();
          return undefined;
        }
        return Promise.all(pending).then(finish);
      }
      case 'decision': {
        emit({ type: 'step', stepId: step.id, status: 'running' });
        // Read when the run gets here, not when it started.
        const now = new Date(clock.now());
        const path = step.paths.find((candidate) => matchesTime(candidate.when, now));
        emit({ type: 'path', stepId: step.id, pathId: path ? path.id : OTHERWISE });
        const finish = (): void => {
          if (!run.cancelled) emit({ type: 'step', stepId: step.id, status: 'done' });
        };
        const pending = runList(path ? path.steps : step.otherwise, ctx);
        if (!pending) {
          finish();
          return undefined;
        }
        return pending.then(finish);
      }
    }
  }

  // Public single-cue runner (bare-Cue trigger bindings, command palette).
  // Runs unscoped/global with no lifecycle tracking and no progress events.
  async function runCue(cue: Cue): Promise<void> {
    const pending = executeCue(cue, null);
    if (!(pending instanceof Promise)) return;
    // By now nobody is waiting for this cue, so the operator is told instead.
    const result = await pending.catch((error: unknown): CueResult => ({ error: errorMessage(error) }));
    if (typeof result === 'object') getPorts().onStatusText?.(result.error);
  }

  // Start a tracked Automation Run. `scopeContext` is resolved by the caller
  // (`resolveAutomationScope`) — this function owns only run bookkeeping, loop
  // iteration, and progress reporting; `runList` walks the steps.
  async function startAutomationRun(automation: Automation, resolveCue: (cueId: Id) => Cue | undefined, scopeContext: AutomationScopeContext): Promise<void> {
    const run: AutomationRun = {
      runId: nextRunId(),
      automationId: automation.id,
      scope: scopeContext.scope,
      boundContextId: scopeContext.boundContextId,
      onScopeExit: scopeContext.onScopeExit,
      appliedCues: new Set(),
      aborters: new Set(),
      cancelled: false,
    };
    runs.set(run.runId, run);
    const { observability, clock, onStatusText } = getPorts();
    let failed = false;
    let completed = false;

    const emit: RunContext['emit'] = (event) => {
      try {
        getPorts().onProgress?.({ ...event, runId: run.runId } as AutomationProgressEvent);
      } catch {
        // A broken progress sink must not break the run.
      }
    };
    // Report once, however many branches fail; the first failure wins.
    const abort = (error: unknown): void => {
      if (failed) return;
      failed = true;
      onStatusText?.(`Automation aborted: ${automation.name}`);
      observability?.record('automation', 'Automation stopped by an error', { automationId: automation.id, name: automation.name, error: errorMessage(error) }, 'warn');
      cancelRun(run);
    };
    const ctx: RunContext = { run, resolveCue, recordCueEvents: true, problem: null, abort, emit };

    emit({ type: 'started', automationId: automation.id, at: clock.now() });
    observability?.record('automation', 'Automation started', { automationId: automation.id, name: automation.name, runId: run.runId });

    const maxIterations = automation.loopEnabled ? (automation.loopCount ?? Number.POSITIVE_INFINITY) : 1;

    try {
      let iteration = 0;
      while (iteration < maxIterations && !run.cancelled) {
        if (iteration > 0) emit({ type: 'iteration', iteration });
        ctx.recordCueEvents = !automation.loopEnabled || iteration === 0;
        const iterationStartedAt = clock.now();
        const pending = runList(automation.steps, ctx);
        if (pending) await pending;
        if (run.cancelled) break;
        iteration += 1;
        if (automation.loopEnabled && iteration < maxIterations) {
          const elapsedMs = clock.now() - iterationStartedAt;
          const loopPadMs = Math.max(0, MIN_LOOP_INTERVAL_MS - elapsedMs);
          await cancellableDelay(loopPadMs, run, clock);
        }
      }

      if (!failed && !run.cancelled) {
        completed = true;
        onStatusText?.(ctx.problem ? `Automation ran: ${automation.name}. ${ctx.problem}` : `Automation ran: ${automation.name}`);
        observability?.record('automation', 'Automation finished', { automationId: automation.id, name: automation.name, runId: run.runId });
      } else if (!failed) {
        observability?.record('automation', 'Automation cancelled', { automationId: automation.id, name: automation.name, runId: run.runId });
      }
    } finally {
      run.aborters.clear();
      // Gone already when Cancel, Revert or Scope exit ended it: those have dealt with its effects.
      if (runs.delete(run.runId)) awaitRevert(run);
      // An error thrown out of the walk (not a Cue abort) also ends the run as failed.
      let outcome: AutomationRunOutcome = 'failed';
      if (!failed) outcome = completed ? 'finished' : run.cancelled ? 'cancelled' : 'failed';
      emit({ type: 'ended', outcome, at: clock.now() });
    }
  }

  // Scope exit sweep: the live slide changed. Expire Runs whose bound scope
  // context no longer matches, applying each Run's authored on-exit
  // behavior. Global Runs and Runs whose context still matches are left
  // alone; 'none' Runs keep going.
  function handleScopeChange(newSlideId: Id | null, resolveItemRef: (slideId: Id) => ItemRef | null): void {
    const newItemRef = newSlideId ? resolveItemRef(newSlideId) : null;
    for (const run of [...awaitingRevert.values(), ...runs.values()]) {
      let exited = false;
      if (run.scope === 'slide') exited = run.boundContextId !== newSlideId;
      else if (run.scope === 'item') exited = !itemRefsEqual(run.boundContextId as ItemRef | null, newItemRef);
      if (!exited) continue;
      if (run.onScopeExit === 'cancel') {
        cancelRun(run);
        forgetRun(run);
      } else if (run.onScopeExit === 'revert') {
        revertRun(run);
        forgetRun(run);
      }
    }
  }

  function setLiveSlide(newSlideId: Id | null, data: AutomationTriggerData): void {
    if (liveSlideId === newSlideId) return;
    const outgoingSlideId = liveSlideId;
    const outgoingItem = liveItem;
    liveSlideId = newSlideId;
    liveItem = newSlideId ? data.resolveItemRef(newSlideId) : null;
    itemArriving = liveItem !== null && !itemRefsEqual(outgoingItem, liveItem);
    const itemLeft = outgoingItem !== null && !itemRefsEqual(outgoingItem, liveItem);
    handleScopeChange(newSlideId, data.resolveItemRef);
    if (outgoingSlideId) fireTrigger('slide.exit', outgoingSlideId, data);
    if (itemLeft) fireTrigger('item.exit', outgoingItem.id, data);
  }

  /** Whether this binding fired so often just now that it must be leading back to itself. */
  function runsAway(binding: TriggerBinding, data: AutomationTriggerData): boolean {
    const { clock, observability, onStatusText } = getPorts();
    const now = clock.now();
    const fires = (recentFires.get(binding.id) ?? []).filter((at) => now - at < RUNAWAY_WINDOW_MS);
    recentFires.set(binding.id, fires);
    if (fires.length < RUNAWAY_FIRES) {
      fires.push(now);
      return false;
    }
    const name = binding.targetType === 'automation' ? data.resolveAutomation(binding.targetId)?.name : undefined;
    observability?.record('automation', 'Trigger held back because it kept setting itself off', { bindingId: binding.id, name, trigger: TRIGGER_TYPE_LABELS[binding.triggerType] }, 'warn');
    onStatusText?.(`Stopped ${name ?? 'a cue'}: its trigger kept setting itself off`);
    return true;
  }

  function fireTrigger(triggerType: TriggerType, sourceId: Id | null, data: AutomationTriggerData, bindingId?: Id): void {
    // Slide activation moves the live context. Sweep first so Runs bound to
    // the slide we're leaving are expired; Runs bound to the incoming slide
    // survive.
    if (triggerType === 'slide.activate') {
      if (liveSlideId === sourceId) handleScopeChange(sourceId, data.resolveItemRef);
      else setLiveSlide(sourceId, data);
      if (itemArriving && liveItem) {
        itemArriving = false;
        fireTrigger('item.live', liveItem.id, data);
      }
    }

    const matches = data.triggerBindings.filter((binding) => binding.enabled && binding.triggerType === triggerType
      && (bindingId === undefined ? binding.sourceId === sourceId : binding.id === bindingId));
    if (matches.length > 0) {
      getPorts().observability?.record('automation', 'Trigger fired', { sourceId, trigger: TRIGGER_TYPE_LABELS[triggerType] });
    }

    const scopeSlideId = triggerType === 'item.live' ? liveSlideId : sourceId;
    for (const binding of matches) {
      if (runsAway(binding, data)) continue;
      if (binding.targetType === 'cue') {
        const cue = data.resolveCue(binding.targetId);
        if (cue) void runCue(cue);
      } else {
        const automation = data.resolveAutomation(binding.targetId);
        if (!automation) continue;
        const scopeContext = resolveAutomationScope(automation, triggerType, scopeSlideId, data.resolveItemRef);
        void startAutomationRun(automation, data.resolveCue, scopeContext);
      }
    }
  }

  return {
    runs,
    runCue,
    startAutomationRun,
    handleScopeChange,
    setLiveSlide,
    applyLifecycle,
    fireTrigger,
  };
}
