// Pure operations on an Automation's step tree (ADR-0149). Every function
// returns new lists along the changed branch and leaves its input alone.
import { createId } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { AutomationStep, CueRef, CueStep, DecisionStep, ParallelStep, TimeCondition, WaitStep } from './model';

/** The longest wait a timer can hold; anything longer would fire at once. */
export const MAX_WAIT_MS = 2_147_483_647;
export const MIN_PARALLEL_BRANCHES = 2;
export const MIN_DECISION_PATHS = 1;
/** How many lists may sit inside each other. Far more than a canvas can show, and few enough to walk safely. */
export const MAX_STEP_DEPTH = 32;
/** Names a Decision's last path wherever a path id is expected. */
export const OTHERWISE = 'otherwise';

/** Addresses one list of steps: the automation itself, a branch, or a path. */
export type StepListRef =
  | { kind: 'root' }
  | { kind: 'branch'; stepId: Id; branchId: Id }
  | { kind: 'path'; stepId: Id; pathId: Id | typeof OTHERWISE };

export const ROOT_STEPS: StepListRef = { kind: 'root' };

export function createCueStep<C extends object = CueRef>(cue: C): CueStep<C> {
  return { id: createId(), kind: 'cue', ...cue };
}

export function createWaitStep(durationMs: number): WaitStep {
  return { id: createId(), kind: 'wait', durationMs: normalizeWaitMs(durationMs) };
}

export function createParallelStep<C = CueRef>(): ParallelStep<C> {
  return { id: createId(), kind: 'parallel', branches: Array.from({ length: MIN_PARALLEL_BRANCHES }, () => ({ id: createId(), steps: [] })) };
}

export function createDecisionStep<C = CueRef>(when: TimeCondition): DecisionStep<C> {
  return { id: createId(), kind: 'decision', paths: [{ id: createId(), when, steps: [] }], otherwise: [] };
}

export function normalizeWaitMs(ms: number): number {
  return Number.isFinite(ms) ? Math.min(MAX_WAIT_MS, Math.max(0, Math.round(ms))) : 0;
}

/** Every list directly inside a step, in reading order. */
export function childLists<C>(step: AutomationStep<C>): { ref: StepListRef; steps: AutomationStep<C>[] }[] {
  if (step.kind === 'parallel') return step.branches.map((branch) => ({ ref: { kind: 'branch', stepId: step.id, branchId: branch.id }, steps: branch.steps }));
  if (step.kind === 'decision') {
    return [
      ...step.paths.map((path) => ({ ref: { kind: 'path', stepId: step.id, pathId: path.id } as StepListRef, steps: path.steps })),
      { ref: { kind: 'path', stepId: step.id, pathId: OTHERWISE }, steps: step.otherwise },
    ];
  }
  return [];
}

/** Visit every step, parents before children, in reading order. */
export function walkSteps<C>(steps: readonly AutomationStep<C>[], visit: (step: AutomationStep<C>) => void): void {
  for (const step of steps) {
    visit(step);
    for (const list of childLists(step)) walkSteps(list.steps, visit);
  }
}

export function countSteps<C>(steps: readonly AutomationStep<C>[]): number {
  let count = 0;
  walkSteps(steps, () => { count += 1; });
  return count;
}

export function findStep<C>(steps: readonly AutomationStep<C>[], id: Id): AutomationStep<C> | null {
  let found: AutomationStep<C> | null = null;
  walkSteps(steps, (step) => { if (step.id === id) found = step; });
  return found;
}

/** The list a step is in, and where in it. */
export function locateStep<C>(steps: readonly AutomationStep<C>[], id: Id, list: StepListRef = ROOT_STEPS): { list: StepListRef; index: number; length: number } | null {
  const index = steps.findIndex((step) => step.id === id);
  if (index >= 0) return { list, index, length: steps.length };
  for (const step of steps) {
    for (const child of childLists(step)) {
      const found = locateStep(child.steps, id, child.ref);
      if (found) return found;
    }
  }
  return null;
}

/** Ids of every cue the steps use, each once, in reading order. */
export function cueIdsInSteps(steps: readonly AutomationStep[]): Id[] {
  const ids = new Set<Id>();
  walkSteps(steps, (step) => { if (step.kind === 'cue') ids.add(step.cueId); });
  return [...ids];
}

/** Rebuild the tree bottom-up. Returning null drops the step; returning several replaces it. */
export function mapSteps<C, D = C>(
  steps: readonly AutomationStep<C>[],
  map: (step: AutomationStep<D> | CueStep<C>) => AutomationStep<D> | AutomationStep<D>[] | null,
): AutomationStep<D>[] {
  return steps.flatMap((step) => {
    let next: AutomationStep<D> | CueStep<C>;
    if (step.kind === 'parallel') next = { ...step, branches: step.branches.map((branch) => ({ ...branch, steps: mapSteps(branch.steps, map) })) };
    else if (step.kind === 'decision') next = { ...step, paths: step.paths.map((path) => ({ ...path, steps: mapSteps(path.steps, map) })), otherwise: mapSteps(step.otherwise, map) };
    else next = step;
    return map(next) ?? [];
  });
}

export function updateStep<C>(steps: readonly AutomationStep<C>[], id: Id, update: (step: AutomationStep<C>) => AutomationStep<C>): AutomationStep<C>[] {
  return mapSteps<C>(steps, (step) => (step.id === id ? update(step) : step));
}

export function removeStep<C>(steps: readonly AutomationStep<C>[], id: Id): AutomationStep<C>[] {
  return mapSteps<C>(steps, (step) => (step.id === id ? null : step));
}

/** Replace the list `ref` points at. An address that no longer exists changes nothing. */
export function updateStepList<C>(
  steps: readonly AutomationStep<C>[],
  ref: StepListRef,
  update: (list: AutomationStep<C>[]) => AutomationStep<C>[],
): AutomationStep<C>[] {
  if (ref.kind === 'root') return update([...steps]);
  return updateStep(steps, ref.stepId, (step) => {
    if (ref.kind === 'branch' && step.kind === 'parallel') {
      return { ...step, branches: step.branches.map((branch) => (branch.id === ref.branchId ? { ...branch, steps: update(branch.steps) } : branch)) };
    }
    if (ref.kind === 'path' && step.kind === 'decision') {
      if (ref.pathId === OTHERWISE) return { ...step, otherwise: update(step.otherwise) };
      return { ...step, paths: step.paths.map((path) => (path.id === ref.pathId ? { ...path, steps: update(path.steps) } : path)) };
    }
    return step;
  });
}

export function insertStep<C>(steps: readonly AutomationStep<C>[], ref: StepListRef, index: number, step: AutomationStep<C>): AutomationStep<C>[] {
  return updateStepList(steps, ref, (list) => [...list.slice(0, index), step, ...list.slice(index)]);
}

/** A deleted cue takes its steps with it. Returns the same array when nothing used it. */
export function removeCueFromSteps(steps: AutomationStep[], cueId: Id): AutomationStep[] {
  if (!cueIdsInSteps(steps).includes(cueId)) return steps;
  return mapSteps(steps, (step) => (step.kind === 'cue' && step.cueId === cueId ? null : step));
}

/** A copy with fresh ids throughout, for duplicating an automation. */
export function copySteps<C>(steps: readonly AutomationStep<C>[]): AutomationStep<C>[] {
  return mapSteps<C>(steps, (step) => {
    if (step.kind === 'parallel') return { ...step, id: createId(), branches: step.branches.map((branch) => ({ ...branch, id: createId() })) };
    if (step.kind === 'decision') return { ...step, id: createId(), paths: step.paths.map((path) => ({ ...path, id: createId() })) };
    return { ...step, id: createId() };
  });
}

/** One cue of an automation saved before ADR-0149, when every cue carried its own delays. */
export interface LegacyCueRow {
  cueId: Id;
  delayBeforeMs: number;
  delayAfterMs: number;
}

/** Turn old cue rows, already in order, into steps that play the same cues at the same times. */
export function stepsFromLegacyCues(rows: readonly LegacyCueRow[]): AutomationStep[] {
  const wait = (ms: number): AutomationStep[] => (normalizeWaitMs(ms) > 0 ? [createWaitStep(ms)] : []);
  return rows.flatMap((row) => [...wait(row.delayBeforeMs), createCueStep({ cueId: row.cueId }), ...wait(row.delayAfterMs)]);
}
