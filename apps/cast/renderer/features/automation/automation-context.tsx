import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import {
  copySteps,
  createAutomationRuntime,
  resolveAutomationScope,
  type AutomationClock,
  type AutomationObservabilityPort,
  type AutomationRuntime,
  type AutomationRuntimePorts,
  type AutomationRunView,
  type AutomationStep,
  type Cue,
  type CueFailurePolicy,
  type CueKind,
  type CuePayload,
  type Automation,
  type LifecycleAction,
  type OnScopeExit,
  type ScopeLevel,
  type TriggerBinding,
  type TriggerBindingTargetType,
  type TriggerType,
} from '@lumacast/automation';
import { getSlideItemRef } from '@lumacast/composition';
import type { ItemRef } from '@lumacast/composition';
import { useCast } from '@renderer/contexts/app-context';
import type { HistoryOptions } from '@renderer/contexts/app-store';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useSlides } from '@renderer/contexts/slide-context';
import { usePlaybackCommands } from '@renderer/contexts/playback/playback-context';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT, type AutomationLiveSlideEventDetail, type AutomationTriggerEventDetail } from '@renderer/utils/automation-events';
import { castApi } from '@renderer/runtime/cast-gateway';
import { createAutomationProgressStore, type AutomationProgressStore } from './automation-progress';

// The runtime's ports are structurally-typed (issue #219 W8): the runtime
// declares its own minimal port interfaces so the package never imports
// app code, and these real implementations satisfy them by shape alone.
// `AutomationPlaybackPort` (package) and `PlaybackCommandPort` (app) are the
// same shape; assigning the latter where the former is expected needs no cast.
const AUTOMATION_REAL_CLOCK: AutomationClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

interface AutomationContextValue {
  state: {
    cues: Cue[];
    automations: Automation[];
    bindings: TriggerBinding[];
    isLoading: boolean;
    currentAutomationId: Id | null;
  };
  actions: {
    setCurrentAutomationId: (id: Id | null) => void;
    createAutomation: () => Promise<Automation>;
    updateAutomationFields: (id: Id, fields: {
      name?: string;
      description?: string;
      scopeLevel?: ScopeLevel;
      onScopeExit?: OnScopeExit;
      loopEnabled?: boolean;
      loopCount?: number | null;
    }, history?: HistoryOptions) => Promise<void>;
    deleteAutomation: (id: Id) => Promise<void>;
    /** Absolute-position reorder of the automation list (v28 `order_index`). */
    reorderAutomation: (id: Id, newOrder: number) => Promise<void>;
    duplicateAutomation: (id: Id) => Promise<Automation | null>;
    setAutomationSteps: (automationId: Id, steps: AutomationStep[], history?: HistoryOptions) => Promise<void>;
    runCue: (cueId: Id) => Promise<void>;
    runAutomation: (automationId: Id) => Promise<void>;
    /** Cancel or Revert every run of one automation. */
    stopAutomation: (automationId: Id, action: LifecycleAction) => void;
    cancelActiveAutomations: () => void;
    /** Forget how the last run went. Does nothing while one is still going. */
    clearAutomationRun: (automationId: Id) => void;
    ensureCue: (input: { kind: CueKind; payload: CuePayload; failurePolicy?: CueFailurePolicy }, history?: HistoryOptions) => Promise<Cue>;
    createBinding: (input: { triggerType: TriggerType; sourceId: Id | null; targetType: TriggerBindingTargetType; targetId: Id }) => Promise<void>;
    deleteBinding: (bindingId: Id) => Promise<void>;
    getBindingsForSource: (triggerType: TriggerType, sourceId: Id | null) => TriggerBinding[];
    /** Same as `getBindingsForSource`, but matches any of several trigger types. */
    getBindingsForSourceTriggers: (triggerTypes: TriggerType[], sourceId: Id | null) => TriggerBinding[];
    getBindingsForAutomation: (automationId: Id) => TriggerBinding[];
  };
}

const AutomationContext = createContext<AutomationContextValue | null>(null);
// Apart from the context value, so a run's progress re-renders only what shows it.
const AutomationProgressContext = createContext<AutomationProgressStore | null>(null);

export function AutomationProvider({ children, observability }: {
  children: ReactNode;
  observability?: AutomationObservabilityPort;
}) {
  const { snapshot, mutatePatch, runOperation, setStatusText } = useCast();
  const { cues, automations, triggerBindings, cuesById, automationsById, liveSlidesById } = useProjectContent();
  const playback = usePlaybackCommands();
  const { liveSlide } = useSlides();
  const [currentAutomationId, setCurrentAutomationId] = useState<Id | null>(null);
  const cuesRef = useRef<Cue[]>(cues);
  cuesRef.current = cues;
  const [progress] = useState(createAutomationProgressStore);
  // What a manual run reads. Refreshed by each save as well as each render, so
  // a run started straight after saving plays what was just saved.
  const latestRef = useRef({ automations, cues });
  latestRef.current = { automations, cues };
  const isLoading = snapshot === null;
  // Dedup concurrent ensureCue calls: without this, two simultaneous
  // ensureCue() invocations with the same kind+payload+policy each see a
  // stale `cues` snapshot (mutatePatch hasn't flushed yet) and both POST a
  // fresh cue — leaving an orphan duplicate.
  const inFlightCuesRef = useRef<Map<string, Promise<Cue>>>(new Map());

  // slideId -> owning item ref, refreshed each render for use inside handlers.
  const slideItemRefByIdRef = useRef<Map<Id, ItemRef | null>>(new Map());
  slideItemRefByIdRef.current = useMemo(() => {
    const map = new Map<Id, ItemRef | null>();
    for (const slide of liveSlidesById.values()) map.set(slide.id, getSlideItemRef(slide));
    return map;
  }, [liveSlidesById]);
  const resolveItemRef = useCallback((slideId: Id) => slideItemRefByIdRef.current.get(slideId) ?? null, []);

  // The deterministic automation/cue runtime core (issue #219 W8, @lumacast/automation):
  // run bookkeeping, steps, Cancel/Revert, scope-exit sweeps, loop iteration,
  // and trigger firing. `getPorts` is read lazily by the runtime on every
  // operation, so the ports ref below can be refreshed every render (a new
  // `playback` identity, say) without ever recreating the runtime itself and
  // losing in-flight automation runs.
  const portsRef = useRef<AutomationRuntimePorts>({
    playback,
    clock: AUTOMATION_REAL_CLOCK,
    observability,
    onStatusText: setStatusText,
    onProgress: progress.push,
  });
  portsRef.current = {
    playback,
    clock: AUTOMATION_REAL_CLOCK,
    observability,
    onStatusText: setStatusText,
    onProgress: progress.push,
  };
  const runtimeRef = useRef<AutomationRuntime | null>(null);
  if (!runtimeRef.current) {
    runtimeRef.current = createAutomationRuntime(() => portsRef.current);
  }
  const runtime = runtimeRef.current;

  const requireEditableAutomation = useCallback((id: Id) => {
    if (progress.get(id)?.outcome !== null) return;
    const message = 'Stop the automation before editing it';
    setStatusText(message);
    throw new Error(message);
  }, [progress, setStatusText]);

  // Public single-cue runner (bare-cue trigger bindings, command palette).
  // Runs unscoped/global with no lifecycle tracking and no delay.
  const runCue = useCallback(async (cueId: Id) => {
    const cue = cuesById.get(cueId);
    if (!cue) return;
    await runtime.runCue(cue);
  }, [cuesById, runtime]);

  // Manual run: no trigger context, so scope resolution falls back to global
  // for any automation scoped narrower than that (see resolveAutomationScope).
  const runAutomation = useCallback(async (automationId: Id) => {
    const latest = latestRef.current;
    const automation = latest.automations.find((entry) => entry.id === automationId);
    if (!automation) return;
    const scopeContext = resolveAutomationScope(automation, null, null, resolveItemRef);
    const latestCuesById = new Map(latest.cues.map((cue) => [cue.id, cue]));
    await runtime.startAutomationRun(automation, (cueId) => latestCuesById.get(cueId), scopeContext);
  }, [resolveItemRef, runtime]);

  const stopAutomation = useCallback((automationId: Id, action: LifecycleAction) => {
    runtime.applyLifecycle(action, automationId, null);
  }, [runtime]);

  const cancelActiveAutomations = useCallback(() => {
    runtime.applyLifecycle('cancel', '*', null);
  }, [runtime]);

  const ensureCue = useCallback(async (input: { kind: CueKind; payload: CuePayload; failurePolicy?: CueFailurePolicy }, history?: HistoryOptions) => {
    const payloadKey = JSON.stringify(input.payload);
    const failurePolicy = input.failurePolicy ?? 'continue';
    const existing = cuesRef.current.find((cue) => (
      cue.kind === input.kind
      && JSON.stringify(cue.payload) === payloadKey
      && cue.failurePolicy === failurePolicy
    ));
    if (existing) return existing;

    const dedupKey = `${input.kind}|${payloadKey}|${failurePolicy}`;
    const inFlight = inFlightCuesRef.current.get(dedupKey);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const previousIds = new Set(cuesRef.current.map((cue) => cue.id));
        const nextSnapshot = await mutatePatch(() => castApi.createCue({ kind: input.kind, payload: input.payload, failurePolicy }), history);
        const created = nextSnapshot.cues.find((cue) => !previousIds.has(cue.id));
        if (!created) throw new Error('Cue creation succeeded but no new cue appeared in the snapshot');
        return created;
      } finally {
        inFlightCuesRef.current.delete(dedupKey);
      }
    })();
    inFlightCuesRef.current.set(dedupKey, promise);
    return promise;
  }, [mutatePatch]);

  const createAutomation = useCallback(async () => {
    const previousIds = new Set(automations.map((automation) => automation.id));
    const nextSnapshot = await runOperation('Creating automation...', () => mutatePatch(() => castApi.createAutomation({
      name: 'Untitled automation',
      description: '',
      steps: [],
    })));
    const created = nextSnapshot.automations.find((automation) => !previousIds.has(automation.id));
    if (!created) throw new Error('Automation creation succeeded but no new automation appeared in the snapshot');
    setCurrentAutomationId(created.id);
    setStatusText(`Created automation: ${created.name}`);
    return created;
  }, [automations, mutatePatch, runOperation, setStatusText]);

  const updateAutomationFields = useCallback(async (id: Id, fields: {
    name?: string;
    description?: string;
    scopeLevel?: ScopeLevel;
    onScopeExit?: OnScopeExit;
    loopEnabled?: boolean;
    loopCount?: number | null;
  }, history?: HistoryOptions) => {
    requireEditableAutomation(id);
    await mutatePatch(() => castApi.updateAutomation({ id, ...fields }), history);
  }, [mutatePatch, requireEditableAutomation]);

  const reorderAutomation = useCallback(async (id: Id, newOrder: number) => {
    await mutatePatch(() => castApi.setAutomationOrder(id, newOrder));
  }, [mutatePatch]);

  const deleteAutomation = useCallback(async (id: Id) => {
    requireEditableAutomation(id);
    await mutatePatch(() => castApi.deleteAutomation(id));
    setCurrentAutomationId((current) => (current === id ? null : current));
  }, [mutatePatch, requireEditableAutomation]);

  const duplicateAutomation = useCallback(async (id: Id) => {
    const source = automationsById.get(id);
    if (!source) return null;
    const previousIds = new Set(automations.map((automation) => automation.id));
    const nextSnapshot = await mutatePatch(() => castApi.createAutomation({
      name: `${source.name} copy`,
      description: source.description,
      scopeLevel: source.scopeLevel,
      onScopeExit: source.onScopeExit,
      loopEnabled: source.loopEnabled,
      loopCount: source.loopCount,
      steps: copySteps(source.steps),
    }));
    const created = nextSnapshot.automations.find((automation) => !previousIds.has(automation.id));
    if (!created) return null;
    setStatusText(`Duplicated automation: ${created.name}`);
    return created;
  }, [automations, automationsById, mutatePatch, setStatusText]);

  const setAutomationSteps = useCallback(async (automationId: Id, steps: AutomationStep[], history?: HistoryOptions) => {
    requireEditableAutomation(automationId);
    const next = await mutatePatch(() => castApi.updateAutomation({ id: automationId, steps }), history);
    latestRef.current = { automations: next.automations, cues: next.cues };
  }, [mutatePatch, requireEditableAutomation]);

  const createBinding = useCallback(async (input: { triggerType: TriggerType; sourceId: Id | null; targetType: TriggerBindingTargetType; targetId: Id }) => {
    const duplicate = triggerBindings.some((binding) => (
      binding.triggerType === input.triggerType
      && binding.sourceId === input.sourceId
      && binding.targetType === input.targetType
      && binding.targetId === input.targetId
    ));
    if (duplicate) return;
    await mutatePatch(() => castApi.createTriggerBinding(input));
    const label = input.targetType === 'automation' ? automationsById.get(input.targetId)?.name : 'Cue';
    setStatusText(`Attached ${input.targetType}: ${label ?? 'Item'}`);
  }, [triggerBindings, automationsById, mutatePatch, setStatusText]);

  const deleteBinding = useCallback(async (bindingId: Id) => {
    const binding = triggerBindings.find((entry) => entry.id === bindingId);
    await mutatePatch(() => castApi.deleteTriggerBinding(bindingId));
    if (binding) {
      const label = binding.targetType === 'automation' ? automationsById.get(binding.targetId)?.name : 'Cue';
      setStatusText(`Removed ${binding.targetType}: ${label ?? 'Item'}`);
    }
  }, [triggerBindings, automationsById, mutatePatch, setStatusText]);

  const getBindingsForSource = useCallback((triggerType: TriggerType, sourceId: Id | null) => {
    return triggerBindings.filter((binding) => binding.triggerType === triggerType && binding.sourceId === sourceId);
  }, [triggerBindings]);

  const getBindingsForSourceTriggers = useCallback((triggerTypes: TriggerType[], sourceId: Id | null) => {
    return triggerBindings.filter((binding) => triggerTypes.includes(binding.triggerType) && binding.sourceId === sourceId);
  }, [triggerBindings]);

  const getBindingsForAutomation = useCallback((automationId: Id) => {
    return triggerBindings.filter((binding) => binding.targetType === 'automation' && binding.targetId === automationId);
  }, [triggerBindings]);

  const fireTrigger = useCallback((triggerType: TriggerType, sourceId: Id | null) => {
    runtime.fireTrigger(triggerType, sourceId, {
      triggerBindings,
      resolveCue: (cueId) => cuesById.get(cueId),
      resolveAutomation: (automationId) => automationsById.get(automationId),
      resolveItemRef,
    });
  }, [triggerBindings, cuesById, automationsById, resolveItemRef, runtime]);

  const setLiveSlide = useCallback((slideId: Id | null) => {
    runtime.setLiveSlide(slideId, {
      triggerBindings,
      resolveCue: (cueId) => cuesById.get(cueId),
      resolveAutomation: (automationId) => automationsById.get(automationId),
      resolveItemRef,
    });
  }, [triggerBindings, cuesById, automationsById, resolveItemRef, runtime]);

  // Preparatory events handle Exit before output is armed. Observing output
  // also covers unarming, deletion, and configuration changes.
  useEffect(() => {
    setLiveSlide(liveSlide?.id ?? null);
  }, [liveSlide?.id, setLiveSlide]);

  useEffect(() => {
    function handleLiveSlide(event: Event) {
      setLiveSlide((event as CustomEvent<AutomationLiveSlideEventDetail>).detail.slideId);
    }
    function handleTrigger(event: Event) {
      const customEvent = event as CustomEvent<AutomationTriggerEventDetail>;
      fireTrigger(customEvent.detail.triggerType, customEvent.detail.sourceId);
    }
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, handleTrigger);
    window.addEventListener(AUTOMATION_LIVE_SLIDE_EVENT, handleLiveSlide);
    return () => {
      window.removeEventListener(AUTOMATION_TRIGGER_EVENT, handleTrigger);
      window.removeEventListener(AUTOMATION_LIVE_SLIDE_EVENT, handleLiveSlide);
    };
  }, [fireTrigger, setLiveSlide]);

  // Fire startup triggers once after the snapshot has loaded. The ref guard
  // makes this a one-shot per app session even if bindings change later.
  const startupFiredRef = useRef(false);
  useEffect(() => {
    if (startupFiredRef.current) return;
    if (isLoading) return;
    startupFiredRef.current = true;
    fireTrigger('app.startup', null);
  }, [isLoading, fireTrigger]);

  const value = useMemo<AutomationContextValue>(() => ({
    state: { cues, automations, bindings: triggerBindings, isLoading, currentAutomationId },
    actions: {
      setCurrentAutomationId,
      createAutomation,
      updateAutomationFields,
      deleteAutomation,
      reorderAutomation,
      duplicateAutomation,
      setAutomationSteps,
      runCue,
      runAutomation,
      stopAutomation,
      cancelActiveAutomations,
      clearAutomationRun: progress.clear,
      ensureCue,
      createBinding,
      deleteBinding,
      getBindingsForSource,
      getBindingsForSourceTriggers,
      getBindingsForAutomation,
    },
  }), [cancelActiveAutomations, progress, stopAutomation, triggerBindings, createBinding, createAutomation, cues, currentAutomationId, deleteBinding, deleteAutomation, duplicateAutomation, ensureCue, getBindingsForAutomation, getBindingsForSource, getBindingsForSourceTriggers, isLoading, automations, reorderAutomation, runCue, runAutomation, setAutomationSteps, updateAutomationFields]);

  return (
    <AutomationContext.Provider value={value}>
      <AutomationProgressContext.Provider value={progress}>
        {children}
      </AutomationProgressContext.Provider>
    </AutomationContext.Provider>
  );
}

export function useAutomation() {
  const context = useContext(AutomationContext);
  if (!context) throw new Error('useAutomation must be used within AutomationProvider');
  return context;
}

/** The newest active run, or the latest started run's result once all runs end. */
export function useAutomationRun(automationId: Id | null): AutomationRunView | null {
  const progress = useContext(AutomationProgressContext);
  if (!progress) throw new Error('useAutomationRun must be used within AutomationProvider');
  return useSyncExternalStore(progress.subscribe, () => (automationId ? progress.get(automationId) : null));
}
