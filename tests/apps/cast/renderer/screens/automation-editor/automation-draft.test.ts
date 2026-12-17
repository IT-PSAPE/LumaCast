import { describe, expect, it, vi } from 'vitest';
import type { AutomationStep, Cue, CueKind, CuePayload } from '@lumacast/automation';
import {
  draftSteps,
  FIRST_PATH,
  nextPathCondition,
  sameSteps,
  savedSteps,
  type DraftPath,
  type DraftStep,
} from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-draft';

const cue = (id: string, kind: CueKind, payload: CuePayload): Cue => ({ id, kind, payload, failurePolicy: 'continue', createdAt: '', updatedAt: '' });

const overlay = cue('cue-overlay', 'overlay.activate', { overlayId: 'overlay-1' });
const clear = cue('cue-clear', 'overlay.clearAll', {});
const cuesById = new Map([overlay, clear].map((entry) => [entry.id, entry]));

const tree: AutomationStep[] = [
  { id: 'a', kind: 'cue', cueId: overlay.id },
  {
    id: 'parallel',
    kind: 'parallel',
    branches: [
      { id: 'branch-1', steps: [{ id: 'wait', kind: 'wait', durationMs: 500 }, { id: 'b', kind: 'cue', cueId: clear.id }] },
      { id: 'branch-2', steps: [] },
    ],
  },
  {
    id: 'decision',
    kind: 'decision',
    paths: [{ id: 'path', when: { kind: 'before', time: '11:00' }, steps: [{ id: 'c', kind: 'cue', cueId: overlay.id }] }],
    otherwise: [{ id: 'late', kind: 'wait', durationMs: 2000 }],
  },
];

// Resolves a cue the way the store does: the same kind and payload is the same cue.
function fakeEnsureCue() {
  const known = new Map<string, Cue>();
  return vi.fn(async (input: { kind: CueKind; payload: CuePayload }) => {
    const key = JSON.stringify([input.kind, input.payload]);
    if (!known.has(key)) known.set(key, cue(`cue-${known.size + 1}`, input.kind, input.payload));
    return known.get(key)!;
  });
}

describe('draftSteps and savedSteps', () => {
  it('round-trips a nested tree', async () => {
    const draft = draftSteps(tree, cuesById);
    const first = draft[0];
    expect(first).toMatchObject({ id: 'a', kind: 'cue', cueKind: 'overlay.activate', payload: { overlayId: 'overlay-1' }, failurePolicy: 'continue' });

    const ensureCue = vi.fn(async (input: { kind: CueKind }) => (input.kind === 'overlay.activate' ? overlay : clear));
    expect(await savedSteps(draft, ensureCue)).toEqual(tree);
  });

  it('leaves out a cue without its target and keeps the rest', async () => {
    const unfinished: DraftStep = { id: 'unfinished', kind: 'cue', cueKind: 'overlay.activate', payload: {}, failurePolicy: 'continue' };
    const draft: DraftStep[] = [
      { id: 'wait', kind: 'wait', durationMs: 1000 },
      { id: 'parallel', kind: 'parallel', branches: [{ id: 'branch', steps: [unfinished, { id: 'clear', kind: 'cue', cueKind: 'overlay.clearAll', payload: {}, failurePolicy: 'abort' }] }] },
    ];
    const ensureCue = fakeEnsureCue();

    const saved = await savedSteps(draft, ensureCue);

    expect(ensureCue).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([
      { id: 'wait', kind: 'wait', durationMs: 1000 },
      { id: 'parallel', kind: 'parallel', branches: [{ id: 'branch', steps: [{ id: 'clear', kind: 'cue', cueId: 'cue-1' }] }] },
    ]);
  });

  it('resolves identical cues to the same cue through ensureCue', async () => {
    const same = { cueKind: 'overlay.activate', payload: { overlayId: 'overlay-1' }, failurePolicy: 'continue' } as const;
    const ensureCue = fakeEnsureCue();

    const saved = await savedSteps([{ id: 'one', kind: 'cue', ...same }, { id: 'two', kind: 'cue', ...same }], ensureCue);

    expect(ensureCue).toHaveBeenCalledWith({ kind: 'overlay.activate', payload: { overlayId: 'overlay-1' }, failurePolicy: 'continue' });
    expect(saved).toEqual([{ id: 'one', kind: 'cue', cueId: 'cue-1' }, { id: 'two', kind: 'cue', cueId: 'cue-1' }]);
  });

  it('drops a cue the store no longer has when opening the saved steps', () => {
    const draft = draftSteps([{ id: 'gone', kind: 'cue', cueId: 'missing' }, { id: 'wait', kind: 'wait', durationMs: 1 }], cuesById);
    expect(draft.map((step) => step.id)).toEqual(['wait']);
  });
});

describe('sameSteps', () => {
  it('ignores the order of properties', () => {
    const left: DraftStep[] = [{ id: 'a', kind: 'cue', cueKind: 'stage.set', payload: { stageId: 's' }, failurePolicy: 'continue' }];
    const right = [{ failurePolicy: 'continue', payload: { stageId: 's' }, cueKind: 'stage.set', kind: 'cue', id: 'a' }] as DraftStep[];
    expect(sameSteps(left, right)).toBe(true);
  });

  it('tells a changed step from an unchanged one', () => {
    expect(sameSteps([{ id: 'a', kind: 'wait', durationMs: 1000 }], [{ id: 'a', kind: 'wait', durationMs: 2000 }])).toBe(false);
    expect(sameSteps([{ id: 'a', kind: 'wait', durationMs: 1000 }], [{ id: 'b', kind: 'wait', durationMs: 1000 }])).toBe(false);
  });
});

describe('nextPathCondition', () => {
  const path = (when: DraftPath['when']): DraftPath => ({ id: 'p', when, steps: [] });

  it('starts at the first path when there are none', () => {
    expect(nextPathCondition([])).toEqual(FIRST_PATH);
  });

  it('goes six hours on from the last path and stops at the end of the day', () => {
    expect(nextPathCondition([path({ kind: 'before', time: '11:00' })])).toEqual({ kind: 'before', time: '17:00' });
    expect(nextPathCondition([path({ kind: 'before', time: '17:00' })])).toEqual({ kind: 'before', time: '23:00' });
    expect(nextPathCondition([path({ kind: 'before', time: '23:00' })])).toEqual({ kind: 'before', time: '23:59' });
  });

  it('continues from where a between path ends', () => {
    expect(nextPathCondition([path({ kind: 'between', from: '08:00', to: '12:30' })])).toEqual({ kind: 'before', time: '18:30' });
  });
});
