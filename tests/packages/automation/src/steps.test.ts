import { describe, expect, it } from 'vitest';
import type { AutomationStep } from '../../../../packages/automation/src/model';
import {
  MAX_WAIT_MS,
  OTHERWISE,
  ROOT_STEPS,
  childLists,
  copySteps,
  countSteps,
  createCueStep,
  createDecisionStep,
  createParallelStep,
  createWaitStep,
  cueIdsInSteps,
  findStep,
  insertStep,
  locateStep,
  mapSteps,
  normalizeWaitMs,
  removeCueFromSteps,
  removeStep,
  stepsFromLegacyCues,
  updateStep,
  updateStepList,
  walkSteps,
} from '../../../../packages/automation/src/steps';

// Reading order: c1, p1, w1, c2, d1, c3, c4.
function tree(): AutomationStep[] {
  return [
    { id: 'c1', kind: 'cue', cueId: 'cue-a' },
    {
      id: 'p1',
      kind: 'parallel',
      branches: [
        { id: 'b1', steps: [{ id: 'w1', kind: 'wait', durationMs: 100 }, { id: 'c2', kind: 'cue', cueId: 'cue-b' }] },
        { id: 'b2', steps: [] },
      ],
    },
    {
      id: 'd1',
      kind: 'decision',
      paths: [{ id: 'x1', when: { kind: 'before', time: '11:00' }, steps: [{ id: 'c3', kind: 'cue', cueId: 'cue-a' }] }],
      otherwise: [{ id: 'c4', kind: 'cue', cueId: 'cue-c' }],
    },
  ];
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function ids(steps: readonly AutomationStep[]): string[] {
  const found: string[] = [];
  walkSteps(steps, (step) => found.push(step.id));
  return found;
}

describe('creating steps', () => {
  it('normalizes a wait to a whole number between zero and the timer limit', () => {
    expect(normalizeWaitMs(-5)).toBe(0);
    expect(normalizeWaitMs(Number.NaN)).toBe(0);
    expect(normalizeWaitMs(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeWaitMs(1.6)).toBe(2);
    expect(normalizeWaitMs(MAX_WAIT_MS + 1)).toBe(MAX_WAIT_MS);
    expect(createWaitStep(-1)).toMatchObject({ kind: 'wait', durationMs: 0 });
  });

  it('creates a cue, a parallel with two empty branches, and a decision with one empty path', () => {
    expect(createCueStep({ cueId: 'cue-a' })).toMatchObject({ kind: 'cue', cueId: 'cue-a' });
    const parallel = createParallelStep();
    expect(parallel.branches).toHaveLength(2);
    expect(parallel.branches.every((branch) => branch.steps.length === 0)).toBe(true);
    expect(new Set(parallel.branches.map((branch) => branch.id)).size).toBe(2);
    const decision = createDecisionStep({ kind: 'at', time: '10:00' });
    expect(decision.paths).toHaveLength(1);
    expect(decision.paths[0]).toMatchObject({ when: { kind: 'at', time: '10:00' }, steps: [] });
    expect(decision.otherwise).toEqual([]);
  });
});

describe('reading the tree', () => {
  it('walks parents before children in reading order, Otherwise last', () => {
    expect(ids(tree())).toEqual(['c1', 'p1', 'w1', 'c2', 'd1', 'c3', 'c4']);
    expect(countSteps(tree())).toBe(7);
  });

  it('lists the child lists of a step', () => {
    const [, parallel, decision] = tree();
    expect(childLists(parallel).map((list) => list.ref)).toEqual([
      { kind: 'branch', stepId: 'p1', branchId: 'b1' },
      { kind: 'branch', stepId: 'p1', branchId: 'b2' },
    ]);
    expect(childLists(decision).map((list) => list.ref)).toEqual([
      { kind: 'path', stepId: 'd1', pathId: 'x1' },
      { kind: 'path', stepId: 'd1', pathId: OTHERWISE },
    ]);
    expect(childLists(tree()[0])).toEqual([]);
  });

  it('finds a step at any depth, or null', () => {
    expect(findStep(tree(), 'c4')).toMatchObject({ cueId: 'cue-c' });
    expect(findStep(tree(), 'missing')).toBeNull();
  });

  it('lists each cue id once, in reading order', () => {
    expect(cueIdsInSteps(tree())).toEqual(['cue-a', 'cue-b', 'cue-c']);
  });
});

describe('locateStep', () => {
  it('finds the list and place of a step at every level', () => {
    expect(locateStep(tree(), 'p1')).toEqual({ list: ROOT_STEPS, index: 1, length: 3 });
    expect(locateStep(tree(), 'c2')).toEqual({ list: { kind: 'branch', stepId: 'p1', branchId: 'b1' }, index: 1, length: 2 });
    expect(locateStep(tree(), 'c3')).toEqual({ list: { kind: 'path', stepId: 'd1', pathId: 'x1' }, index: 0, length: 1 });
    expect(locateStep(tree(), 'c4')).toEqual({ list: { kind: 'path', stepId: 'd1', pathId: OTHERWISE }, index: 0, length: 1 });
  });

  it('is null for a step that is not there', () => {
    expect(locateStep(tree(), 'gone')).toBeNull();
  });
});

describe('changing the tree', () => {
  it('leaves its input alone', () => {
    const original = deepFreeze(tree());
    const snapshot = JSON.stringify(original);
    const added = createCueStep({ cueId: 'cue-new' });
    insertStep(original, { kind: 'branch', stepId: 'p1', branchId: 'b2' }, 0, added);
    insertStep(original, { kind: 'path', stepId: 'd1', pathId: OTHERWISE }, 1, added);
    updateStep(original, 'w1', (step) => ({ ...step, durationMs: 5 }) as AutomationStep);
    removeStep(original, 'c2');
    removeCueFromSteps(original, 'cue-a');
    copySteps(original);
    mapSteps(original, (step) => step);
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it('inserts into the root, a branch, a path and Otherwise at the given index', () => {
    const added = createCueStep({ cueId: 'cue-new' });
    expect(ids(insertStep(tree(), ROOT_STEPS, 1, added))).toEqual(['c1', added.id, 'p1', 'w1', 'c2', 'd1', 'c3', 'c4']);
    expect(ids(insertStep(tree(), { kind: 'branch', stepId: 'p1', branchId: 'b2' }, 0, added))).toEqual(['c1', 'p1', 'w1', 'c2', added.id, 'd1', 'c3', 'c4']);
    expect(ids(insertStep(tree(), { kind: 'branch', stepId: 'p1', branchId: 'b1' }, 1, added))).toEqual(['c1', 'p1', 'w1', added.id, 'c2', 'd1', 'c3', 'c4']);
    expect(ids(insertStep(tree(), { kind: 'path', stepId: 'd1', pathId: 'x1' }, 1, added))).toEqual(['c1', 'p1', 'w1', 'c2', 'd1', 'c3', added.id, 'c4']);
    expect(ids(insertStep(tree(), { kind: 'path', stepId: 'd1', pathId: OTHERWISE }, 0, added))).toEqual(['c1', 'p1', 'w1', 'c2', 'd1', 'c3', added.id, 'c4']);
  });

  it.each([
    ['an unknown step', { kind: 'branch', stepId: 'nope', branchId: 'b1' }],
    ['an unknown branch', { kind: 'branch', stepId: 'p1', branchId: 'nope' }],
    ['an unknown path', { kind: 'path', stepId: 'd1', pathId: 'nope' }],
    ['a branch address on a decision', { kind: 'branch', stepId: 'd1', branchId: 'b1' }],
    ['a path address on a parallel', { kind: 'path', stepId: 'p1', pathId: OTHERWISE }],
  ] as const)('changes nothing for %s', (_label, ref) => {
    const result = insertStep(tree(), ref, 0, createCueStep({ cueId: 'cue-new' }));
    expect(result).toEqual(tree());
  });

  it('updateStepList edits only the addressed list', () => {
    const result = updateStepList(tree(), { kind: 'branch', stepId: 'p1', branchId: 'b1' }, (list) => list.slice(1));
    expect(ids(result)).toEqual(['c1', 'p1', 'c2', 'd1', 'c3', 'c4']);
  });

  it('updates and removes a nested step by id; an unknown id changes nothing', () => {
    const updated = updateStep(tree(), 'w1', (step) => ({ ...step, durationMs: 250 }) as AutomationStep);
    expect(findStep(updated, 'w1')).toMatchObject({ durationMs: 250 });
    expect(updateStep(tree(), 'nope', (step) => ({ ...step, id: 'x' }))).toEqual(tree());
    expect(ids(removeStep(tree(), 'c2'))).toEqual(['c1', 'p1', 'w1', 'd1', 'c3', 'c4']);
    expect(ids(removeStep(tree(), 'p1'))).toEqual(['c1', 'd1', 'c3', 'c4']);
    expect(removeStep(tree(), 'nope')).toEqual(tree());
  });

  it('mapSteps can replace a step with several, or drop it', () => {
    const doubled = mapSteps(tree(), (step) => (step.id === 'w1' ? [step, { ...step, id: 'w1b' }] : step));
    expect(ids(doubled)).toEqual(['c1', 'p1', 'w1', 'w1b', 'c2', 'd1', 'c3', 'c4']);
  });

  it('removing a cue drops every step that uses it, and returns the same array when none do', () => {
    expect(ids(removeCueFromSteps(tree(), 'cue-a'))).toEqual(['p1', 'w1', 'c2', 'd1', 'c4']);
    const original = tree();
    expect(removeCueFromSteps(original, 'cue-unused')).toBe(original);
  });

  it('copies with fresh ids throughout and keeps everything else', () => {
    const original = tree();
    const copy = copySteps(original);
    const originalIds = new Set(ids(original));
    expect(ids(copy).some((id) => originalIds.has(id))).toBe(false);
    expect(new Set(ids(copy)).size).toBe(7);
    const [, parallel, decision] = copy;
    if (parallel.kind !== 'parallel' || decision.kind !== 'decision') throw new Error('shape changed');
    expect(parallel.branches.map((branch) => branch.id).some((id) => ['b1', 'b2'].includes(id))).toBe(false);
    expect(decision.paths[0].id).not.toBe('x1');
    expect(decision.paths[0].when).toEqual({ kind: 'before', time: '11:00' });
    expect(cueIdsInSteps(copy)).toEqual(['cue-a', 'cue-b', 'cue-c']);
  });
});

describe('stepsFromLegacyCues', () => {
  it('puts a delay before in front of the cue and a delay after behind it, and drops zero delays', () => {
    const steps = stepsFromLegacyCues([
      { cueId: 'a', delayBeforeMs: 100, delayAfterMs: 0 },
      { cueId: 'b', delayBeforeMs: 0, delayAfterMs: 50 },
      { cueId: 'c', delayBeforeMs: 0, delayAfterMs: 0 },
    ]);
    expect(steps.map((step) => (step.kind === 'wait' ? `wait ${step.durationMs}` : step.kind === 'cue' ? step.cueId : step.kind))).toEqual(['wait 100', 'a', 'b', 'wait 50', 'c']);
    expect(new Set(steps.map((step) => step.id)).size).toBe(5);
  });

  it('yields no steps for no rows', () => {
    expect(stepsFromLegacyCues([])).toEqual([]);
  });
});
