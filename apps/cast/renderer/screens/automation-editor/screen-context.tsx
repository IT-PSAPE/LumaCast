import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  createCueStep,
  createDecisionStep,
  createParallelStep,
  createWaitStep,
  copySteps,
  findStep,
  insertStep,
  locateStep,
  MIN_DECISION_PATHS,
  MIN_PARALLEL_BRANCHES,
  normalizeWaitMs,
  OTHERWISE,
  removeStep as removeStepFrom,
  updateStep,
  updateStepList,
  walkSteps,
  type Automation,
  type AutomationRunView,
  type CueKind,
  type DecisionStep,
  type ParallelStep,
  type StepListRef,
  type TimeCondition,
} from '@lumacast/automation';
import { createId, type Id } from '@lumacast/kernel';
import { createScreenContext } from '@renderer/contexts/create-screen-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { pathKey, stepKey, useAutomation, useAutomationRun } from '../../features/automation';
import {
  editAutomationDraft,
  EMPTY_DRAFT_HISTORY,
  redoAutomationDraft,
  undoAutomationDraft,
  type AutomationEditorDraft,
} from './automation-draft-history';
import {
  DEFAULT_WAIT_MS,
  draftSteps,
  emptyPayload,
  FIRST_PATH,
  hasEveryCue,
  hasCompletePayload,
  nextPathCondition,
  sameSteps,
  savedSteps,
  type CueDraft,
  type DraftStep,
} from './automation-draft';

/** What the property panel is about. Nothing selected means the automation itself. */
export type FlowSelection =
  | { kind: 'trigger' }
  | { kind: 'step'; stepId: Id }
  /** One path of a decision. Its last path is `OTHERWISE`. */
  | { kind: 'path'; stepId: Id; pathId: Id };

export type NewStep = { kind: 'cue'; cueKind: CueKind } | { kind: 'wait' } | { kind: 'parallel' } | { kind: 'decision' };

interface AutomationEditorScreenContextValue {
  state: {
    automations: Automation[];
    currentAutomation: Automation | null;
    steps: DraftStep[];
    selection: FlowSelection | null;
    /** The wait or path label whose fields are open on the canvas, by its flow key. */
    editingKey: string | null;
    /** The newest active run, or the latest result after all runs end. */
    run: AutomationRunView | null;
    isRunning: boolean;
    hasPendingChanges: boolean;
    isPushingChanges: boolean;
    hasDraft: boolean;
    canUndoDraft: boolean;
    canRedoDraft: boolean;
    pendingName: string;
    pendingDescription: string;
  };
  actions: {
    selectAutomation: (id: Id | null) => void;
    select: (selection: FlowSelection | null) => void;
    editLabel: Dispatch<SetStateAction<string | null>>;
    /** Adds a step at this place and selects it. A wait opens its fields on the canvas. */
    addStep: (list: StepListRef, index: number, step: NewStep) => void;
    duplicateStep: (stepId: Id) => Id | null;
    removeStep: (stepId: Id) => void;
    reorderSteps: (list: StepListRef, orderedIds: Id[]) => void;
    updateCue: (stepId: Id, change: Partial<CueDraft>) => void;
    updateWait: (stepId: Id, durationMs: number) => void;
    addBranch: (stepId: Id) => void;
    removeBranch: (stepId: Id, branchId: Id) => void;
    /** Adds a path above Otherwise and opens its fields on the canvas. */
    addPath: (stepId: Id) => void;
    removePath: (stepId: Id, pathId: Id) => void;
    updatePath: (stepId: Id, pathId: Id, when: TimeCondition) => void;
    reorderPaths: (stepId: Id, orderedIds: Id[]) => void;
    updateAutomationName: (name: string) => void;
    updateAutomationDescription: (description: string) => void;
    saveChanges: () => Promise<void>;
    undoDraft: () => void;
    redoDraft: () => void;
    /** Saves first when there is something to save. */
    runCurrentAutomation: () => Promise<void>;
    deleteCurrentAutomation: () => Promise<void>;
  };
}

const [AutomationEditorScreenContextProvider, useAutomationEditorScreen] = createScreenContext<AutomationEditorScreenContextValue>('AutomationEditorScreenContext');

function inOrder<T extends { id: Id }>(items: readonly T[], orderedIds: readonly Id[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return orderedIds.flatMap((id) => byId.get(id) ?? []);
}

export function AutomationEditorScreenProvider({ children }: { children: ReactNode }) {
  const {
    state: { automations, currentAutomationId },
    actions: { setCurrentAutomationId, updateAutomationFields, deleteAutomation, setAutomationSteps, ensureCue, runAutomation, clearAutomationRun },
  } = useAutomation();
  const { cuesById } = useProjectContent();
  const { state: { workbenchMode } } = useWorkbench();
  const [history, setHistory] = useState(EMPTY_DRAFT_HISTORY);
  const draft = history.draft;
  const [selection, setSelection] = useState<FlowSelection | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [isPushingChanges, setIsPushingChanges] = useState(false);

  const currentAutomation = useMemo(
    () => automations.find((automation) => automation.id === currentAutomationId) ?? null,
    [automations, currentAutomationId],
  );
  const run = useAutomationRun(currentAutomation?.id ?? null);

  // Switching automations leaves the last draft behind until it has saved, so
  // it only counts while it is for the automation that is open.
  const activeDraft = draft && draft.automationId === currentAutomation?.id ? draft : null;

  const persistedSteps = useMemo(
    () => (currentAutomation ? draftSteps(currentAutomation.steps, cuesById) : []),
    [cuesById, currentAutomation],
  );
  const steps = activeDraft?.steps ?? persistedSteps;
  const pendingName = activeDraft?.name ?? currentAutomation?.name ?? '';
  const pendingDescription = activeDraft?.description ?? currentAutomation?.description ?? '';

  const hasPendingChanges = useMemo(() => {
    if (!activeDraft || !currentAutomation) return false;
    return activeDraft.name !== currentAutomation.name
      || activeDraft.description !== currentAutomation.description
      || !sameSteps(activeDraft.steps, persistedSteps);
  }, [activeDraft, currentAutomation, persistedSteps]);

  // Mirrored to refs so callbacks, and the save on leaving, see the latest
  // values without being recreated on every keystroke.
  const draftRef = useRef<AutomationEditorDraft | null>(null);
  draftRef.current = activeDraft;
  const latestRef = useRef({ automations, currentAutomation, persistedSteps, cuesById, isRunning: false, isPushingChanges });
  latestRef.current = { automations, currentAutomation, persistedSteps, cuesById, isRunning: run !== null && run.outcome === null, isPushingChanges };
  const hasPendingChangesRef = useRef(false);
  hasPendingChangesRef.current = hasPendingChanges;

  // Saves run one at a time, so a click on Save and the save on leaving cannot
  // race each other.
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const savingDraftsRef = useRef(new Map<AutomationEditorDraft, Promise<void>>());

  const mutateDraft = useCallback((mutate: (draft: AutomationEditorDraft) => AutomationEditorDraft) => {
    const { currentAutomation: automation, persistedSteps: saved, cuesById: cues, isRunning } = latestRef.current;
    if (!automation || isRunning || !hasEveryCue(automation.steps, cues)) return;
    const base = { automationId: automation.id, name: automation.name, description: automation.description, steps: saved };
    setHistory((previous) => {
      // Editing around a cue that has not loaded would save without it.
      return editAutomationDraft(previous, base, mutate);
    });
  }, []);

  const mutateSteps = useCallback((mutate: (steps: DraftStep[]) => DraftStep[]) => {
    if (latestRef.current.isRunning) return;
    mutateDraft((current) => ({ ...current, steps: mutate(current.steps) }));
    // What the last run did says nothing about the steps as they are now.
    const automationId = latestRef.current.currentAutomation?.id;
    if (automationId) clearAutomationRun(automationId);
  }, [clearAutomationRun, mutateDraft]);

  const saveDraft = useCallback((draftToSave: AutomationEditorDraft): Promise<void> => {
    const inFlight = savingDraftsRef.current.get(draftToSave);
    if (inFlight) return inFlight;
    const save = async () => {
      setIsPushingChanges(true);
      try {
        const automation = latestRef.current.automations.find((entry) => entry.id === draftToSave.automationId);
        const batch = { batchId: createId(), label: 'save automation' };
        const name = draftToSave.name.trim() || automation?.name || 'Untitled automation';
        const nameChanged = name !== automation?.name;
        const descriptionChanged = draftToSave.description !== automation?.description;
        let complete = true;
        walkSteps(draftToSave.steps, (step) => {
          if (step.kind === 'cue' && !hasCompletePayload(step.cueKind, step.payload)) complete = false;
        });
        const nextSteps = await savedSteps(draftToSave.steps, (cue) => ensureCue(cue, batch));
        if (nameChanged || descriptionChanged) {
          await updateAutomationFields(draftToSave.automationId, {
            name: nameChanged ? name : undefined,
            description: descriptionChanged ? draftToSave.description : undefined,
          }, batch);
        }
        if (!automation || !sameSteps(nextSteps, automation.steps)) await setAutomationSteps(draftToSave.automationId, nextSteps, batch);
        // An empty name falls back to the saved one, so the field goes back to it too.
        setHistory((current) => {
          if (current.draft !== draftToSave) return current;
          if (complete) return EMPTY_DRAFT_HISTORY;
          return { ...current, draft: { ...draftToSave, name } };
        });
      } finally {
        setIsPushingChanges(false);
      }
    };
    const next = saveQueueRef.current.then(save, save);
    saveQueueRef.current = next.catch(() => undefined);
    savingDraftsRef.current.set(draftToSave, next);
    const settled = () => { savingDraftsRef.current.delete(draftToSave); };
    void next.then(settled, settled);
    return next;
  }, [ensureCue, setAutomationSteps, updateAutomationFields]);

  // A step can also disappear from outside: undo, or deleting what its cue used.
  useEffect(() => {
    if (!selection || selection.kind === 'trigger') return;
    const step = findStep(steps, selection.stepId);
    const exists = selection.kind === 'step' ? step !== null
      : step?.kind === 'decision' && (selection.pathId === OTHERWISE || step.paths.some((path) => path.id === selection.pathId));
    if (!exists) setSelection(null);
  }, [selection, steps]);

  const lastLeaveSaveRef = useRef<AutomationEditorDraft | null>(null);
  const saveOnLeave = useCallback((pending: AutomationEditorDraft | null, hasChanges: boolean) => {
    if (!pending || !hasChanges || lastLeaveSaveRef.current === pending) return;
    lastLeaveSaveRef.current = pending;
    // Saving rejects when the automation no longer exists (#214). mutatePatch has
    // already reported the failure (#221), so absorb the rethrow here.
    void saveDraft(pending).catch(() => {
      if (lastLeaveSaveRef.current === pending) lastLeaveSaveRef.current = null;
    });
  }, [saveDraft]);

  const savePendingDraft = useCallback(() => {
    saveOnLeave(draftRef.current, hasPendingChangesRef.current);
  }, [saveOnLeave]);

  // Other surfaces can change the current automation without using selectAutomation.
  const previousDraftRef = useRef({ draft: activeDraft, hasChanges: hasPendingChanges, id: currentAutomation?.id });
  useEffect(() => {
    const previous = previousDraftRef.current;
    if (previous.id !== currentAutomation?.id) {
      saveOnLeave(previous.draft, previous.hasChanges);
      if (previous.id) clearAutomationRun(previous.id);
      setSelection(null);
      setEditingKey(null);
    }
    previousDraftRef.current = { draft: activeDraft, hasChanges: hasPendingChanges, id: currentAutomation?.id };
  }, [activeDraft, clearAutomationRun, currentAutomation?.id, hasPendingChanges, saveOnLeave]);

  const leaveRef = useRef(() => {});
  leaveRef.current = () => {
    savePendingDraft();
    const id = latestRef.current.currentAutomation?.id;
    if (id) clearAutomationRun(id);
  };
  useEffect(() => () => { leaveRef.current(); }, []);

  const previousWorkbenchModeRef = useRef(workbenchMode);
  useEffect(() => {
    const previous = previousWorkbenchModeRef.current;
    previousWorkbenchModeRef.current = workbenchMode;
    if (previous !== 'automation-editor' || workbenchMode === 'automation-editor') return;
    savePendingDraft();
    const automationId = latestRef.current.currentAutomation?.id;
    if (automationId) clearAutomationRun(automationId);
  }, [clearAutomationRun, savePendingDraft, workbenchMode]);

  const select = useCallback((next: FlowSelection | null) => {
    setSelection(next);
    setEditingKey(null);
  }, []);

  const selectAutomation = useCallback((id: Id | null) => {
    const leaving = latestRef.current.currentAutomation?.id;
    if (leaving === id) { select(null); return; }
    savePendingDraft();
    setCurrentAutomationId(id);
    select(null);
  }, [savePendingDraft, select, setCurrentAutomationId]);

  const addStep = useCallback((list: StepListRef, index: number, added: NewStep) => {
    if (latestRef.current.isRunning) return;
    const step: DraftStep = added.kind === 'cue' ? createCueStep<CueDraft>({ cueKind: added.cueKind, payload: emptyPayload(added.cueKind), failurePolicy: 'continue' })
      : added.kind === 'wait' ? createWaitStep(DEFAULT_WAIT_MS)
      : added.kind === 'parallel' ? createParallelStep<CueDraft>()
      : createDecisionStep<CueDraft>(FIRST_PATH);
    mutateSteps((current) => insertStep(current, list, index, step));
    setSelection({ kind: 'step', stepId: step.id });
    setEditingKey(step.kind === 'wait' ? stepKey(step.id) : null);
  }, [mutateSteps]);

  const duplicateStep = useCallback((stepId: Id) => {
    const { currentAutomation: automation, cuesById: cues, isRunning } = latestRef.current;
    if (!automation || isRunning || !hasEveryCue(automation.steps, cues)) return null;
    const place = locateStep(steps, stepId);
    const step = findStep(steps, stepId);
    if (!place || !step) return null;
    const [copy] = copySteps([step]);
    mutateSteps((current) => insertStep(current, place.list, place.index + 1, copy));
    setSelection({ kind: 'step', stepId: copy.id });
    setEditingKey(null);
    return copy.id;
  }, [mutateSteps, steps]);

  const undoDraft = useCallback(() => {
    if (latestRef.current.isRunning || latestRef.current.isPushingChanges || !draftRef.current) return;
    setHistory(undoAutomationDraft);
    setEditingKey(null);
    const id = latestRef.current.currentAutomation?.id;
    if (id) clearAutomationRun(id);
  }, [clearAutomationRun]);

  const redoDraft = useCallback(() => {
    if (latestRef.current.isRunning || latestRef.current.isPushingChanges || !draftRef.current) return;
    setHistory(redoAutomationDraft);
    setEditingKey(null);
    const id = latestRef.current.currentAutomation?.id;
    if (id) clearAutomationRun(id);
  }, [clearAutomationRun]);

  const removeStep = useCallback((stepId: Id) => {
    mutateSteps((current) => removeStepFrom(current, stepId));
  }, [mutateSteps]);

  const reorderSteps = useCallback((list: StepListRef, orderedIds: Id[]) => {
    mutateSteps((current) => updateStepList(current, list, (siblings) => inOrder(siblings, orderedIds)));
  }, [mutateSteps]);

  const updateCue = useCallback((stepId: Id, change: Partial<CueDraft>) => {
    mutateSteps((current) => updateStep(current, stepId, (step) => (step.kind === 'cue' ? { ...step, ...change } : step)));
  }, [mutateSteps]);

  const updateWait = useCallback((stepId: Id, durationMs: number) => {
    mutateSteps((current) => updateStep(current, stepId, (step) => (step.kind === 'wait' ? { ...step, durationMs: normalizeWaitMs(durationMs) } : step)));
  }, [mutateSteps]);

  const updateParallel = useCallback((stepId: Id, update: (step: ParallelStep<CueDraft>) => ParallelStep<CueDraft>) => {
    mutateSteps((current) => updateStep(current, stepId, (step) => (step.kind === 'parallel' ? update(step) : step)));
  }, [mutateSteps]);

  const updateDecision = useCallback((stepId: Id, update: (step: DecisionStep<CueDraft>) => DecisionStep<CueDraft>) => {
    mutateSteps((current) => updateStep(current, stepId, (step) => (step.kind === 'decision' ? update(step) : step)));
  }, [mutateSteps]);

  const addBranch = useCallback((stepId: Id) => {
    const branch = { id: createId(), steps: [] };
    updateParallel(stepId, (step) => ({ ...step, branches: [...step.branches, branch] }));
  }, [updateParallel]);

  const removeBranch = useCallback((stepId: Id, branchId: Id) => {
    updateParallel(stepId, (step) => step.branches.length <= MIN_PARALLEL_BRANCHES ? step
      : { ...step, branches: step.branches.filter((branch) => branch.id !== branchId) });
  }, [updateParallel]);

  const addPath = useCallback((stepId: Id) => {
    if (latestRef.current.isRunning) return;
    const pathId = createId();
    updateDecision(stepId, (step) => ({ ...step, paths: [...step.paths, { id: pathId, when: nextPathCondition(step.paths), steps: [] }] }));
    setEditingKey(pathKey(stepId, pathId));
  }, [updateDecision]);

  // Back to the decision, where the paths that are left are listed.
  const removePath = useCallback((stepId: Id, pathId: Id) => {
    if (pathId === OTHERWISE) return;
    updateDecision(stepId, (step) => step.paths.length <= MIN_DECISION_PATHS ? step
      : { ...step, paths: step.paths.filter((path) => path.id !== pathId) });
    setSelection({ kind: 'step', stepId });
  }, [updateDecision]);

  const updatePath = useCallback((stepId: Id, pathId: Id, when: TimeCondition) => {
    updateDecision(stepId, (step) => ({ ...step, paths: step.paths.map((path) => (path.id === pathId ? { ...path, when } : path)) }));
  }, [updateDecision]);

  const reorderPaths = useCallback((stepId: Id, orderedIds: Id[]) => {
    updateDecision(stepId, (step) => ({ ...step, paths: inOrder(step.paths, orderedIds) }));
  }, [updateDecision]);

  const updateAutomationName = useCallback((name: string) => {
    mutateDraft((current) => ({ ...current, name }));
  }, [mutateDraft]);

  const updateAutomationDescription = useCallback((description: string) => {
    mutateDraft((current) => ({ ...current, description }));
  }, [mutateDraft]);

  const saveChanges = useCallback(async () => {
    if (latestRef.current.isRunning) return;
    const pending = draftRef.current;
    if (pending && hasPendingChangesRef.current) await saveDraft(pending);
  }, [saveDraft]);

  const runCurrentAutomation = useCallback(async () => {
    const automation = latestRef.current.currentAutomation;
    if (!automation || latestRef.current.isRunning || latestRef.current.isPushingChanges) return;
    await saveChanges();
    await runAutomation(automation.id);
  }, [runAutomation, saveChanges]);

  const deleteCurrentAutomation = useCallback(async () => {
    const automation = latestRef.current.currentAutomation;
    if (!automation || latestRef.current.isRunning) return;
    setHistory(EMPTY_DRAFT_HISTORY);
    setSelection(null);
    await deleteAutomation(automation.id);
  }, [deleteAutomation]);

  const value = useMemo<AutomationEditorScreenContextValue>(() => ({
    state: {
      automations,
      currentAutomation,
      steps,
      selection,
      editingKey,
      run,
      isRunning: run !== null && run.outcome === null,
      hasPendingChanges,
      isPushingChanges,
      hasDraft: activeDraft !== null,
      canUndoDraft: activeDraft !== null && history.undo.length > 0,
      canRedoDraft: activeDraft !== null && history.redo.length > 0,
      pendingName,
      pendingDescription,
    },
    actions: {
      selectAutomation,
      select,
      editLabel: setEditingKey,
      addStep,
      duplicateStep,
      removeStep,
      reorderSteps,
      updateCue,
      updateWait,
      addBranch,
      removeBranch,
      addPath,
      removePath,
      updatePath,
      reorderPaths,
      updateAutomationName,
      updateAutomationDescription,
      saveChanges,
      undoDraft,
      redoDraft,
      runCurrentAutomation,
      deleteCurrentAutomation,
    },
  }), [
    activeDraft, addBranch, addPath, addStep, automations, currentAutomation, deleteCurrentAutomation, duplicateStep, editingKey, hasPendingChanges, history.redo.length, history.undo.length, isPushingChanges,
    pendingDescription, pendingName, removeBranch, removePath, removeStep, reorderPaths, reorderSteps, run, runCurrentAutomation,
    redoDraft, saveChanges, select, selectAutomation, selection, steps, undoDraft, updateAutomationDescription, updateAutomationName, updateCue, updatePath, updateWait,
  ]);

  return <AutomationEditorScreenContextProvider value={value}>{children}</AutomationEditorScreenContextProvider>;
}

export { useAutomationEditorScreen };
