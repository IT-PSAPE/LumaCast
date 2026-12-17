import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  createCueStep,
  createDecisionStep,
  createParallelStep,
  createWaitStep,
  findStep,
  insertStep,
  normalizeWaitMs,
  OTHERWISE,
  removeStep as removeStepFrom,
  updateStep,
  updateStepList,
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
  DEFAULT_WAIT_MS,
  draftSteps,
  emptyPayload,
  FIRST_PATH,
  hasEveryCue,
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

// Unsaved edits to the automation that is open. While there are any, this is
// what the editor shows; saving pushes it and lets the saved automation take over.
interface AutomationEditorDraft {
  automationId: Id;
  name: string;
  description: string;
  steps: DraftStep[];
}

interface AutomationEditorScreenContextValue {
  state: {
    automations: Automation[];
    currentAutomation: Automation | null;
    steps: DraftStep[];
    selection: FlowSelection | null;
    /** The wait or path label whose fields are open on the canvas, by its flow key. */
    editingKey: string | null;
    /** The newest run of this automation, while it runs and until it is edited or left. */
    run: AutomationRunView | null;
    isRunning: boolean;
    hasPendingChanges: boolean;
    isPushingChanges: boolean;
    pendingName: string;
    pendingDescription: string;
  };
  actions: {
    selectAutomation: (id: Id | null) => void;
    select: (selection: FlowSelection | null) => void;
    editLabel: Dispatch<SetStateAction<string | null>>;
    /** Adds a step at this place and selects it. A wait opens its fields on the canvas. */
    addStep: (list: StepListRef, index: number, step: NewStep) => void;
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
  const [draft, setDraft] = useState<AutomationEditorDraft | null>(null);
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
  const latestRef = useRef({ automations, currentAutomation, persistedSteps, cuesById });
  latestRef.current = { automations, currentAutomation, persistedSteps, cuesById };
  const hasPendingChangesRef = useRef(false);
  hasPendingChangesRef.current = hasPendingChanges;

  // Saves run one at a time, so a click on Save and the save on leaving cannot
  // race each other.
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const mutateDraft = useCallback((mutate: (draft: AutomationEditorDraft) => AutomationEditorDraft) => {
    setDraft((previous) => {
      const { currentAutomation: automation, persistedSteps: saved, cuesById: cues } = latestRef.current;
      // Editing around a cue that has not loaded would save without it.
      if (!automation || !hasEveryCue(automation.steps, cues)) return previous;
      const base = previous && previous.automationId === automation.id
        ? previous
        : { automationId: automation.id, name: automation.name, description: automation.description, steps: saved };
      return mutate(base);
    });
  }, []);

  const mutateSteps = useCallback((mutate: (steps: DraftStep[]) => DraftStep[]) => {
    mutateDraft((current) => ({ ...current, steps: mutate(current.steps) }));
    // What the last run did says nothing about the steps as they are now.
    const automationId = latestRef.current.currentAutomation?.id;
    if (automationId) clearAutomationRun(automationId);
  }, [clearAutomationRun, mutateDraft]);

  const saveDraft = useCallback(async (draftToSave: AutomationEditorDraft) => {
    const save = async () => {
      setIsPushingChanges(true);
      try {
        const automation = latestRef.current.automations.find((entry) => entry.id === draftToSave.automationId);
        const name = draftToSave.name.trim() || automation?.name || 'Untitled automation';
        const nameChanged = name !== automation?.name;
        const descriptionChanged = draftToSave.description !== automation?.description;
        const nextSteps = await savedSteps(draftToSave.steps, ensureCue);
        if (nameChanged || descriptionChanged) {
          await updateAutomationFields(draftToSave.automationId, {
            name: nameChanged ? name : undefined,
            description: descriptionChanged ? draftToSave.description : undefined,
          });
        }
        if (!automation || !sameSteps(nextSteps, automation.steps)) await setAutomationSteps(draftToSave.automationId, nextSteps);
        // An empty name falls back to the saved one, so the field goes back to it too.
        setDraft((current) => (current?.automationId === draftToSave.automationId && current.name === draftToSave.name ? { ...current, name } : current));
      } finally {
        setIsPushingChanges(false);
      }
    };
    const next = saveQueueRef.current.then(save, save);
    saveQueueRef.current = next.catch(() => undefined);
    await next;
  }, [ensureCue, setAutomationSteps, updateAutomationFields]);

  // Once everything is saved the draft has nothing left to say. A cue without
  // its target keeps it alive, so the cue stays on screen until it is finished.
  useEffect(() => {
    if (activeDraft && !isPushingChanges && !hasPendingChanges) setDraft(null);
  }, [activeDraft, hasPendingChanges, isPushingChanges]);

  // A step can also disappear from outside: undo, or deleting what its cue used.
  useEffect(() => {
    if (!selection || selection.kind === 'trigger') return;
    const step = findStep(steps, selection.stepId);
    const exists = selection.kind === 'step' ? step !== null
      : step?.kind === 'decision' && (selection.pathId === OTHERWISE || step.paths.some((path) => path.id === selection.pathId));
    if (!exists) setSelection(null);
  }, [selection, steps]);

  const savePendingDraft = useCallback(() => {
    const pending = draftRef.current;
    if (!pending || !hasPendingChangesRef.current) return;
    // Saving rejects when the automation no longer exists (#214). mutatePatch has
    // already reported the failure (#221), so absorb the rethrow here.
    void saveDraft(pending).catch(() => undefined);
  }, [saveDraft]);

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
    if (leaving) clearAutomationRun(leaving);
    setCurrentAutomationId(id);
    select(null);
  }, [clearAutomationRun, savePendingDraft, select, setCurrentAutomationId]);

  const addStep = useCallback((list: StepListRef, index: number, added: NewStep) => {
    const step: DraftStep = added.kind === 'cue' ? createCueStep<CueDraft>({ cueKind: added.cueKind, payload: emptyPayload(added.cueKind), failurePolicy: 'continue' })
      : added.kind === 'wait' ? createWaitStep(DEFAULT_WAIT_MS)
      : added.kind === 'parallel' ? createParallelStep<CueDraft>()
      : createDecisionStep<CueDraft>(FIRST_PATH);
    mutateSteps((current) => insertStep(current, list, index, step));
    setSelection({ kind: 'step', stepId: step.id });
    setEditingKey(step.kind === 'wait' ? stepKey(step.id) : null);
  }, [mutateSteps]);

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
    updateParallel(stepId, (step) => ({ ...step, branches: step.branches.filter((branch) => branch.id !== branchId) }));
  }, [updateParallel]);

  const addPath = useCallback((stepId: Id) => {
    const pathId = createId();
    updateDecision(stepId, (step) => ({ ...step, paths: [...step.paths, { id: pathId, when: nextPathCondition(step.paths), steps: [] }] }));
    setEditingKey(pathKey(stepId, pathId));
  }, [updateDecision]);

  // Back to the decision, where the paths that are left are listed.
  const removePath = useCallback((stepId: Id, pathId: Id) => {
    updateDecision(stepId, (step) => ({ ...step, paths: step.paths.filter((path) => path.id !== pathId) }));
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
    const pending = draftRef.current;
    if (pending && hasPendingChangesRef.current) await saveDraft(pending);
  }, [saveDraft]);

  const runCurrentAutomation = useCallback(async () => {
    const automation = latestRef.current.currentAutomation;
    if (!automation) return;
    await saveChanges();
    await runAutomation(automation.id);
  }, [runAutomation, saveChanges]);

  const deleteCurrentAutomation = useCallback(async () => {
    const automation = latestRef.current.currentAutomation;
    if (!automation) return;
    setDraft(null);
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
      pendingName,
      pendingDescription,
    },
    actions: {
      selectAutomation,
      select,
      editLabel: setEditingKey,
      addStep,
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
      runCurrentAutomation,
      deleteCurrentAutomation,
    },
  }), [
    addBranch, addPath, addStep, automations, currentAutomation, deleteCurrentAutomation, editingKey, hasPendingChanges, isPushingChanges,
    pendingDescription, pendingName, removeBranch, removePath, removeStep, reorderPaths, reorderSteps, run, runCurrentAutomation,
    saveChanges, select, selectAutomation, selection, steps, updateAutomationDescription, updateAutomationName, updateCue, updatePath, updateWait,
  ]);

  return <AutomationEditorScreenContextProvider value={value}>{children}</AutomationEditorScreenContextProvider>;
}

export { useAutomationEditorScreen };
