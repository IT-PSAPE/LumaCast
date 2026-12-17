// The deterministic Automation/Cue runtime core (issue #219, wave W8): Automation Run
// bookkeeping, walking the step tree (cues, waits, parallel branches, time
// decisions; ADR-0149), Cancel vs Revert semantics (including a Cue's static
// inverse), Scope exit sweeps, loop iteration, and trigger firing. Extracted from
// app/renderer/features/automation/automation-context.tsx, which now
// supplies real ports (playback commands, a clock, observability) and keeps
// only React state orchestration and persistence/CRUD I/O.
//
// See CONTEXT.md's "Automation (Automations & Cues)" glossary for the vocabulary
// used throughout: Automation, Cue, Step, Scope, Automation Run, Scope
// exit, Cancel, Revert.
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type {
  Cue,
  CueClearLayer,
  LifecycleAction,
  LifecycleTarget,
  Automation,
  AutomationStep,
  OnScopeExit,
  ScopeLevel,
  TriggerBinding,
  TriggerType,
} from './model';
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

/** Opaque handle returned by `AutomationClock.setTimeout`; passed back verbatim to `clearTimeout`. */
export type AutomationTimerHandle = unknown;

/** Injectable scheduler/clock so the runtime is deterministic under test (real impl: `window.setTimeout`/`Date.now`). */
export interface AutomationClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): AutomationTimerHandle;
  clearTimeout(handle: AutomationTimerHandle): void;
}

/** Categories the runtime records; a subset of app's `ObsEventCategory` so the port stays structurally assignable to `recordObsEvent`. */
export type AutomationObsCategory = 'playback' | 'error';
export type AutomationObsLevel = 'info' | 'warn' | 'error';

/** Mirrors `recordObsEvent` from `app/renderer/features/observability/metrics-store.ts`. Optional: a runtime with no observability port simply records nothing. */
export interface AutomationObservabilityPort {
  record(category: AutomationObsCategory, message: string, details?: Record<string, unknown>, level?: AutomationObsLevel): void;
}

export interface AutomationRuntimePorts {
  playback: AutomationPlaybackPort;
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

export type AutomationRunRegistry = ReadonlyMap<string, AutomationRun>;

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
  /** Stops the whole run: wakes every wait and blocks every later cue, in every branch. */
  abort: (error: unknown) => void;
  emit: (event: DistributiveOmit<AutomationProgressEvent, 'runId'>) => void;
}

type CueResult = 'skipped' | 'applied' | { error: string };

/**
 * Resolve the Scope an Automation Run should bind to for a given trigger. The
 * Scope *level* is authored on the Automation; the concrete bound context (which
 * slide / item) is captured from the trigger, falling back to global
 * when there is no live slide context (manual run / app.startup / slide.exit).
 * Exit automations run globally so the outgoing slide's expiry cannot cancel cleanup.
 */
export function resolveAutomationScope(
  automation: Automation,
  triggerType: TriggerType | null,
  sourceId: Id | null,
  resolveItemRef: (slideId: Id) => ItemRef | null,
): AutomationScopeContext {
  const isSlideTrigger = sourceId !== null && (triggerType === 'slide.take' || triggerType === 'slide.activate');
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
  /** Scope exit sweep: expire Runs whose bound context no longer matches, applying each Run's authored on-exit behavior (Cancel, Revert, or none). Global Runs never exit. */
  handleScopeChange(newSlideId: Id | null, resolveItemRef: (slideId: Id) => ItemRef | null): void;
  /** Track live slide identity, expire outgoing scopes, then fire its Exit bindings once. */
  setLiveSlide(newSlideId: Id | null, data: AutomationTriggerData): void;
  /** Cancel or Revert every Run matching `target` (an automation id, or `'*'` for all), excluding `selfRunId`. */
  applyLifecycle(action: LifecycleAction, target: LifecycleTarget, selfRunId: string | null): void;
  /** Resolve trigger bindings for `(triggerType, sourceId)` and fire each match (fire-and-forget; stacks Runs, never dedupes). */
  fireTrigger(triggerType: TriggerType, sourceId: Id | null, data: AutomationTriggerData): void;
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
  let runCounter = 0;
  let liveSlideId: Id | null = null;

  function nextRunId(): string {
    runCounter += 1;
    return `run_${getPorts().clock.now()}_${runCounter}`;
  }

  // Apply a Cue's side-effect through the playback command port. `flow.lifecycle`
  // is handled by the caller since it acts on the run registry rather than a
  // presentation layer.
  function applyCueAction(cue: Cue): void {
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
        playback.clearAllLayers();
        break;
      case 'flow.lifecycle':
        break;
    }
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
        default:
          break;
      }
    }
  }

  // Cancel or Revert targeted Runs. `'*'` hits every active Run; an automation id
  // hits every running instance of that Automation. The invoking Run is spared so
  // a "reset everything" Automation can clear others and keep executing.
  function applyLifecycle(action: LifecycleAction, target: LifecycleTarget, selfRunId: string | null): void {
    const targets: AutomationRun[] = [];
    for (const run of runs.values()) {
      if (selfRunId && run.runId === selfRunId) continue;
      if (target === '*' || run.automationId === target) targets.push(run);
    }
    for (const run of targets) {
      if (action === 'revert') revertRun(run);
      else cancelRun(run);
      runs.delete(run.runId);
    }
  }

  // Applies one Cue. A failure with the `abort` policy aborts the run instead of
  // throwing, so a failing branch can never become an unhandled rejection. A bare
  // Cue has no run to abort, so its failure is rethrown.
  function executeCue(cue: Cue, ctx: RunContext | null): CueResult {
    const { observability } = getPorts();
    const run = ctx?.run ?? null;
    if (run?.cancelled) return 'skipped';
    const recordCueEvents = ctx?.recordCueEvents ?? true;

    if (recordCueEvents) observability?.record('playback', 'Cue started', { cueId: cue.id, kind: cue.kind });
    try {
      if (cue.kind === 'flow.lifecycle') {
        const { action, target } = cue.payload as { action: LifecycleAction; target: LifecycleTarget };
        applyLifecycle(action, target, run?.runId ?? null);
      } else {
        applyCueAction(cue);
        if (run) run.appliedCues.add(cue);
      }
      if (recordCueEvents) observability?.record('playback', 'Cue completed', { cueId: cue.id, kind: cue.kind });
      return 'applied';
    } catch (error) {
      observability?.record('error', 'Cue failed', { cueId: cue.id, kind: cue.kind, error: errorMessage(error) }, 'error');
      if (cue.failurePolicy === 'abort') {
        if (!ctx) throw error;
        ctx.abort(error);
      }
      return { error: errorMessage(error) };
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
        const result = executeCue(cue, ctx);
        if (result === 'skipped') return undefined;
        emit(result === 'applied' ? { type: 'step', stepId: step.id, status: 'done' } : { type: 'step', stepId: step.id, status: 'failed', error: result.error });
        return undefined;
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
    executeCue(cue, null);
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
      observability?.record('playback', 'Automation aborted', { automationId: automation.id, name: automation.name, error: errorMessage(error) }, 'warn');
      cancelRun(run);
    };
    const ctx: RunContext = { run, resolveCue, recordCueEvents: true, abort, emit };

    emit({ type: 'started', automationId: automation.id, at: clock.now() });
    observability?.record('playback', 'Automation started', { automationId: automation.id, name: automation.name, runId: run.runId, scope: run.scope, boundContextId: run.boundContextId });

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
        onStatusText?.(`Automation ran: ${automation.name}`);
        observability?.record('playback', 'Automation completed', { automationId: automation.id, name: automation.name, runId: run.runId });
      }
    } finally {
      run.aborters.clear();
      runs.delete(run.runId);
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
    for (const run of [...runs.values()]) {
      let exited = false;
      if (run.scope === 'slide') exited = run.boundContextId !== newSlideId;
      else if (run.scope === 'item') exited = !itemRefsEqual(run.boundContextId as ItemRef | null, newItemRef);
      if (!exited) continue;
      if (run.onScopeExit === 'cancel') {
        cancelRun(run);
        runs.delete(run.runId);
      } else if (run.onScopeExit === 'revert') {
        revertRun(run);
        runs.delete(run.runId);
      }
    }
  }

  function setLiveSlide(newSlideId: Id | null, data: AutomationTriggerData): void {
    if (liveSlideId === newSlideId) return;
    const outgoingSlideId = liveSlideId;
    liveSlideId = newSlideId;
    handleScopeChange(newSlideId, data.resolveItemRef);
    if (outgoingSlideId) fireTrigger('slide.exit', outgoingSlideId, data);
  }

  function fireTrigger(triggerType: TriggerType, sourceId: Id | null, data: AutomationTriggerData): void {
    // Slide activation moves the live context. Sweep first so Runs bound to
    // the slide we're leaving are expired; Runs bound to the incoming slide
    // survive.
    if (triggerType === 'slide.activate') {
      if (liveSlideId === sourceId) handleScopeChange(sourceId, data.resolveItemRef);
      else setLiveSlide(sourceId, data);
    }

    const matches = data.triggerBindings.filter((binding) => binding.triggerType === triggerType && binding.sourceId === sourceId && binding.enabled);
    getPorts().observability?.record('playback', 'Automation trigger fired', {
      triggerType,
      sourceId,
      bindingCount: matches.length,
    });

    for (const binding of matches) {
      if (binding.targetType === 'cue') {
        const cue = data.resolveCue(binding.targetId);
        if (cue) void runCue(cue);
      } else {
        const automation = data.resolveAutomation(binding.targetId);
        if (!automation) continue;
        const scopeContext = resolveAutomationScope(automation, triggerType, sourceId, data.resolveItemRef);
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
