import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation, AutomationStep, Cue } from '@lumacast/automation';
import { pathKey, stepKey } from '../../../../../../apps/cast/renderer/features/automation/flow-layout';
import { AutomationEditorScreenProvider, useAutomationEditorScreen } from '../../../../../../apps/cast/renderer/screens/automation-editor/screen-context';

const mocks = vi.hoisted(() => ({
  automations: [] as Automation[],
  currentId: null as string | null,
  cuesById: new Map<string, Cue>(),
  mode: 'automation-editor',
  run: null as unknown,
  setCurrentAutomationId: vi.fn(),
  updateAutomationFields: vi.fn(),
  deleteAutomation: vi.fn(),
  setAutomationSteps: vi.fn(),
  ensureCue: vi.fn(),
  runAutomation: vi.fn(),
  clearAutomationRun: vi.fn(),
}));

vi.mock('@renderer/features/automation', async () => ({
  ...await import('@renderer/features/automation/flow-layout'),
  ...await import('@renderer/features/automation/cue-icons'),
  useAutomation: () => ({
    state: { automations: mocks.automations, currentAutomationId: mocks.currentId },
    actions: {
      setCurrentAutomationId: mocks.setCurrentAutomationId,
      updateAutomationFields: mocks.updateAutomationFields,
      deleteAutomation: mocks.deleteAutomation,
      setAutomationSteps: mocks.setAutomationSteps,
      ensureCue: mocks.ensureCue,
      runAutomation: mocks.runAutomation,
      clearAutomationRun: mocks.clearAutomationRun,
    },
  }),
  useAutomationRun: () => mocks.run,
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ cuesById: mocks.cuesById }) }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: mocks.mode } }) }));

const automation = (id: string, steps: AutomationStep[] = []): Automation => ({
  id, name: id, description: '', order: 0, scopeLevel: 'global', onScopeExit: 'none', loopEnabled: false, loopCount: null, steps, createdAt: '', updatedAt: '',
});

function wrapper({ children }: { children: ReactNode }) {
  return <AutomationEditorScreenProvider>{children}</AutomationEditorScreenProvider>;
}

function setup(...open: Automation[]) {
  mocks.automations = open;
  mocks.currentId = open[0].id;
  const view = renderHook(() => useAutomationEditorScreen(), { wrapper });
  // The store is outside the provider: a change there shows up on the next render.
  const store = (change: (automations: Automation[]) => Automation[]) => {
    mocks.automations = change(mocks.automations);
    view.rerender();
  };
  return { ...view, store, screen: () => view.result.current };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = 'automation-editor';
  mocks.run = null;
  mocks.cuesById = new Map();
  mocks.setAutomationSteps.mockImplementation(async (id: string, steps: AutomationStep[]) => {
    mocks.automations = mocks.automations.map((entry) => (entry.id === id ? { ...entry, steps } : entry));
  });
  mocks.ensureCue.mockImplementation(async (input: { kind: Cue['kind']; payload: Cue['payload']; failurePolicy: Cue['failurePolicy'] }) => {
    const cue: Cue = { id: 'cue-1', ...input, createdAt: '', updatedAt: '' };
    mocks.cuesById = new Map(mocks.cuesById).set(cue.id, cue);
    return cue;
  });
  mocks.updateAutomationFields.mockResolvedValue(undefined);
  mocks.runAutomation.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('AutomationEditorScreenProvider', () => {
  it('selects a step when it is added and marks the automation as changed', () => {
    const { screen } = setup(automation('one'));

    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'wait' }); });

    const [added] = screen().state.steps;
    expect(added).toMatchObject({ kind: 'wait', durationMs: 1000 });
    expect(screen().state.selection).toEqual({ kind: 'step', stepId: added.id });
    expect(screen().state.editingKey).toBe(stepKey(added.id));
    expect(screen().state.hasPendingChanges).toBe(true);
  });

  it('saves with cue ids, then lets the saved automation take over from the draft', async () => {
    const { screen, store } = setup(automation('one'));
    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'cue', cueKind: 'overlay.clearAll' }); });
    const stepId = screen().state.steps[0].id;

    await act(async () => { await screen().actions.saveChanges(); });

    expect(mocks.setAutomationSteps).toHaveBeenCalledWith('one', [{ id: stepId, kind: 'cue', cueId: 'cue-1' }]);
    expect(screen().state.hasPendingChanges).toBe(false);
    // A draft that was dropped no longer hides what happens in the store.
    store((automations) => automations.map((entry) => ({ ...entry, steps: [{ id: 'other', kind: 'wait', durationMs: 5 }] })));
    expect(screen().state.steps).toEqual([{ id: 'other', kind: 'wait', durationMs: 5 }]);
  });

  it('keeps the draft pending after saving while a cue still needs its target', async () => {
    const { screen } = setup(automation('one'));
    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'cue', cueKind: 'overlay.activate' }); });

    await act(async () => { await screen().actions.saveChanges(); });

    expect(mocks.ensureCue).not.toHaveBeenCalled();
    expect(screen().state.steps).toHaveLength(1);
    expect(screen().state.hasPendingChanges).toBe(true);
  });

  it('saves when the editor is left', async () => {
    const { screen, rerender } = setup(automation('one'));
    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'wait' }); });
    const [wait] = screen().state.steps;

    mocks.mode = 'show';
    rerender();

    await waitFor(() => expect(mocks.setAutomationSteps).toHaveBeenCalledWith('one', [wait]));
    expect(mocks.clearAutomationRun).toHaveBeenCalledWith('one');
  });

  it('saves the automation it leaves when another one is opened', async () => {
    const { screen } = setup(automation('one'), automation('two'));
    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'wait' }); });
    const [wait] = screen().state.steps;

    act(() => { screen().actions.selectAutomation('two'); });

    expect(mocks.setCurrentAutomationId).toHaveBeenCalledWith('two');
    expect(screen().state.selection).toBeNull();
    await waitFor(() => expect(mocks.setAutomationSteps).toHaveBeenCalledWith('one', [wait]));
    expect(mocks.clearAutomationRun).toHaveBeenCalledWith('one');
  });

  it('saves before it runs when there are unsaved changes', async () => {
    const { screen } = setup(automation('one'));
    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'wait' }); });

    await act(async () => { await screen().actions.runCurrentAutomation(); });

    expect(mocks.setAutomationSteps).toHaveBeenCalledOnce();
    expect(mocks.runAutomation).toHaveBeenCalledWith('one');
    expect(mocks.setAutomationSteps.mock.invocationCallOrder[0]).toBeLessThan(mocks.runAutomation.mock.invocationCallOrder[0]);
  });

  it('clears the finished run when the steps are edited', () => {
    const { screen } = setup(automation('one'));

    act(() => { screen().actions.addStep({ kind: 'root' }, 0, { kind: 'wait' }); });

    expect(mocks.clearAutomationRun).toHaveBeenCalledWith('one');
  });

  it('clears the selection when its step is removed from outside', () => {
    const { screen, store } = setup(automation('one', [{ id: 'wait', kind: 'wait', durationMs: 1000 }]));
    act(() => { screen().actions.select({ kind: 'step', stepId: 'wait' }); });
    expect(screen().state.selection).toEqual({ kind: 'step', stepId: 'wait' });

    store((automations) => automations.map((entry) => ({ ...entry, steps: [] })));

    expect(screen().state.selection).toBeNull();
  });

  it('keeps the decision selected when a path is added, and opens the new path on the canvas', () => {
    const decision: AutomationStep = { id: 'decision', kind: 'decision', paths: [{ id: 'first', when: { kind: 'before', time: '11:00' }, steps: [] }], otherwise: [] };
    const { screen } = setup(automation('one', [decision]));
    act(() => { screen().actions.select({ kind: 'step', stepId: 'decision' }); });

    act(() => { screen().actions.addPath('decision'); });

    const [current] = screen().state.steps;
    if (current.kind !== 'decision') throw new Error('expected a decision');
    expect(current.paths).toHaveLength(2);
    expect(current.paths[1].when).toEqual({ kind: 'before', time: '17:00' });
    expect(screen().state.selection).toEqual({ kind: 'step', stepId: 'decision' });
    expect(screen().state.editingKey).toBe(pathKey('decision', current.paths[1].id));
  });
});
