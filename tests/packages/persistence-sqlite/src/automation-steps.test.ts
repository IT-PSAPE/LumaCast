// Automation step trees in the repository (ADR-0149): validation on write, cue
// deletion deep inside a branch, and undo of that deletion.
import { describe, expect, it } from 'vitest';
import { invertPatch } from '@lumacast/protocol';
import type { AutomationStepInput } from '@lumacast/protocol';
import type { AutomationStep } from '@lumacast/automation';
import { createTestRepository } from '../../../../packages/persistence-sqlite/src/test-support';
import type { CastRepository } from '../../../../packages/persistence-sqlite/src/store';
import { stripStepIds } from './automation-fixtures';

function withRepo(run: (repo: CastRepository) => void): void {
  const target = createTestRepository({ seed: false });
  try {
    run(target.repository);
  } finally {
    target.close();
    target.cleanup();
  }
}

function createCue(repo: CastRepository): string {
  return repo.createCue({ kind: 'overlay.clearAll', payload: {} }).upserts.cues![0]!.id;
}

/** cue-a, then a decision whose path holds a parallel; cueB sits in a branch and in otherwise. */
function nestedSteps(cueA: string, cueB: string): AutomationStepInput[] {
  return [
    { kind: 'cue', cueId: cueA },
    {
      kind: 'decision',
      paths: [{
        when: { kind: 'before', time: '12:00' },
        steps: [{
          kind: 'parallel',
          branches: [
            { steps: [{ kind: 'cue', cueId: cueB }, { kind: 'wait', durationMs: 300 }] },
            { steps: [{ kind: 'cue', cueId: cueA }] },
          ],
        }],
      }],
      otherwise: [{ kind: 'cue', cueId: cueB }],
    },
  ];
}

describe('automation steps in the repository', () => {
  it('fills in ids, keeps them stable across reads, and stores the tree as given', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const cueB = createCue(repo);
      const patch = repo.createAutomation({ name: 'Nested', steps: nestedSteps(cueA, cueB) });
      const created = patch.upserts.automations![0]!;

      const ids: string[] = [];
      const collect = (steps: readonly AutomationStep[]): void => {
        for (const step of steps) {
          ids.push(step.id);
          if (step.kind === 'parallel') step.branches.forEach((branch) => { ids.push(branch.id); collect(branch.steps); });
          if (step.kind === 'decision') { step.paths.forEach((path) => { ids.push(path.id); collect(path.steps); }); collect(step.otherwise); }
        }
      };
      collect(created.steps);
      expect(ids.every((id) => id.length > 0)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stripStepIds(created.steps)).toEqual(stripStepIds(nestedSteps(cueA, cueB) as AutomationStep[]));
      expect(repo.getSnapshot().automations[0]!.steps).toEqual(created.steps);
    });
  });

  it('rejects a step that names a missing cue, on create and on update', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      expect(() => repo.createAutomation({ name: 'Bad', steps: [{ kind: 'cue', cueId: 'no-such-cue' }] })).toThrow(/Cue not found: no-such-cue/);
      const id = repo.createAutomation({ name: 'Fine', steps: [{ kind: 'cue', cueId: cueA }] }).upserts.automations![0]!.id;
      expect(() => repo.updateAutomation({
        id,
        steps: [{ kind: 'parallel', branches: [{ steps: [] }, { steps: [{ kind: 'cue', cueId: 'gone' }] }] }],
      })).toThrow(/Cue not found: gone/);
      expect(repo.getSnapshot().automations.find((automation) => automation.id === id)!.steps).toHaveLength(1);
    });
  });

  it('rejects duplicate step ids', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      expect(() => repo.createAutomation({
        name: 'Dup',
        steps: [{ id: 'same', kind: 'cue', cueId: cueA }, { id: 'same', kind: 'wait', durationMs: 10 }],
      })).toThrow(/Duplicate step id: same/);
      expect(repo.getSnapshot().automations).toEqual([]);
    });
  });

  it('keeps the steps when an update leaves them out', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const id = repo.createAutomation({ name: 'Keep', steps: [{ kind: 'cue', cueId: cueA }] }).upserts.automations![0]!.id;
      const patch = repo.updateAutomation({ id, name: 'Renamed' });
      expect(patch.upserts.automations![0]!.steps).toHaveLength(1);
    });
  });

  it('removes a cue used deep inside a branch from every automation, in the returned patch too', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const cueB = createCue(repo);
      const nested = repo.createAutomation({ name: 'Nested', steps: nestedSteps(cueA, cueB) }).upserts.automations![0]!.id;
      const other = repo.createAutomation({ name: 'Other', steps: [{ kind: 'cue', cueId: cueA }] }).upserts.automations![0]!.id;

      const patch = repo.deleteCue(cueB);

      expect(patch.deletes.cues).toEqual([cueB]);
      expect(patch.upserts.automations?.map((automation) => automation.id)).toEqual([nested]);
      const expected = [
        { kind: 'cue', cueId: cueA },
        {
          kind: 'decision',
          paths: [{
            when: { kind: 'before', time: '12:00' },
            steps: [{
              kind: 'parallel',
              branches: [{ steps: [{ kind: 'wait', durationMs: 300 }] }, { steps: [{ kind: 'cue', cueId: cueA }] }],
            }],
          }],
          otherwise: [],
        },
      ];
      expect(stripStepIds(patch.upserts.automations![0]!.steps)).toEqual(expected);
      const snapshot = repo.getSnapshot();
      expect(stripStepIds(snapshot.automations.find((automation) => automation.id === nested)!.steps)).toEqual(expected);
      expect(snapshot.automations.find((automation) => automation.id === other)!.steps).toHaveLength(1);
    });
  });

  it('keeps an automation whose last cue was deleted, with an empty step list', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const id = repo.createAutomation({ name: 'Solo', steps: [{ kind: 'cue', cueId: cueA }] }).upserts.automations![0]!.id;
      repo.deleteCue(cueA);
      expect(repo.getSnapshot().automations.find((automation) => automation.id === id)!.steps).toEqual([]);
    });
  });

  it('undoes a cue deletion by applying the inverse patch, restoring the exact tree and ids', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const cueB = createCue(repo);
      repo.createAutomation({ name: 'Nested', steps: nestedSteps(cueA, cueB) });
      repo.createTriggerBinding({ triggerType: 'slide.take', sourceId: 'KeyB', targetType: 'cue', targetId: cueB, config: {} });

      const before = repo.getSnapshot();
      const patch = repo.deleteCue(cueB);
      expect(repo.getSnapshot()).not.toEqual(before);

      repo.applyPatch(invertPatch(before, patch));

      expect(repo.getSnapshot()).toEqual(before);
    });
  });

  it('undoes a cue deletion by restoring the earlier snapshot', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const cueB = createCue(repo);
      repo.createAutomation({ name: 'Nested', steps: nestedSteps(cueA, cueB) });
      const before = repo.getSnapshot();

      repo.deleteCue(cueB);
      repo.restoreFromSnapshot(before);

      expect(repo.getSnapshot()).toEqual(before);
    });
  });

  it('refreshes the automations that use a cue when the cue is updated', () => {
    withRepo((repo) => {
      const cueA = createCue(repo);
      const cueB = createCue(repo);
      const nested = repo.createAutomation({ name: 'Nested', steps: nestedSteps(cueA, cueB) }).upserts.automations![0]!.id;
      repo.createAutomation({ name: 'Unrelated', steps: [{ kind: 'cue', cueId: cueA }] });

      const patch = repo.updateCue({ id: cueB, payload: {} });

      expect(patch.upserts.automations?.map((automation) => automation.id)).toEqual([nested]);
    });
  });
});
