import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type { Cue, Automation, AutomationStep, TimeCondition, OnScopeExit, ScopeLevel, TriggerBinding } from '../../../../packages/automation/src/model';
import { MAX_WAIT_MS, stepsFromLegacyCues } from '../../../../packages/automation/src/steps';
import { reduceRunView, type AutomationProgressEvent, type AutomationRunView } from '../../../../packages/automation/src/run-view';
import {
  createAutomationRuntime,
  resolveAutomationScope,
  type AutomationObservabilityPort,
  type AutomationClock,
  type AutomationTriggerData,
  type AutomationPlaybackPort,
  type AutomationRuntime,
  type AutomationRuntimePorts,
  type AutomationScopeContext,
} from '../../../../packages/automation/src/runtime';

// Pins the deterministic automation/cue runtime semantics (issue #219 W8) against
// a fake clock so nothing here waits on real time. See CONTEXT.md's
// "Automation (Automations & Cues)" glossary for Automation / Cue / Scope / Automation Run /
// Scope exit / Cancel / Revert.

function makeCue(id: string, kind: Cue['kind'], payload: Cue['payload']): Cue {
  const now = '2026-01-01T00:00:00.000Z';
  return { id, kind, payload, failurePolicy: 'continue', createdAt: now, updatedAt: now };
}

let stepCounter = 0;
function nextStepId(): string {
  stepCounter += 1;
  return `step-${stepCounter}`;
}

function cueStep(cue: Cue, id: string = nextStepId()): AutomationStep {
  return { id, kind: 'cue', cueId: cue.id };
}

function wait(durationMs: number, id: string = nextStepId()): AutomationStep {
  return { id, kind: 'wait', durationMs };
}

function parallel(branches: AutomationStep[][], id: string = nextStepId()): AutomationStep {
  return { id, kind: 'parallel', branches: branches.map((steps, index) => ({ id: `${id}-b${index}`, steps })) };
}

function decision(paths: { when: TimeCondition; steps: AutomationStep[] }[], otherwise: AutomationStep[], id: string = nextStepId()): AutomationStep {
  return { id, kind: 'decision', paths: paths.map((path, index) => ({ id: `${id}-p${index}`, ...path })), otherwise };
}

function makeAutomation(id: string, steps: AutomationStep[], overrides: Partial<Automation> = {}): Automation {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id,
    name: `Automation ${id}`,
    description: '',
    steps,
    order: 0,
    scopeLevel: 'global',
    onScopeExit: 'none',
    loopEnabled: false,
    loopCount: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeBinding(overrides: Partial<TriggerBinding>): TriggerBinding {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: 'binding-1',
    triggerType: 'slide.activate',
    sourceId: null,
    targetType: 'automation',
    targetId: 'automation-1',
    config: {},
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePlaybackPort(): AutomationPlaybackPort {
  return {
    activateOverlay: vi.fn(),
    clearOverlay: vi.fn(),
    clearAllOverlays: vi.fn(),
    setMediaLayerAsset: vi.fn(),
    armVideo: vi.fn(),
    clearVideo: vi.fn(),
    armAudio: vi.fn(),
    clearAudio: vi.fn(),
    setCurrentStageId: vi.fn(),
    clearLayer: vi.fn(),
    clearAllLayers: vi.fn(),
  };
}

// Delegates to the global setTimeout/clearTimeout so vitest's fake timers
// (installed per-test below) make every timer in the runtime deterministic
// and instantaneous under `vi.advanceTimersByTimeAsync`.
const testClock: AutomationClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const GLOBAL_SCOPE: AutomationScopeContext = { scope: 'global', boundContextId: null, onScopeExit: 'none' };

function makeRuntime(playback: AutomationPlaybackPort): AutomationRuntime {
  const ports: AutomationRuntimePorts = { playback, clock: testClock };
  return createAutomationRuntime(() => ports);
}

function makeRuntimeWithPorts(
  playback: AutomationPlaybackPort,
  overrides: Partial<AutomationRuntimePorts> = {},
): AutomationRuntime {
  const ports: AutomationRuntimePorts = {
    playback,
    clock: testClock,
    ...overrides,
  };
  return createAutomationRuntime(() => ports);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('resolveAutomationScope', () => {
  it.each(['slide', 'item'] as const)('runs an Exit automation globally instead of binding it to its expired %s scope', (scopeLevel) => {
    const automation = makeAutomation('exit', [], { scopeLevel, onScopeExit: 'cancel' });
    expect(resolveAutomationScope(automation, 'slide.exit', 'slide-1', () => ({ type: 'lyric', id: 'song' })))
      .toEqual({ scope: 'global', boundContextId: null, onScopeExit: 'cancel' });
  });

  it('binds a slide-scoped automation to the triggering slide', () => {
    const automation = makeAutomation('m1', [], { scopeLevel: 'slide' });
    const scope = resolveAutomationScope(automation, 'slide.take', 'slide-1', () => null);
    expect(scope).toEqual({ scope: 'slide', boundContextId: 'slide-1', onScopeExit: 'none' });
  });

  it('falls back to global for a scoped automation with no slide context (manual run / app.startup)', () => {
    const automation = makeAutomation('m1', [], { scopeLevel: 'item' });
    const scope = resolveAutomationScope(automation, null, null, () => null);
    expect(scope).toEqual({ scope: 'global', boundContextId: null, onScopeExit: 'none' });
  });
});

describe('slide Exit triggers', () => {
  function triggerData(bindings: TriggerBinding[], cues: Cue[], automations: Automation[] = []): AutomationTriggerData {
    return {
      triggerBindings: bindings,
      resolveCue: (id) => cues.find((cue) => cue.id === id),
      resolveAutomation: (id) => automations.find((automation) => automation.id === id),
      resolveItemRef: () => ({ type: 'lyric', id: 'song' }),
    };
  }

  it('fires the outgoing Exit before the incoming Activate, with no Exit when retaking the same slide', () => {
    const playback = makePlaybackPort();
    const order: string[] = [];
    vi.mocked(playback.clearAudio).mockImplementation(() => { order.push('exit'); });
    vi.mocked(playback.armVideo).mockImplementation(() => { order.push('enter'); });
    const runtime = makeRuntime(playback);
    const exit = makeCue('exit', 'audio.clear', {});
    const enter = makeCue('enter', 'video.arm', { assetId: 'video' });
    const data = triggerData([
      makeBinding({ id: 'exit', triggerType: 'slide.exit', sourceId: 's1', targetType: 'cue', targetId: exit.id }),
      makeBinding({ id: 'enter', triggerType: 'slide.activate', sourceId: 's2', targetType: 'cue', targetId: enter.id }),
    ], [exit, enter]);

    runtime.fireTrigger('slide.activate', 's1', data);
    expect(order).toEqual([]);
    runtime.fireTrigger('slide.activate', 's2', data);
    expect(order).toEqual(['exit', 'enter']);
    runtime.setLiveSlide('s2', data); // Renderer confirms the same transition.
    runtime.fireTrigger('slide.activate', 's2', data);
    runtime.fireTrigger('slide.take', 's2', data);
    expect(order).toEqual(['exit', 'enter', 'enter']);
  });

  it('fires once when output is unarmed, and ignores disabled and missing targets', () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const exit = makeCue('exit', 'audio.clear', {});
    const data = triggerData([
      makeBinding({ id: 'exit', triggerType: 'slide.exit', sourceId: 's1', targetType: 'cue', targetId: exit.id }),
      makeBinding({ id: 'disabled', triggerType: 'slide.exit', sourceId: 's1', targetType: 'cue', targetId: exit.id, enabled: false }),
      makeBinding({ id: 'missing-cue', triggerType: 'slide.exit', sourceId: 's1', targetType: 'cue', targetId: 'missing' }),
      makeBinding({ id: 'missing-automation', triggerType: 'slide.exit', sourceId: 's1', targetType: 'automation', targetId: 'missing' }),
    ], [exit]);

    runtime.setLiveSlide('s1', data);
    expect(playback.clearAudio).not.toHaveBeenCalled();
    runtime.setLiveSlide(null, data);
    runtime.setLiveSlide(null, data);
    expect(playback.clearAudio).toHaveBeenCalledTimes(1);
  });

  it('expires outgoing runs before Exit automations start and lets cleanup that starts with a wait finish', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlay = makeCue('overlay', 'overlay.activate', { overlayId: 'overlay' });
    const cleanupCue = makeCue('cleanup', 'audio.clear', {});
    const entering = makeAutomation('enter', [cueStep(overlay), wait(1_000)], { scopeLevel: 'slide', onScopeExit: 'revert' });
    const exiting = makeAutomation('exit', [wait(50), cueStep(cleanupCue)], { scopeLevel: 'slide', onScopeExit: 'cancel' });
    const data = triggerData([
      makeBinding({ id: 'enter', triggerType: 'slide.activate', sourceId: 's1', targetId: entering.id }),
      makeBinding({ id: 'exit', triggerType: 'slide.exit', sourceId: 's1', targetId: exiting.id }),
    ], [overlay, cleanupCue], [entering, exiting]);

    runtime.fireTrigger('slide.activate', 's1', data);
    expect(runtime.runs.size).toBe(1);
    runtime.fireTrigger('slide.activate', 's2', data);
    expect(playback.clearOverlay).toHaveBeenCalledWith('overlay');
    expect([...runtime.runs.values()].map((run) => run.scope)).toEqual(['global']);
    runtime.fireTrigger('slide.activate', 's3', data);
    await vi.advanceTimersByTimeAsync(50);
    expect(playback.clearAudio).toHaveBeenCalledTimes(1);
    expect(runtime.runs.size).toBe(0);
  });
});

describe('startAutomationRun: waits and ordering', () => {
  it('runs steps in order, waiting out each wait step', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const order: string[] = [];
    (playback.activateOverlay as ReturnType<typeof vi.fn>).mockImplementation((id: Id) => order.push(`overlay:${id}`));
    (playback.armVideo as ReturnType<typeof vi.fn>).mockImplementation((id: Id) => order.push(`video:${id}`));

    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const videoCue = makeCue('cue-v', 'video.arm', { assetId: 'asset-1' });
    const cues = new Map([[overlayCue.id, overlayCue], [videoCue.id, videoCue]]);
    const automation = makeAutomation('automation-1', [
      cueStep(overlayCue),
      wait(100),
      wait(50),
      cueStep(videoCue),
    ]);

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    expect(order).toEqual(['overlay:ov-1']); // applied before any await is awaited by the caller

    await vi.advanceTimersByTimeAsync(149);
    expect(order).toEqual(['overlay:ov-1']);
    await vi.advanceTimersByTimeAsync(1);
    await runPromise;

    expect(order).toEqual(['overlay:ov-1', 'video:asset-1']);
  });

  it('loops while loopEnabled, stopping at loopCount', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    const automation = makeAutomation('automation-loop', [cueStep(cue)], { loopEnabled: true, loopCount: 3 });

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.runAllTimersAsync();
    await runPromise;

    expect(playback.activateOverlay).toHaveBeenCalledTimes(3);
  });

  it('paces a wait-less infinite loop to the floor interval instead of spinning', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    const automation = makeAutomation('automation-loop', [cueStep(cue)], { loopEnabled: true, loopCount: null });

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(15);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(2);

    runtime.applyLifecycle('cancel', '*', null);
    await runPromise;
  });

  it('does not add extra delay when the wait steps already exceed the loop floor', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    const automation = makeAutomation('automation-loop', [cueStep(cue), wait(30)], { loopEnabled: true, loopCount: 2 });

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(29);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30);
    await runPromise;
  });
});

describe('trigger stacking', () => {
  it('a second trigger stacks a second Automation Run rather than deduping', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    // A trailing wait keeps the run parked (still registered) so both stacked
    // runs are observable at once.
    const automation = makeAutomation('automation-1', [cueStep(cue), wait(1_000)]);

    const first = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    const second = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);

    expect(runtime.runs.size).toBe(2);
    const [firstId, secondId] = [...runtime.runs.keys()];
    expect(firstId).not.toBe(secondId);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(2);

    runtime.applyLifecycle('cancel', '*', null);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([first, second]);
  });

  it('fireTrigger resolves scope from the trigger and starts the bound automation (never dedupes across fires)', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    const automation = makeAutomation('automation-1', [cueStep(cue)], { scopeLevel: 'slide' });
    const automations = new Map([[automation.id, automation]]);
    const binding = makeBinding({ triggerType: 'slide.take', sourceId: 'slide-1', targetType: 'automation', targetId: automation.id });

    runtime.fireTrigger('slide.take', 'slide-1', {
      triggerBindings: [binding],
      resolveCue: (id) => cues.get(id),
      resolveAutomation: (id) => automations.get(id),
      resolveItemRef: () => null,
    });
    runtime.fireTrigger('slide.take', 'slide-1', {
      triggerBindings: [binding],
      resolveCue: (id) => cues.get(id),
      resolveAutomation: (id) => automations.get(id),
      resolveItemRef: () => null,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(2);
  });
});

describe('Cancel', () => {
  it('stops a pending wait and any further loop/cue steps, but keeps already-applied effects', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const videoCue = makeCue('cue-v', 'video.arm', { assetId: 'asset-1' });
    const cues = new Map([[overlayCue.id, overlayCue], [videoCue.id, videoCue]]);
    const automation = makeAutomation('automation-1', [
      cueStep(overlayCue),
      wait(1_000),
      cueStep(videoCue),
    ]);

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    expect(playback.activateOverlay).toHaveBeenCalledWith('ov-1');

    runtime.applyLifecycle('cancel', '*', null);
    await runPromise;

    expect(playback.armVideo).not.toHaveBeenCalled();
    expect(playback.clearOverlay).not.toHaveBeenCalled();
    expect(runtime.runs.size).toBe(0);
  });
});

describe('Revert', () => {
  it('cancels and applies each applied Cue\'s static inverse, in reverse order', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const videoCue = makeCue('cue-v', 'video.arm', { assetId: 'asset-1' });
    const cues = new Map([[overlayCue.id, overlayCue], [videoCue.id, videoCue]]);
    const automation = makeAutomation('automation-1', [
      cueStep(overlayCue),
      cueStep(videoCue),
      wait(1_000),
    ]);
    const order: string[] = [];
    (playback.clearOverlay as ReturnType<typeof vi.fn>).mockImplementation(() => order.push('clearOverlay'));
    (playback.clearVideo as ReturnType<typeof vi.fn>).mockImplementation(() => order.push('clearVideo'));

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(0);
    expect(playback.activateOverlay).toHaveBeenCalledWith('ov-1');
    expect(playback.armVideo).toHaveBeenCalledWith('asset-1');

    runtime.applyLifecycle('revert', '*', null);
    await runPromise;

    // Reverse order of application: video's inverse (clearVideo) before overlay's (clearOverlay).
    expect(order).toEqual(['clearVideo', 'clearOverlay']);
  });

  it('dedupes repeated cue applications so revert cost stays bounded without changing the end state', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[overlayCue.id, overlayCue]]);
    const automation = makeAutomation('automation-loop', [cueStep(overlayCue)], { loopEnabled: true, loopCount: null });

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(16 * 24);
    runtime.applyLifecycle('revert', '*', null);
    await runPromise;

    expect(playback.activateOverlay).toHaveBeenCalledTimes(25);
    expect(playback.clearOverlay).toHaveBeenCalledTimes(1);
    expect(playback.clearOverlay).toHaveBeenCalledWith('ov-1');
  });

  it('reverts interleaved repeated cues in reverse first-application order', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const videoCue = makeCue('cue-v', 'video.arm', { assetId: 'asset-1' });
    const cues = new Map([[overlayCue.id, overlayCue], [videoCue.id, videoCue]]);
    const automation = makeAutomation('automation-1', [
      cueStep(overlayCue),
      cueStep(videoCue),
      cueStep(overlayCue),
      wait(1_000),
    ]);
    const order: string[] = [];
    (playback.clearOverlay as ReturnType<typeof vi.fn>).mockImplementation(() => order.push('clearOverlay'));
    (playback.clearVideo as ReturnType<typeof vi.fn>).mockImplementation(() => order.push('clearVideo'));

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(0);

    runtime.applyLifecycle('revert', '*', null);
    await runPromise;

    expect(playback.clearOverlay).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['clearVideo', 'clearOverlay']);
  });

  it('does not revert Cue kinds with no static inverse (clears, lifecycle)', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const clearAllCue = makeCue('cue-clear', 'overlay.clearAll', {});
    const cues = new Map([[clearAllCue.id, clearAllCue]]);
    const automation = makeAutomation('automation-1', [cueStep(clearAllCue), wait(1_000)]);

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    runtime.applyLifecycle('revert', '*', null);
    await runPromise;

    expect(playback.clearOverlay).not.toHaveBeenCalled();
    expect(playback.clearAllOverlays).toHaveBeenCalledTimes(1); // the forward effect ran once; revert added no calls
  });
});

describe('observability', () => {
  it('records per-cue playback events only for the first iteration of a looping automation', async () => {
    const playback = makePlaybackPort();
    const observability: AutomationObservabilityPort = { record: vi.fn() };
    const runtime = makeRuntimeWithPorts(playback, { observability });
    const cue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const cues = new Map([[cue.id, cue]]);
    const automation = makeAutomation('automation-loop', [cueStep(cue)], { loopEnabled: true, loopCount: 3 });

    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.runAllTimersAsync();
    await runPromise;

    expect(observability.record).toHaveBeenCalledWith('playback', 'Cue started', { cueId: cue.id, kind: cue.kind });
    expect(observability.record).toHaveBeenCalledWith('playback', 'Cue completed', { cueId: cue.id, kind: cue.kind });
    expect((observability.record as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[1] === 'Cue started')).toHaveLength(1);
    expect((observability.record as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[1] === 'Cue completed')).toHaveLength(1);
  });
});

describe('Scope exit', () => {
  function startScoped(runtime: AutomationRuntime, onScopeExit: OnScopeExit, scope: ScopeLevel, boundContextId: Id | ItemRef | null) {
    const overlayCue = makeCue('cue-o', 'overlay.activate', { overlayId: 'ov-1' });
    const videoCue = makeCue('cue-v', 'video.arm', { assetId: 'asset-1' });
    const cues = new Map([[overlayCue.id, overlayCue], [videoCue.id, videoCue]]);
    const automation = makeAutomation('automation-1', [
      cueStep(overlayCue),
      wait(1_000),
      cueStep(videoCue),
    ], { onScopeExit });
    const runPromise = runtime.startAutomationRun(automation, (id) => cues.get(id), { scope, boundContextId, onScopeExit });
    return { runPromise, videoCue };
  }

  it('cancel on-exit: sweeping off the bound slide stops the run without reverting applied effects', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const { runPromise } = startScoped(runtime, 'cancel', 'slide', 'slide-1');
    expect(playback.activateOverlay).toHaveBeenCalledWith('ov-1');

    runtime.handleScopeChange('slide-2', () => null);
    await runPromise;

    expect(runtime.runs.size).toBe(0);
    expect(playback.clearOverlay).not.toHaveBeenCalled();
    expect(playback.armVideo).not.toHaveBeenCalled();
  });

  it('revert on-exit: sweeping off the bound slide applies the static inverse of what was applied', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const { runPromise } = startScoped(runtime, 'revert', 'slide', 'slide-1');
    expect(playback.activateOverlay).toHaveBeenCalledWith('ov-1');

    runtime.handleScopeChange('slide-2', () => null);
    await runPromise;

    expect(runtime.runs.size).toBe(0);
    expect(playback.clearOverlay).toHaveBeenCalledWith('ov-1');
  });

  it('none on-exit: the run keeps going after scope exit', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const { runPromise } = startScoped(runtime, 'none', 'slide', 'slide-1');

    runtime.handleScopeChange('slide-2', () => null);
    expect(runtime.runs.size).toBe(1); // still tracked — on-exit 'none' does not sweep it

    runtime.applyLifecycle('cancel', '*', null); // tidy up rather than let the 1s wait elapse
    await runPromise;
  });

  it('global Runs never scope-exit, regardless of on-exit setting', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const { runPromise } = startScoped(runtime, 'cancel', 'global', null);

    runtime.handleScopeChange('slide-1', () => null);
    runtime.handleScopeChange('slide-2', () => ({ type: 'presentation', id: 'item-1' }));
    runtime.handleScopeChange(null, () => null);
    expect(runtime.runs.size).toBe(1); // untouched by any scope change

    runtime.applyLifecycle('cancel', '*', null);
    await runPromise;
  });

  it('a run scoped to an item exits when the new slide belongs to a different item', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const { runPromise } = startScoped(runtime, 'cancel', 'item', { type: 'presentation', id: 'item-1' });

    runtime.handleScopeChange('slide-in-other-item', (slideId) =>
      (slideId === 'slide-in-other-item' ? { type: 'presentation', id: 'item-2' } : null));
    await runPromise;

    expect(runtime.runs.size).toBe(0);
  });
});

// ─── Step tree ──────────────────────────────────────────────────────

function overlayCue(name: string, failurePolicy: Cue['failurePolicy'] = 'continue'): Cue {
  return { ...makeCue(name, 'overlay.activate', { overlayId: name }), failurePolicy };
}

// Overlay cues named `bad...` throw when applied. Every applied cue is logged as `name@elapsedMs`.
function setup(cueList: Cue[], overrides: Partial<AutomationRuntimePorts> = {}) {
  const playback = makePlaybackPort();
  const started = Date.now();
  const log: string[] = [];
  vi.mocked(playback.activateOverlay).mockImplementation((id: Id) => {
    log.push(`${id}@${Date.now() - started}`);
    if (id.startsWith('bad')) throw new Error(`${id} failed`);
  });
  const events: AutomationProgressEvent[] = [];
  const statuses: string[] = [];
  const runtime = makeRuntimeWithPorts(playback, {
    onProgress: (event) => { events.push(event); },
    onStatusText: (text) => { statuses.push(text); },
    ...overrides,
  });
  const cues = new Map(cueList.map((cue) => [cue.id, cue]));
  const start = (automation: Automation, scope: AutomationScopeContext = GLOBAL_SCOPE) =>
    runtime.startAutomationRun(automation, (id) => cues.get(id), scope);
  const step = (name: string, id?: string) => cueStep(cues.get(name) as Cue, id);
  return { playback, runtime, log, events, statuses, start, step, started };
}

function endedEvents(events: AutomationProgressEvent[]) {
  return events.filter((event) => event.type === 'ended');
}

function withoutRunId(events: AutomationProgressEvent[]) {
  return events.map((event) => {
    const { runId: _runId, ...rest } = event;
    return rest;
  });
}

describe('legacy flat lists', () => {
  it('plays the same cues at the same times as the delays did', async () => {
    const { start, log } = setup([overlayCue('a'), overlayCue('bad-b'), overlayCue('c')]);
    // Before: a waits 100 first. bad-b fails (continue) and waits 50 after. c waits 10 first.
    const steps = stepsFromLegacyCues([
      { cueId: 'a', delayBeforeMs: 100, delayAfterMs: 0 },
      { cueId: 'bad-b', delayBeforeMs: 0, delayAfterMs: 50 },
      { cueId: 'c', delayBeforeMs: 10, delayAfterMs: 0 },
    ]);

    const promise = start(makeAutomation('legacy', steps));
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(99);
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['a@100', 'bad-b@100']);
    await vi.advanceTimersByTimeAsync(59);
    expect(log).toEqual(['a@100', 'bad-b@100']);
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(log).toEqual(['a@100', 'bad-b@100', 'c@160']);
  });
});

describe('steps: cue and wait', () => {
  it('skips a cue that no longer exists, silently, and carries on', async () => {
    const { start, step, log, events } = setup([overlayCue('a')]);
    const missing: AutomationStep = { id: 'gone', kind: 'cue', cueId: 'deleted' };
    await start(makeAutomation('m', [missing, step('a', 'a-step')]));
    expect(log).toEqual(['a@0']);
    expect(events.some((event) => event.type === 'step' && event.stepId === 'gone')).toBe(false);
  });

  it('continues at once past a wait of zero or less and schedules nothing', async () => {
    const { start, step, log } = setup([overlayCue('a')]);
    const promise = start(makeAutomation('z', [wait(0), wait(-5), step('a')]));
    expect(log).toEqual(['a@0']); // applied before the run yields
    expect(vi.getTimerCount()).toBe(0);
    await promise;
  });

  it('never hands the clock a wait it cannot hold, which would end at once', async () => {
    const delays: number[] = [];
    const { runtime, start, step, log } = setup([overlayCue('a')], {
      clock: { ...testClock, setTimeout: (callback, ms) => { delays.push(ms); return testClock.setTimeout(callback, ms); } },
    });
    const promise = start(makeAutomation('long', [wait(1e15), step('a')]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(delays).toEqual([MAX_WAIT_MS]);
    expect(log).toEqual([]);
    runtime.applyLifecycle('cancel', '*', null);
    await promise;
  });
});

describe('steps: parallel', () => {
  it('starts every branch together; a wait blocks only its own branch; the next step waits for the slowest', async () => {
    const { start, step, log } = setup([overlayCue('x'), overlayCue('y'), overlayCue('z'), overlayCue('after')]);
    const promise = start(makeAutomation('p', [
      parallel([
        [wait(100), step('x')],
        [step('y'), wait(50), step('z')],
      ]),
      step('after'),
    ]));
    expect(log).toEqual(['y@0']); // branch 2 ran up to its first wait before the call returned
    await vi.advanceTimersByTimeAsync(49);
    expect(log).toEqual(['y@0']);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['y@0', 'z@50']);
    await vi.advanceTimersByTimeAsync(49);
    expect(log).toEqual(['y@0', 'z@50']); // not after, though one branch is done
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(log).toEqual(['y@0', 'z@50', 'x@100', 'after@100']);
  });

  it('nests: an inner parallel finishes before the outer branch goes on', async () => {
    const { start, step, log } = setup(['a', 'b', 'c', 'd', 'e'].map((name) => overlayCue(name)));
    const promise = start(makeAutomation('nested', [
      parallel([
        [parallel([[wait(30), step('a')], [wait(80), step('b')]]), step('c')],
        [wait(50), step('d')],
      ]),
      step('e'),
    ]));
    await vi.advanceTimersByTimeAsync(80);
    await promise;
    expect(log).toEqual(['a@30', 'd@50', 'b@80', 'c@80', 'e@80']);
  });

  it('finishes at once with no branches or empty branches, and the next step still runs', async () => {
    const { start, step, log } = setup([overlayCue('a'), overlayCue('b')]);
    const promise = start(makeAutomation('empty', [parallel([]), parallel([[], []]), step('a'), parallel([[], [step('b')]])]));
    expect(log).toEqual(['a@0', 'b@0']);
    expect(vi.getTimerCount()).toBe(0);
    await promise;
  });
});

describe('steps: decision', () => {
  const before11: TimeCondition = { kind: 'before', time: '11:00' };
  const before12: TimeCondition = { kind: 'before', time: '12:00' };

  it.each([
    ['10:00', ['early']],
    ['11:30', ['midday']],
    ['15:00', ['late']],
  ])('at %s follows exactly one path, and the steps after it still run', async (time, expected) => {
    const [hours, minutes] = time.split(':').map(Number);
    vi.setSystemTime(new Date(2026, 0, 1, hours, minutes, 0));
    const { start, step, log } = setup(['early', 'midday', 'late', 'after'].map((name) => overlayCue(name)));
    await start(makeAutomation('d', [
      decision([{ when: before11, steps: [step('early')] }, { when: before12, steps: [step('midday')] }], [step('late')]),
      step('after'),
    ]));
    expect(log.map((entry) => entry.split('@')[0])).toEqual([...expected, 'after']);
  });

  it('takes the first matching path when several match', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 9, 0, 0));
    const { start, step, log } = setup([overlayCue('first'), overlayCue('second'), overlayCue('other')]);
    await start(makeAutomation('d', [
      decision([{ when: before12, steps: [step('first')] }, { when: before11, steps: [step('second')] }], [step('other')]),
    ]));
    expect(log).toEqual(['first@0']);
  });

  it('with no paths, takes Otherwise', async () => {
    const { start, step, log } = setup([overlayCue('other')]);
    await start(makeAutomation('d', [decision([], [step('other')])]));
    expect(log).toEqual(['other@0']);
  });

  it('reads the clock when the run reaches it, not when the run starts', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 10, 59, 30));
    const { start, step, log } = setup([overlayCue('early'), overlayCue('late')]);
    const promise = start(makeAutomation('d', [
      wait(60_000), // crosses 11:00
      decision([{ when: before11, steps: [step('early')] }], [step('late')]),
    ]));
    await vi.advanceTimersByTimeAsync(60_000);
    await promise;
    expect(log).toEqual(['late@60000']);
  });
});

describe('failure policy across branches', () => {
  it('abort in one branch stops the other branches, later steps and the loop, and reports once', async () => {
    const { start, step, log, statuses, runtime, events } = setup([overlayCue('first'), overlayCue('bad', 'abort'), overlayCue('slow'), overlayCue('after')]);
    const promise = start(makeAutomation('abort', [
      step('first'),
      parallel([
        [wait(50), step('bad')],
        [wait(100), step('slow')],
      ]),
      step('after'),
    ], { loopEnabled: true, loopCount: null }));

    await vi.advanceTimersByTimeAsync(50);
    await expect(promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(log).toEqual(['first@0', 'bad@50']);
    expect(statuses).toEqual(['Automation aborted: Automation abort']);
    expect(runtime.runs.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(endedEvents(events)).toMatchObject([{ outcome: 'failed' }]);
  });

  it('reports once and applies nothing further when several branches would fail', async () => {
    const { start, step, log, statuses } = setup([overlayCue('bad1', 'abort'), overlayCue('bad2', 'abort')]);
    await start(makeAutomation('two', [parallel([[step('bad1')], [step('bad2')]])]));
    expect(log).toEqual(['bad1@0']);
    expect(statuses).toEqual(['Automation aborted: Automation two']);
  });

  it('keeps already applied effects when it aborts', async () => {
    const { start, step, playback } = setup([overlayCue('first'), overlayCue('bad', 'abort')]);
    await start(makeAutomation('keep', [step('first'), step('bad')]));
    expect(playback.clearOverlay).not.toHaveBeenCalled();
  });

  it('continue marks the cue failed but lets every branch, the next step and the loop go on', async () => {
    const { start, step, log, statuses, events } = setup([overlayCue('bad'), overlayCue('ok'), overlayCue('after')]);
    const promise = start(makeAutomation('continue', [
      parallel([[step('bad', 'bad-step')], [wait(20), step('ok')]]),
      step('after'),
    ], { loopEnabled: true, loopCount: 2 }));
    await vi.runAllTimersAsync();
    await promise;

    expect(log.map((entry) => entry.split('@')[0])).toEqual(['bad', 'ok', 'after', 'bad', 'ok', 'after']);
    expect(statuses).toEqual(['Automation ran: Automation continue']);
    expect(events).toContainEqual(expect.objectContaining({ type: 'step', stepId: 'bad-step', status: 'failed', error: 'bad failed' }));
    expect(endedEvents(events)).toMatchObject([{ outcome: 'finished' }]);
  });
});

describe('Cancel, Revert and Scope exit with branches', () => {
  it('cancel during a wait in one branch stops that branch and the others, leaving applied effects', async () => {
    const { start, step, log, runtime } = setup([overlayCue('a'), overlayCue('b'), overlayCue('c')]);
    const promise = start(makeAutomation('c', [parallel([[step('a'), wait(100), step('b')], [wait(200), step('c')]])]));
    await vi.advanceTimersByTimeAsync(50);
    runtime.applyLifecycle('cancel', '*', null);
    await promise;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(log).toEqual(['a@0']);
  });

  it('revert undoes cues from every branch in the reverse of the order they were applied', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const video = makeCue('video', 'video.arm', { assetId: 'asset-v' });
    const overlay = makeCue('overlay', 'overlay.activate', { overlayId: 'ov' });
    const audio = makeCue('audio', 'audio.arm', { assetId: 'asset-a' });
    const cues = new Map([video, overlay, audio].map((cue) => [cue.id, cue]));
    const order: string[] = [];
    vi.mocked(playback.clearVideo).mockImplementation(() => { order.push('clearVideo'); });
    vi.mocked(playback.clearOverlay).mockImplementation(() => { order.push('clearOverlay'); });
    vi.mocked(playback.clearAudio).mockImplementation(() => { order.push('clearAudio'); });

    const promise = runtime.startAutomationRun(makeAutomation('r', [
      parallel([
        [wait(10), cueStep(overlay)],
        [cueStep(video), wait(20), cueStep(audio)],
      ]),
      wait(1_000),
    ]), (id) => cues.get(id), GLOBAL_SCOPE);
    await vi.advanceTimersByTimeAsync(30);
    runtime.applyLifecycle('revert', '*', null); // applied order: video (0), overlay (10), audio (20)
    await promise;
    expect(order).toEqual(['clearAudio', 'clearOverlay', 'clearVideo']);
  });

  it('a scope exit during a parallel reverts what applied and stops the rest', async () => {
    const playback = makePlaybackPort();
    const runtime = makeRuntime(playback);
    const overlay = makeCue('overlay', 'overlay.activate', { overlayId: 'ov' });
    const video = makeCue('video', 'video.arm', { assetId: 'asset-v' });
    const cues = new Map([overlay, video].map((cue) => [cue.id, cue]));
    const promise = runtime.startAutomationRun(
      makeAutomation('s', [parallel([[cueStep(overlay), wait(500)], [wait(100), cueStep(video)]])], { scopeLevel: 'slide', onScopeExit: 'revert' }),
      (id) => cues.get(id),
      { scope: 'slide', boundContextId: 'slide-1', onScopeExit: 'revert' },
    );
    await vi.advanceTimersByTimeAsync(50);
    runtime.handleScopeChange('slide-2', () => null);
    await promise;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(playback.clearOverlay).toHaveBeenCalledWith('ov');
    expect(playback.armVideo).not.toHaveBeenCalled();
    expect(runtime.runs.size).toBe(0);
  });

  it('a flow.lifecycle cue still does not count as applied', async () => {
    const lifecycle = makeCue('life', 'flow.lifecycle', { action: 'cancel', target: 'other-automation' });
    const { runtime, start } = setup([lifecycle]);
    const promise = start(makeAutomation('l', [cueStep(lifecycle), wait(100)]));
    expect([...runtime.runs.values()][0].appliedCues.size).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    await promise;
  });
});

describe('looping with steps', () => {
  it('repeats a parallel each pass', async () => {
    const { start, step, log } = setup([overlayCue('a'), overlayCue('b')]);
    const promise = start(makeAutomation('loop', [parallel([[step('a')], [wait(30), step('b')]])], { loopEnabled: true, loopCount: 2 }));
    await vi.runAllTimersAsync();
    await promise;
    expect(log).toEqual(['a@0', 'b@30', 'a@30', 'b@60']);
  });

  it('does not spin on an empty step list', async () => {
    const { start, runtime, events } = setup([]);
    const promise = start(makeAutomation('empty-loop', [], { loopEnabled: true, loopCount: null }));
    await vi.advanceTimersByTimeAsync(100);
    expect(events.filter((event) => event.type === 'iteration')).toHaveLength(6); // one per 16ms floor
    runtime.applyLifecycle('cancel', '*', null);
    await promise;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('progress events', () => {
  it('reports a run with a parallel and a decision in order', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0));
    const t0 = Date.now();
    const { start, step, events } = setup(['a', 'b', 'c', 'e', 'f'].map((name) => overlayCue(name)));
    const promise = start(makeAutomation('progress', [
      step('a', 'sa'),
      parallel([[wait(100, 'w'), step('b', 'sb')], [step('c', 'sc')]], 'par'),
      decision([{ when: { kind: 'before', time: '11:00' }, steps: [step('e', 'se')] }], [step('f', 'sf')], 'dec'),
    ]));
    await vi.advanceTimersByTimeAsync(100);
    await promise;

    const [first] = events;
    expect(first).toMatchObject({ type: 'started', automationId: 'progress', at: t0 });
    expect(withoutRunId(events)).toEqual([
      { type: 'started', automationId: 'progress', at: t0 },
      { type: 'step', stepId: 'sa', status: 'done' },
      { type: 'step', stepId: 'par', status: 'running' },
      { type: 'step', stepId: 'w', status: 'running', endsAt: t0 + 100 },
      { type: 'step', stepId: 'sc', status: 'done' },
      { type: 'step', stepId: 'w', status: 'done' },
      { type: 'step', stepId: 'sb', status: 'done' },
      { type: 'step', stepId: 'par', status: 'done' },
      { type: 'step', stepId: 'dec', status: 'running' },
      { type: 'path', stepId: 'dec', pathId: 'dec-p0' },
      { type: 'step', stepId: 'se', status: 'done' },
      { type: 'step', stepId: 'dec', status: 'done' },
      { type: 'ended', outcome: 'finished', at: t0 + 100 },
    ]);
    expect(new Set(events.map((event) => event.runId)).size).toBe(1);
  });

  it('reports Otherwise as the path when no condition holds', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 18, 0, 0));
    const { start, step, events } = setup([overlayCue('f')]);
    await start(makeAutomation('o', [decision([{ when: { kind: 'before', time: '11:00' }, steps: [] }], [step('f')], 'dec')]));
    expect(events).toContainEqual(expect.objectContaining({ type: 'path', stepId: 'dec', pathId: 'otherwise' }));
  });

  it('sends one iteration event per extra pass', async () => {
    const { start, step, events } = setup([overlayCue('a')]);
    const promise = start(makeAutomation('l', [step('a')], { loopEnabled: true, loopCount: 3 }));
    await vi.runAllTimersAsync();
    await promise;
    expect(events.filter((event) => event.type === 'iteration')).toMatchObject([{ iteration: 1 }, { iteration: 2 }]);
  });

  it('ends exactly once when finished', async () => {
    const { start, step, events } = setup([overlayCue('a')]);
    await start(makeAutomation('f', [step('a')]));
    expect(endedEvents(events)).toMatchObject([{ outcome: 'finished' }]);
  });

  it('ends exactly once when failed', async () => {
    const { start, step, events } = setup([overlayCue('bad', 'abort')]);
    await start(makeAutomation('x', [step('bad', 'bad-step')]));
    expect(endedEvents(events)).toMatchObject([{ outcome: 'failed' }]);
    expect(events).toContainEqual(expect.objectContaining({ stepId: 'bad-step', status: 'failed' }));
  });

  it('ends exactly once when cancelled, and a wait woken by it reports nothing', async () => {
    const { start, runtime, events } = setup([]);
    const promise = start(makeAutomation('c', [wait(1_000, 'w')]));
    runtime.applyLifecycle('cancel', '*', null);
    await promise;
    expect(endedEvents(events)).toMatchObject([{ outcome: 'cancelled' }]);
    expect(events).not.toContainEqual(expect.objectContaining({ stepId: 'w', status: 'done' }));
  });

  it('is harmless when the port throws', async () => {
    const { start, step, log, statuses } = setup([overlayCue('a'), overlayCue('b')], { onProgress: () => { throw new Error('sink broke'); } });
    const promise = start(makeAutomation('t', [step('a'), wait(10), step('b')]));
    await vi.advanceTimersByTimeAsync(10);
    await promise;
    expect(log).toEqual(['a@0', 'b@10']);
    expect(statuses).toEqual(['Automation ran: Automation t']);
  });

  it('sends nothing for a bare cue', async () => {
    const { runtime, events } = setup([]);
    await runtime.runCue(overlayCue('a'));
    expect(events).toEqual([]);
  });

  it('folds into a final view with the reducer', async () => {
    const { start, step, events } = setup([overlayCue('a')]);
    await start(makeAutomation('v', [step('a', 'sa')]));
    const view = events.reduce<AutomationRunView | null>(reduceRunView, null);
    expect(view).toMatchObject({ automationId: 'v', outcome: 'finished', steps: { sa: { status: 'done' } } });
  });
});
