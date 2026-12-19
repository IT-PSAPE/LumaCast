// @vitest-environment jsdom
import { type ReactNode, useReducer } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation, AutomationStep, Cue } from '@lumacast/automation';
import { OTHERWISE, ROOT_STEPS } from '@lumacast/automation';
import { AutomationEditorScreenProvider, useAutomationEditorScreen } from '../../../apps/cast/renderer/screens/automation-editor/screen-context';

const fixture = vi.hoisted(() => ({
  automations: [] as Automation[],
  cues: new Map<string, Cue>(),
  currentId: null as string | null,
  mode: 'automation-editor',
  refresh: () => {},
  run: null,
  updateFields: vi.fn(),
  setSteps: vi.fn(),
  ensureCue: vi.fn(),
  runAutomation: vi.fn(),
  clearRun: vi.fn(),
  deleteAutomation: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/features/automation', async () => ({
  ...await import('../../../apps/cast/renderer/features/automation/flow-layout'),
  useAutomation: () => {
    const [, refresh] = useReducer((n: number) => n + 1, 0);
    fixture.refresh = refresh;
    return {
      state: { automations: fixture.automations, currentAutomationId: fixture.currentId },
      actions: {
        setCurrentAutomationId: (id: string | null) => { fixture.currentId = id; refresh(); },
        updateAutomationFields: fixture.updateFields, setAutomationSteps: fixture.setSteps,
        ensureCue: fixture.ensureCue, runAutomation: fixture.runAutomation,
        clearAutomationRun: fixture.clearRun, deleteAutomation: fixture.deleteAutomation,
      },
    };
  },
  useAutomationRun: () => fixture.run,
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ cuesById: fixture.cues }) }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: fixture.mode } }) }));

const stamp = '2026-01-01T00:00:00Z';
function automation(id: string, steps: AutomationStep[] = []): Automation {
  return { id, name: id, description: '', steps, order: 0, scopeLevel: 'global', onScopeExit: 'none',
    loopEnabled: false, loopCount: null, createdAt: stamp, updatedAt: stamp };
}
const cue: Cue = { id: 'cue1', kind: 'overlay.activate', payload: { overlayId: 'overlay' }, failurePolicy: 'continue', createdAt: stamp, updatedAt: stamp };
function wrapper({ children }: { children: ReactNode }) {
  return <AutomationEditorScreenProvider>{children}</AutomationEditorScreenProvider>;
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.currentId = 'first';
  fixture.automations = [automation('first', [{ id: 'saved', kind: 'cue', cueId: cue.id }]), automation('second')];
  fixture.cues = new Map([[cue.id, cue]]);
  fixture.mode = 'automation-editor';
  fixture.run = null;
  fixture.updateFields.mockImplementation(async (id: string, fields: Partial<Automation>) => {
    fixture.automations = fixture.automations.map((a) => a.id === id ? { ...a, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) } : a);
    fixture.refresh();
  });
  fixture.setSteps.mockImplementation(async (id: string, steps: AutomationStep[]) => {
    fixture.automations = fixture.automations.map((a) => a.id === id ? { ...a, steps } : a);
    fixture.refresh();
  });
  fixture.ensureCue.mockImplementation(async (input: Pick<Cue, 'kind' | 'payload' | 'failurePolicy'>) => {
    const match = [...fixture.cues.values()].find((c) => c.kind === input.kind && JSON.stringify(c.payload) === JSON.stringify(input.payload) && c.failurePolicy === input.failurePolicy);
    if (match) return match;
    const created = { ...input, id: 'new-cue-' + fixture.cues.size, createdAt: stamp, updatedAt: stamp };
    fixture.cues.set(created.id, created);
    return created;
  });
  fixture.runAutomation.mockResolvedValue(undefined);
  fixture.deleteAutomation.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('automation editor draft lifecycle', () => {
  it('edits shared cues locally and saves the new cue and metadata before running', async () => {
    const { result } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => {
      result.current.actions.updateCue('saved', { payload: { overlayId: 'other' }, failurePolicy: 'abort' });
      result.current.actions.updateAutomationName('  Renamed  ');
      result.current.actions.updateAutomationDescription('description');
    });
    expect(result.current.state.hasPendingChanges).toBe(true);
    expect(fixture.cues.get(cue.id)).toEqual(cue);
    expect(fixture.automations[0].name).toBe('first');
    await act(async () => { await result.current.actions.runCurrentAutomation(); });
    expect(fixture.updateFields).toHaveBeenCalledWith('first', { name: 'Renamed', description: 'description' }, expect.objectContaining({ label: 'save automation' }));
    const batch = fixture.updateFields.mock.calls[0][2];
    expect(fixture.setSteps).toHaveBeenCalledWith('first', [{ id: 'saved', kind: 'cue', cueId: 'new-cue-1' }], batch);
    expect(fixture.ensureCue).toHaveBeenCalledWith(expect.anything(), batch);
    expect(fixture.runAutomation).toHaveBeenCalledWith('first');
    expect(result.current.state.hasPendingChanges).toBe(false);
    expect(result.current.state.pendingName).toBe('Renamed');
  });

  it('keeps incomplete cues in the draft and saves them after a target is chosen', async () => {
    const { result } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => result.current.actions.addStep(ROOT_STEPS, 1, { kind: 'cue', cueKind: 'video.arm' }));
    const selected = result.current.state.selection;
    expect(selected?.kind).toBe('step');
    if (selected?.kind !== 'step') throw new Error('Expected selected step');
    await act(async () => { await result.current.actions.saveChanges(); });
    expect(fixture.setSteps).not.toHaveBeenCalled();
    expect(result.current.state.hasPendingChanges).toBe(true);
    act(() => result.current.actions.updateCue(selected.stepId, { payload: { assetId: 'video' } }));
    await act(async () => { await result.current.actions.saveChanges(); });
    expect(fixture.setSteps).toHaveBeenCalledWith('first', [expect.objectContaining({ id: 'saved' }), expect.objectContaining({ id: selected.stepId, kind: 'cue' })], expect.objectContaining({ label: 'save automation' }));
    expect(result.current.state.hasPendingChanges).toBe(false);
  });

  it('edits nested branches and paths, normalizes waits, and reorders siblings', () => {
    const { result } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => result.current.actions.addStep(ROOT_STEPS, 1, { kind: 'parallel' }));
    const parallelId = result.current.state.selection?.kind === 'step' ? result.current.state.selection.stepId : '';
    let parallel = result.current.state.steps.find((s) => s.id === parallelId);
    if (parallel?.kind !== 'parallel') throw new Error('Expected parallel');
    const branchId = parallel.branches[0].id;
    act(() => {
      result.current.actions.addBranch(parallelId);
      result.current.actions.addStep({ kind: 'branch', stepId: parallelId, branchId }, 0, { kind: 'decision' });
    });
    const decisionId = result.current.state.selection?.kind === 'step' ? result.current.state.selection.stepId : '';
    const decision = () => {
      const p = result.current.state.steps.find((s) => s.id === parallelId);
      if (p?.kind !== 'parallel') throw new Error('Expected parallel');
      const d = p.branches[0].steps[0];
      if (d?.kind !== 'decision') throw new Error('Expected decision');
      return d;
    };
    const firstPath = decision().paths[0].id;
    act(() => result.current.actions.addPath(decisionId));
    const secondPath = decision().paths[1].id;
    expect(result.current.state.editingKey).toContain(secondPath);
    act(() => {
      result.current.actions.updatePath(decisionId, secondPath, { kind: 'between', from: '08:00', to: '09:00' });
      result.current.actions.reorderPaths(decisionId, [secondPath, firstPath]);
      result.current.actions.addStep({ kind: 'path', stepId: decisionId, pathId: OTHERWISE }, 0, { kind: 'wait' });
    });
    expect(decision().paths.map((p) => p.id)).toEqual([secondPath, firstPath]);
    expect(decision().paths[0].when.kind).toBe('between');
    const waitId = decision().otherwise[0].id;
    act(() => result.current.actions.updateWait(waitId, -10));
    expect(decision().otherwise[0]).toEqual({ id: waitId, kind: 'wait', durationMs: 0 });
    act(() => result.current.actions.removePath(decisionId, secondPath));
    expect(result.current.state.selection).toEqual({ kind: 'step', stepId: decisionId });
    act(() => {
      result.current.actions.removeBranch(parallelId, branchId);
      result.current.actions.reorderSteps(ROOT_STEPS, [parallelId, 'saved']);
      result.current.actions.removeStep('saved');
    });
    parallel = result.current.state.steps[0];
    expect(parallel?.kind).toBe('parallel');
    if (parallel?.kind === 'parallel') expect(parallel.branches).toHaveLength(2);
    expect(fixture.clearRun).toHaveBeenCalledWith('first');
  });

  it('saves on switching and leaving the editor, and clears stale selections', async () => {
    const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => {
      result.current.actions.select({ kind: 'step', stepId: 'saved' });
      result.current.actions.updateAutomationName('Changed');
    });
    await act(async () => { result.current.actions.selectAutomation('second'); });
    await waitFor(() => expect(fixture.automations[0].name).toBe('Changed'));
    expect(result.current.state.currentAutomation?.id).toBe('second');
    expect(result.current.state.selection).toBeNull();
    act(() => result.current.actions.updateAutomationDescription('Leaving'));
    fixture.mode = 'show';
    rerender();
    await waitFor(() => expect(fixture.automations[1].description).toBe('Leaving'));
    expect(fixture.clearRun).toHaveBeenCalledWith('second');
  });

  it('protects unloaded cues, handles missing automation and clears a removed selection', async () => {
    fixture.cues.clear();
    const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => {
      result.current.actions.updateAutomationName('Blocked');
      result.current.actions.addStep(ROOT_STEPS, 0, { kind: 'wait' });
    });
    expect(result.current.state.pendingName).toBe('first');
    expect(result.current.state.hasPendingChanges).toBe(false);
    fixture.cues.set(cue.id, cue);
    rerender();
    act(() => result.current.actions.select({ kind: 'step', stepId: 'saved' }));
    fixture.automations = [automation('first')];
    rerender();
    expect(result.current.state.selection).toBeNull();
    act(() => result.current.actions.selectAutomation(null));
    expect(result.current.state.currentAutomation).toBeNull();
    await act(async () => { await result.current.actions.runCurrentAutomation(); await result.current.actions.deleteCurrentAutomation(); });
    expect(fixture.runAutomation).not.toHaveBeenCalled();
    expect(fixture.deleteAutomation).not.toHaveBeenCalled();
  });

  it('retains a failed save for retry and does not run on failure', async () => {
    fixture.updateFields.mockRejectedValueOnce(new Error('gone'));
    const { result } = renderHook(useAutomationEditorScreen, { wrapper });
    act(() => result.current.actions.updateAutomationName('Retry'));
    await act(async () => { await expect(result.current.actions.runCurrentAutomation()).rejects.toThrow('gone'); });
    expect(fixture.runAutomation).not.toHaveBeenCalled();
    expect(result.current.state.hasPendingChanges).toBe(true);
    expect(result.current.state.isPushingChanges).toBe(false);
    await act(async () => { await result.current.actions.saveChanges(); });
    expect(result.current.state.pendingName).toBe('Retry');
    expect(result.current.state.hasPendingChanges).toBe(false);
    await act(async () => { await result.current.actions.deleteCurrentAutomation(); });
    expect(fixture.deleteAutomation).toHaveBeenCalledWith('first');
  });
});

it('clears an open path when it disappears and reselects the current automation without saving', () => {
  const decision: AutomationStep = { id: 'decision', kind: 'decision', paths: [
    { id: 'path', when: { kind: 'before', time: '11:00' }, steps: [] },
  ], otherwise: [] };
  fixture.automations = [automation('first', [decision])];
  const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.select({ kind: 'path', stepId: 'decision', pathId: 'path' }));
  fixture.automations = [automation('first', [{ ...decision, paths: [] }])];
  rerender();
  expect(result.current.state.selection).toBeNull();
  act(() => {
    result.current.actions.select({ kind: 'trigger' });
    result.current.actions.selectAutomation('first');
  });
  expect(result.current.state.selection).toBeNull();
  expect(fixture.updateFields).not.toHaveBeenCalled();
  expect(fixture.clearRun).not.toHaveBeenCalled();
});

it('restores the saved name when an empty name is saved', async () => {
  const { result } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.updateAutomationName('  '));
  await act(async () => { await result.current.actions.saveChanges(); });
  expect(result.current.state.pendingName).toBe('first');
  expect(result.current.state.hasPendingChanges).toBe(false);
  expect(fixture.updateFields).not.toHaveBeenCalled();
});

it('retains the draft when saving on leaving fails', async () => {
  const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.updateAutomationName('Unsaved'));
  fixture.updateFields.mockRejectedValueOnce(new Error('Automation removed'));
  fixture.mode = 'show';
  rerender();
  await waitFor(() => expect(fixture.updateFields).toHaveBeenCalled());
  await waitFor(() => expect(result.current.state.isPushingChanges).toBe(false));
  expect(result.current.state.pendingName).toBe('Unsaved');
  expect(result.current.state.hasPendingChanges).toBe(true);
});

it('undoes and redoes draft edits, clears redo on a new edit, and duplicates nested steps with fresh IDs', () => {
  const { result } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.addStep(ROOT_STEPS, 1, { kind: 'decision' }));
  const decision = result.current.state.steps[1];
  if (decision.kind !== 'decision') throw new Error('Expected decision');
  act(() => result.current.actions.addStep({ kind: 'path', stepId: decision.id, pathId: decision.paths[0].id }, 0, { kind: 'wait' }));
  act(() => result.current.actions.duplicateStep(decision.id));
  const copy = result.current.state.steps[2];
  if (copy.kind !== 'decision') throw new Error('Expected copied decision');
  expect(copy.id).not.toBe(decision.id);
  expect(copy.paths[0].id).not.toBe(decision.paths[0].id);
  expect(copy.paths[0].steps[0].id).not.toBe((result.current.state.steps[1] as typeof decision).paths[0].steps[0].id);
  act(() => result.current.actions.undoDraft());
  expect(result.current.state.steps).toHaveLength(2);
  expect(result.current.state.canRedoDraft).toBe(true);
  act(() => result.current.actions.redoDraft());
  expect(result.current.state.steps[2].id).toBe(copy.id);
  act(() => result.current.actions.undoDraft());
  act(() => result.current.actions.updateAutomationName('Another name'));
  expect(result.current.state.canRedoDraft).toBe(false);
});

it('keeps redo available at the saved baseline and protects drafts during a run', () => {
  const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.updateAutomationName('Draft'));
  act(() => result.current.actions.undoDraft());
  expect(result.current.state.hasPendingChanges).toBe(false);
  expect(result.current.state.canRedoDraft).toBe(true);
  act(() => result.current.actions.redoDraft());
  fixture.run = { outcome: null } as never;
  rerender();
  act(() => {
    result.current.actions.updateAutomationName('Blocked');
    result.current.actions.addStep(ROOT_STEPS, 0, { kind: 'wait' });
    result.current.actions.undoDraft();
  });
  expect(result.current.state.pendingName).toBe('Draft');
  expect(result.current.state.steps).toHaveLength(1);
});

it('saves when another surface switches the current automation', async () => {
  const { result, rerender } = renderHook(useAutomationEditorScreen, { wrapper });
  act(() => result.current.actions.updateAutomationName('External switch'));
  fixture.currentId = 'second';
  rerender();
  await waitFor(() => expect(fixture.automations[0].name).toBe('External switch'));
  expect(result.current.state.currentAutomation?.id).toBe('second');
  expect(fixture.updateFields).toHaveBeenCalledTimes(1);
});
