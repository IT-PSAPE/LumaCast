// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUE_KINDS, OTHERWISE, TRIGGER_TYPES, type Automation, type AutomationRunView, type TriggerBinding } from '@lumacast/automation';
import type { FlowSelection } from '../../../apps/cast/renderer/screens/automation-editor/screen-context';
import { SplitPanel } from '../../../apps/cast/renderer/components/layout/panel-split/split-panel';
import { AutomationEditorScreen } from '../../../apps/cast/renderer/screens/automation-editor/page';
import { AddStepMenu, addStepEntries } from '../../../apps/cast/renderer/screens/automation-editor/add-step-menu';
import { AutomationList } from '../../../apps/cast/renderer/screens/automation-editor/automation-list';
import { CueTargetField } from '../../../apps/cast/renderer/screens/automation-editor/cue-target-field';
import { AutomationEditorFlowCanvas } from '../../../apps/cast/renderer/screens/automation-editor/flow-canvas';
import { AutomationEditorInspectorPanel } from '../../../apps/cast/renderer/screens/automation-editor/inspector-panel';
import { AutomationEditorStepsPanel } from '../../../apps/cast/renderer/screens/automation-editor/steps-panel';
import { RunControls } from '../../../apps/cast/renderer/screens/automation-editor/run-controls';
import { PathFields, withKind } from '../../../apps/cast/renderer/screens/automation-editor/path-fields';
import { WaitFields } from '../../../apps/cast/renderer/screens/automation-editor/wait-fields';
import { useNow } from '../../../apps/cast/renderer/screens/automation-editor/use-now';
import { useConfirmRemoveStep } from '../../../apps/cast/renderer/screens/automation-editor/use-confirm-remove-step';
import { useState } from 'react';
import { getWorkspaceMenu, runWorkspaceMenuCommand } from '@lumacast/commands';
import { act, renderHook } from '@testing-library/react';
import type { DraftStep } from '../../../apps/cast/renderer/screens/automation-editor/automation-draft';
import { CUE_GROUPS, TRIGGER_GROUPS } from '../../../apps/cast/renderer/screens/automation-editor/step-text';

const fixture = vi.hoisted(() => ({
  state: {
    currentAutomation: null as Automation | null, automations: [] as Automation[], steps: [] as DraftStep[], selection: null as FlowSelection | null,
    editingKey: null as string | null, run: null as AutomationRunView | null, isRunning: false, hasPendingChanges: false,
    isPushingChanges: false, pendingName: 'Demo', pendingDescription: '',
    hasDraft: false, canUndoDraft: false, canRedoDraft: false,
  },
  actions: {
    select: vi.fn(), selectAutomation: vi.fn(), editLabel: vi.fn(), addStep: vi.fn(), updateCue: vi.fn(), updateWait: vi.fn(), updatePath: vi.fn(),
    addPath: vi.fn(), reorderPaths: vi.fn(), reorderSteps: vi.fn(), addBranch: vi.fn(), removeBranch: vi.fn(),
    removeStep: vi.fn(), removePath: vi.fn(), updateAutomationName: vi.fn(),
    updateAutomationDescription: vi.fn(), saveChanges: vi.fn(), deleteCurrentAutomation: vi.fn(),
    runCurrentAutomation: vi.fn(),
    duplicateStep: vi.fn(), undoDraft: vi.fn(), redoDraft: vi.fn(),
  },
  confirm: vi.fn(), createAutomation: vi.fn(), duplicateAutomation: vi.fn(), deleteAutomation: vi.fn(), reorderAutomation: vi.fn(), stop: vi.fn(), updateFields: vi.fn(), createBinding: vi.fn(), deleteBinding: vi.fn(),
  bindings: [] as TriggerBinding[],
  content: {
    overlays: [{ id: 'overlay', name: 'Lower third' }],
    stages: [{ id: 'stage', name: 'Main' }],
    mediaAssets: [{ id: 'video', name: 'Intro', type: 'video' }, { id: 'audio', name: 'Song', type: 'audio' }, { id: 'image', name: 'Still', type: 'image' }],
    automations: [{ id: 'demo', name: 'Demo' }, { id: 'other', name: 'Other' }],
    presentations: [{ id: 'deck', title: 'Deck' }], lyrics: [{ id: 'lyric', title: 'Song' }],
    timers: [
      { id: 'sermon', name: 'Sermon', kind: 'countdown', elapsedEndSeconds: null },
      { id: 'service', name: 'Service', kind: 'countdown-to-time', elapsedEndSeconds: null },
      { id: 'stopwatch', name: 'Stopwatch', kind: 'elapsed', elapsedEndSeconds: null },
    ],
    slidesForItemRef: (ref: { id: string } | null | undefined) => ref?.id === 'deck' ? [{ id: 'slide1' }, { id: 'slide2' }] : [],
    liveSlidesById: new Map(['slide1', 'slide2'].map((id) => [id, { id, presentationId: 'deck', lyricId: null }])),
    resolveItemRef: (ref: { id: string } | null | undefined) => ref?.id === 'deck' ? { id: 'deck', title: 'Deck' } : null,
  },
}));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  AutomationEditorScreenProvider: ({ children }: { children: import('react').ReactNode }) => children,
  useAutomationEditorScreen: () => ({ state: fixture.state, actions: fixture.actions }),
}));
vi.mock('../../../apps/cast/renderer/features/automation', async () => ({
  ...await import('../../../apps/cast/renderer/features/automation/flow-layout'),
  CueIcon: () => null,
  useCueContext: (await import('../../../apps/cast/renderer/features/automation/use-cue-context')).useCueContext,
  FlowThumbnail: (await import('../../../apps/cast/renderer/features/automation/flow-thumbnail')).FlowThumbnail,
  useAutomation: () => ({ actions: {
    createAutomation: fixture.createAutomation, duplicateAutomation: fixture.duplicateAutomation,
    deleteAutomation: fixture.deleteAutomation, reorderAutomation: fixture.reorderAutomation,
    updateAutomationFields: fixture.updateFields, createBinding: fixture.createBinding,
    deleteBinding: fixture.deleteBinding, getBindingsForAutomation: () => fixture.bindings, stopAutomation: fixture.stop,
  }, state: { bindings: fixture.bindings } }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => fixture.content }));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigationState: () => ({ currentItemRef: { id: 'deck' } }) }));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => fixture.confirm,
}));

const decision: Extract<DraftStep, { kind: 'decision' }> = {
  id: 'decision', kind: 'decision',
  paths: [
    { id: 'p1', when: { kind: 'before', time: '12:00' }, steps: [{ id: 'w1', kind: 'wait', durationMs: 1000 }] },
    { id: 'p2', when: { kind: 'between', from: '14:00', to: '15:00' }, steps: [] },
  ],
  otherwise: [{ id: 'w2', kind: 'wait', durationMs: 2000 }],
};
const parallel: Extract<DraftStep, { kind: 'parallel' }> = {
  id: 'parallel', kind: 'parallel',
  branches: [{ id: 'b1', steps: [decision] }, { id: 'b2', steps: [] }, { id: 'b3', steps: [] }],
};
beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
  }
  vi.clearAllMocks();
  Object.assign(fixture.state, {
    currentAutomation: { id: 'demo', name: 'Demo', description: '', scopeLevel: 'global', onScopeExit: 'cancel', loopEnabled: false, loopCount: null, steps: [], order: 0, createdAt: '', updatedAt: '' },
    steps: [parallel], selection: null, editingKey: null, run: null, isRunning: false, hasPendingChanges: false, isPushingChanges: false,
    hasDraft: false, canUndoDraft: false, canRedoDraft: false,
  });
  const demo = fixture.state.currentAutomation!;
  fixture.state.automations = [demo, { ...demo, id: 'other', name: 'Other' }, { ...demo, id: 'third', name: 'Third' }];
  fixture.bindings = [];
  fixture.duplicateAutomation.mockResolvedValue(undefined);
  fixture.deleteAutomation.mockResolvedValue(undefined);
  fixture.confirm.mockResolvedValue(false);
  fixture.actions.saveChanges.mockResolvedValue(undefined);
  fixture.actions.runCurrentAutomation.mockResolvedValue(undefined);
  fixture.actions.deleteCurrentAutomation.mockResolvedValue(undefined);
  fixture.updateFields.mockResolvedValue(undefined);
  fixture.createBinding.mockResolvedValue(undefined);
  fixture.deleteBinding.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('saves without running and routes draft and focused-step commands', () => {
  Object.assign(fixture.state, { hasDraft: true, canUndoDraft: true, canRedoDraft: true, hasPendingChanges: true });
  const { container } = render(<SplitPanel><AutomationEditorScreen /></SplitPanel>);
  const name = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.keyDown(name, { key: 's', ctrlKey: true, shiftKey: true });
  expect(fixture.actions.saveChanges).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: 's', ctrlKey: true });
  expect(fixture.actions.saveChanges).toHaveBeenCalledOnce();
  fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
  expect(fixture.actions.saveChanges).toHaveBeenCalledTimes(2);
  const outsideField = document.createElement('textarea');
  document.body.append(outsideField);
  fireEvent.keyDown(outsideField, { key: 's', ctrlKey: true });
  outsideField.remove();
  expect(fixture.actions.saveChanges).toHaveBeenCalledTimes(2);
  expect(fixture.actions.runCurrentAutomation).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: 'z', ctrlKey: true });
  expect(fixture.actions.undoDraft).not.toHaveBeenCalled();

  const wait = container.querySelector<HTMLButtonElement>('[data-flow-key="step:w1"]');
  if (!wait) throw new Error('Missing wait');
  act(() => wait.focus());
  fireEvent.keyDown(wait, { key: 'z', ctrlKey: true });
  fireEvent.keyDown(wait, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(fixture.actions.undoDraft).toHaveBeenCalledOnce();
  expect(fixture.actions.redoDraft).toHaveBeenCalledOnce();
  expect(getWorkspaceMenu('automation-editor')?.commands).toContain('edit.duplicate');
  act(() => { runWorkspaceMenuCommand('automation-editor', 'edit.duplicate'); });
  expect(fixture.actions.duplicateStep).toHaveBeenCalledWith('w1');
});

async function choose(label: string | RegExp, option: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const row = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(row, { pointerType: 'mouse', button: 0 });
  fireEvent.mouseDown(row, { button: 0 });
  fireEvent.mouseUp(row, { button: 0 });
  fireEvent.click(row);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

describe('editor inspectors', () => {
  it('edits automation metadata and saves only when there are pending changes', async () => {
    const view = render(<AutomationEditorInspectorPanel />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Renamed' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Notes' } });
    expect(fixture.actions.updateAutomationName).toHaveBeenCalledWith('Renamed');
    expect(fixture.actions.updateAutomationDescription).toHaveBeenCalledWith('Notes');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    fixture.state.hasPendingChanges = true;
    view.rerender(<AutomationEditorInspectorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(fixture.actions.saveChanges).toHaveBeenCalledOnce();
    fixture.state.isPushingChanges = true;
    view.rerender(<AutomationEditorInspectorPanel />);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete automation' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
    expect(fixture.actions.deleteCurrentAutomation).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete automation' }));
    await waitFor(() => expect(fixture.actions.deleteCurrentAutomation).toHaveBeenCalledOnce());
  });

  it('handles absent selection and exposes nested decision and branch controls', () => {
    const view = render(<AutomationEditorInspectorPanel />);
    fixture.state.selection = { kind: 'step', stepId: 'parallel' };
    view.rerender(<AutomationEditorInspectorPanel />);
    expect(screen.getByText('3 steps')).toBeTruthy();
    expect(screen.getAllByText('Empty')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add branch' }));
    expect(fixture.actions.addBranch).toHaveBeenCalledWith('parallel');
    fixture.state.selection = { kind: 'step', stepId: 'decision' };
    view.rerender(<AutomationEditorInspectorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    expect(fixture.actions.addPath).toHaveBeenCalledWith('decision');
    fixture.state.selection = { kind: 'path', stepId: 'decision', pathId: OTHERWISE };
    view.rerender(<AutomationEditorInspectorPanel />);
    expect(screen.getByText('Runs when no other path matches.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove path' })).toBeNull();
    fixture.state.selection = { kind: 'path', stepId: 'decision', pathId: 'p1' };
    view.rerender(<AutomationEditorInspectorPanel />);
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '12:30' } });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p1', { kind: 'before', time: '12:30' });
    expect(screen.getByRole('button', { name: 'Remove path' })).toBeTruthy();
    fixture.state.currentAutomation = null;
    view.rerender(<AutomationEditorInspectorPanel />);
    expect(screen.getByText('No automation selected')).toBeTruthy();
  });

  it('updates cue kind, target and failure policy while excluding self from lifecycle targets', async () => {
    fixture.state.steps = [{ id: 'cue', kind: 'cue', cueKind: 'overlay.activate', payload: {}, failurePolicy: 'continue' }];
    fixture.state.selection = { kind: 'step', stepId: 'cue' };
    const view = render(<AutomationEditorInspectorPanel />);
    await choose('Overlay', 'Lower third');
    expect(fixture.actions.updateCue).toHaveBeenCalledWith('cue', { payload: { overlayId: 'overlay' } });
    await choose('On failure', 'Abort');
    expect(fixture.actions.updateCue).toHaveBeenCalledWith('cue', { failurePolicy: 'abort' });
    fixture.state.steps = [{ id: 'cue', kind: 'cue', cueKind: 'flow.lifecycle', payload: { action: 'cancel', target: '*' }, failurePolicy: 'continue' }];
    view.rerender(<AutomationEditorInspectorPanel />);
    await choose('Action', /Revert/);
    expect(fixture.actions.updateCue).toHaveBeenCalledWith('cue', { payload: { action: 'revert', target: '*' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Target' }));
    expect(screen.getByRole('option', { name: 'Other' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Demo' })).toBeNull();
    const other = screen.getByRole('option', { name: 'Other' });
    fireEvent.pointerDown(other, { pointerType: 'mouse', button: 0 });
    fireEvent.mouseDown(other, { button: 0 });
    fireEvent.mouseUp(other, { button: 0 });
    fireEvent.click(other);
    expect(fixture.actions.updateCue).toHaveBeenCalledWith('cue', { payload: { action: 'cancel', target: 'other' } });
  }, 30000);

  it('adds only complete, nonduplicate triggers and removes existing ones', async () => {
    fixture.state.selection = { kind: 'trigger' };
    const view = render(<AutomationEditorInspectorPanel />);
    expect(screen.getByText(/Nothing starts this yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    expect(fixture.createBinding).toHaveBeenCalledWith({ triggerType: 'slide.activate', sourceId: 'slide1', targetType: 'automation', targetId: 'demo', config: {} });
    await choose('When', 'LumaCast starts');
    expect(screen.queryByRole('combobox', { name: 'Slide' })).toBeNull();
    fixture.bindings = [{ id: 'binding', triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: 'demo', config: {}, enabled: true, createdAt: '', updatedAt: '' }];
    view.rerender(<AutomationEditorInspectorPanel />);
    expect((screen.getByRole('button', { name: 'Add trigger' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove trigger' }));
    expect(fixture.deleteBinding).toHaveBeenCalledWith('binding');
  });
});

describe('editor controls', () => {
  it('runs only nonempty flows, exposes stop actions and shows outcomes', () => {
    const view = render(<RunControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    expect(fixture.actions.runCurrentAutomation).toHaveBeenCalledOnce();
    fixture.state.hasPendingChanges = true;
    view.rerender(<RunControls />);
    expect(screen.getByRole('button', { name: 'Save and run' })).toBeTruthy();
    fixture.state.isRunning = true;
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: Date.now() - 3000, endedAt: null, outcome: null, steps: {}, paths: {} };
    view.rerender(<RunControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fixture.stop).toHaveBeenCalledWith('demo', 'revert');
    expect(fixture.stop).toHaveBeenCalledWith('demo', 'cancel');
    fixture.state.isRunning = false;
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: 1000, endedAt: 4000, outcome: 'failed', steps: {}, paths: {} };
    fixture.state.steps = [];
    view.rerender(<RunControls />);
    expect(screen.getByText('Failed 0:03')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save and run' }) as HTMLButtonElement).disabled).toBe(true);
    fixture.state.currentAutomation = null;
    view.rerender(<RunControls />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('protects nested content with confirmation and skips empty branches', async () => {
    const { result } = renderHook(useConfirmRemoveStep);
    await act(async () => { await result.current.removeStep('parallel'); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this parallel?', tone: 'danger' }));
    expect(fixture.actions.removeStep).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    await act(async () => { await result.current.removePath('decision', 'p1'); });
    expect(fixture.actions.removePath).toHaveBeenCalledWith('decision', 'p1');
    await act(async () => {
      await result.current.removeBranch('parallel', 'b2');
      await result.current.removePath('decision', 'p2');
      await result.current.removePath('decision', OTHERWISE);
      await result.current.removeStep('missing');
      await result.current.removeBranch('decision', 'b1');
    });
    expect(fixture.actions.removeBranch).toHaveBeenCalledWith('parallel', 'b2');
    expect(fixture.actions.removePath).toHaveBeenCalledWith('decision', 'p2');
    expect(fixture.confirm).toHaveBeenCalledTimes(2);
  });

  it('converts time conditions and keeps incomplete times from replacing good values', () => {
    const change = vi.fn();
    expect(withKind({ kind: 'before', time: '23:15' }, 'between')).toEqual({ kind: 'between', from: '23:15', to: '00:15' });
    expect(withKind({ kind: 'between', from: '10:00', to: '11:00' }, 'after')).toEqual({ kind: 'after', time: '10:00' });
    const view = render(<PathFields when={{ kind: 'between', from: '10:00', to: '11:00' }} onChange={change} />);
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } });
    expect(change).not.toHaveBeenCalled();
    fireEvent.blur(screen.getByLabelText('From'));
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('10:00');
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '12:00' } });
    expect(change).toHaveBeenCalledWith({ kind: 'between', from: '10:00', to: '12:00' });
    view.rerender(<PathFields when={{ kind: 'at', time: '09:00' }} onChange={change} />);
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('09:00');
  });

  it('edits waits and resets the unit when an outside change arrives', async () => {
    const change = vi.fn();
    function WaitHarness() {
      const [durationMs, setDuration] = useState(60000);
      return <WaitFields durationMs={durationMs} onChange={(ms) => { change(ms); setDuration(ms); }} />;
    }
    const view = render(<WaitHarness />);
    await choose('Unit', 'seconds');
    expect(change).toHaveBeenCalledWith(1000);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Duration' }), { target: { value: '2' } });
    expect(change).toHaveBeenCalledWith(2000);
    view.rerender(<WaitFields durationMs={90000} onChange={change} />);
    expect(screen.getByRole('combobox', { name: 'Unit' }).textContent).toContain('minutes');
  });

  it('renders and selects nested outline entries', () => {
    render(<AutomationEditorStepsPanel />);
    expect(screen.getByText('Branch 1')).toBeTruthy();
    fireEvent.click(screen.getByText('Wait 1 s'));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'step', stepId: 'w1' });
    fireEvent.click(screen.getByText('Otherwise'));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'path', stepId: 'decision', pathId: OTHERWISE });
  });
});

describe('automation canvas', () => {
  it('keeps shortcut panels focusable and puts the visible focus on the trigger card', () => {
    render(<><AutomationEditorStepsPanel /><AutomationEditorFlowCanvas /></>);
    const flow = screen.getByRole('group', { name: 'Automation flow' });
    for (const panel of [screen.getByRole('group', { name: 'Automation steps' }), flow]) {
      panel.focus();
      expect(document.activeElement).toBe(panel);
      expect(panel.className).not.toMatch(/focus-visible:(?:outline|ring)/);
    }
    fireEvent.keyDown(flow, { key: 't' });
    const trigger = flow.querySelector('[data-flow-key="trigger"]');
    expect(document.activeElement).toBe(trigger);
    expect(trigger?.className).toContain('focus-visible:ring');
  });

  it('selects nested nodes, opens editable labels and prevents edits during a run', () => {
    const view = render(<AutomationEditorFlowCanvas />);
    const node = (key: string) => {
      const element = view.container.querySelector<HTMLButtonElement>(`[data-flow-key="${key}"]`);
      if (!element) throw new Error(`Missing ${key}`);
      return element;
    };
    fireEvent.click(node('trigger'));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'trigger' });
    fireEvent.click(node('step:w1'));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'step', stepId: 'w1' });
    expect(fixture.actions.editLabel).toHaveBeenCalledWith('step:w1');
    fireEvent.click(node('path:decision:p1'));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'path', stepId: 'decision', pathId: 'p1' });
    expect(fixture.actions.editLabel).toHaveBeenCalledWith('path:decision:p1');
    fixture.state.isRunning = true;
    view.rerender(<AutomationEditorFlowCanvas />);
    vi.mocked(fixture.actions.editLabel).mockClear();
    fireEvent.click(node('step:w1'));
    fireEvent.keyDown(node('step:w1'), { key: 'Delete' });
    expect(fixture.actions.editLabel).not.toHaveBeenCalled();
    expect(fixture.actions.removeStep).not.toHaveBeenCalled();
  });

  it('zooms within bounds and displays run marks on nested steps', () => {
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: Date.now() - 2000, endedAt: null, outcome: null,
      steps: { w1: { status: 'running', endsAt: Date.now() + 4000 }, decision: { status: 'done' } }, paths: { decision: 'p1' } };
    fixture.state.isRunning = true;
    const view = render(<AutomationEditorFlowCanvas />);
    expect(view.container.querySelector('[data-flow-key="step:w1"]')?.textContent).toMatch(/\d+ s/);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: 'Zoom to 100%' }).textContent).toBe('125%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect((screen.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom to 100%' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(screen.getByRole('button', { name: 'Zoom to 100%' }).textContent).toBe('75%');
    fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
  });
});

describe('automation list and screen', () => {
  it('selects ranges and confirms multi-delete while duplicating selected automations', async () => {
    const select = vi.fn(), duplicate = vi.fn(), remove = vi.fn();
    render(<AutomationList automations={fixture.state.automations} currentAutomationId="demo" onSelect={select} onDuplicate={duplicate} onDelete={remove} />);
    const grid = screen.getByRole('grid', { name: 'Automations' });
    fireEvent.click(within(grid).getByText('Demo'));
    expect(select).toHaveBeenCalledWith('demo');
    fireEvent.click(within(grid).getByText('Third'), { shiftKey: true });
    expect(select).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(within(grid).getByText('Third'), { clientX: 25, clientY: 25 });
    const duplicateItem = await screen.findByRole('menuitem', { name: 'Duplicate 3 automations' });
    fireEvent.click(duplicateItem);
    await waitFor(() => expect(fixture.duplicateAutomation).toHaveBeenCalledTimes(3));
    fireEvent.contextMenu(within(grid).getByText('Third'), { clientX: 25, clientY: 25 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 3 automations' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
    expect(fixture.deleteAutomation).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.contextMenu(within(grid).getByText('Demo'), { clientX: 25, clientY: 25 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 3 automations' }));
    await waitFor(() => expect(fixture.deleteAutomation).toHaveBeenCalledTimes(3));
  }, 30000);

  it('routes single-item context actions and clears selection with Escape', async () => {
    const select = vi.fn(), duplicate = vi.fn(), remove = vi.fn();
    render(<AutomationList automations={fixture.state.automations} currentAutomationId={null} onSelect={select} onDuplicate={duplicate} onDelete={remove} />);
    const grid = screen.getByRole('grid');
    fireEvent.contextMenu(within(grid).getByText('Other'));
    expect(select).toHaveBeenCalledWith('other');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(duplicate).toHaveBeenCalledWith('other');
    fireEvent.keyDown(grid, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(grid, { key: 'Escape' });
    fireEvent.contextMenu(within(grid).getByText('Demo'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(remove).toHaveBeenCalledWith(fixture.state.automations[0]);
  }, 30000);

  it('shows empty and populated layouts and handles leaving the selection', async () => {
    fixture.state.automations = [];
    fixture.state.currentAutomation = null;
    const view = render(<SplitPanel><AutomationEditorScreen /></SplitPanel>);
    expect(screen.getByText('No automations yet')).toBeTruthy();
    expect(screen.getByText('Select an automation to edit')).toBeTruthy();
    const demo = { id: 'demo', name: 'Demo', description: '', steps: [], order: 0, scopeLevel: 'global' as const,
      onScopeExit: 'none' as const, loopEnabled: false, loopCount: null, createdAt: '', updatedAt: '' };
    fixture.state.automations = [demo];
    fixture.state.currentAutomation = demo;
    fixture.state.selection = { kind: 'step', stepId: 'w1' };
    view.rerender(<SplitPanel><AutomationEditorScreen /></SplitPanel>);
    expect(screen.getByText('Demo')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape', ctrlKey: true });
    expect(fixture.actions.select).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(fixture.actions.select).toHaveBeenCalledWith(null);
    fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Duration' }), { key: 'Escape' });
    expect(fixture.actions.select).toHaveBeenCalledTimes(1);
  }, 30000);
});

describe('cue target choices', () => {
  const options = {
    overlayOptions: [{ value: 'overlay', label: 'Lower third' }],
    stageOptions: [{ value: 'stage', label: 'Main' }],
    mediaLayerOptions: [{ value: 'image', label: 'Still' }],
    videoOptions: [{ value: 'video', label: 'Intro' }],
    audioOptions: [{ value: 'audio', label: 'Song' }],
    automationOptions: [{ value: '*', label: 'All active' }],
    timerOptions: [{ value: 'sermon', label: 'Sermon' }],
    slideItems: [{ id: 'deck', name: 'Deck', slideIds: ['slide1', 'slide2'] }, { id: 'blank', name: 'Blank', slideIds: [] }],
    scenes: [
      { id: 'wide', name: 'Wide', sources: [{ id: 'title', name: 'Title', audio: false }, { id: 'mic', name: 'Mic', audio: true }] },
      { id: 'black', name: 'Black', sources: [] },
    ],
  };
  it.each([
    ['overlay.clear', 'Overlay', 'Lower third', { overlayId: 'overlay' }],
    ['mediaLayer.set', 'Asset', 'Still', { assetId: 'image' }],
    ['video.arm', 'Video', 'Intro', { assetId: 'video' }],
    ['audio.arm', 'Audio', 'Song', { assetId: 'audio' }],
    ['stage.set', 'Stage', 'Main', { stageId: 'stage' }],
    ['layer.clear', 'Layer', 'Video', { layer: 'video' }],
    ['timer.start', 'Timer', 'Sermon', { timerId: 'sermon' }],
    ['slide.show', 'Item', 'Deck', { slideId: 'slide1' }],
    ['scene.show', 'Scene', 'Black', { sceneId: 'black', name: 'Black' }],
    ['source.hide', 'Scene', 'Wide', { sceneId: 'wide', sceneName: 'Wide', sourceId: 'title', name: 'Title' }],
    ['source.mute', 'Scene', 'Wide', { sceneId: 'wide', sceneName: 'Wide', sourceId: 'mic', name: 'Mic' }],
    ['output.start', 'Output', 'YouTube', { output: 'youtube' }],
  ] as const)('selects a target for %s', async (kind, label, option, payload) => {
    const change = vi.fn();
    render(<CueTargetField kind={kind} payload={{}} options={options} onChange={change} />);
    await choose(label, option);
    expect(change).toHaveBeenCalledWith(payload);
  }, 30000);

  it('finds a scene and source from another computer by name, and keeps what it was made with until the scenes are known', () => {
    const payload = { sceneId: 'theirs', sceneName: 'Wide', sourceId: 'theirs-too', name: 'Mic' };
    const view = render(<CueTargetField kind="source.show" payload={payload} options={options} onChange={vi.fn()} />);
    expect(screen.getAllByRole('combobox').map((box) => box.textContent)).toEqual(['Wide', 'Mic']);
    view.rerender(<CueTargetField kind="source.show" payload={{ ...payload, sceneName: 'Balcony' }} options={{ ...options, scenes: null }} onChange={vi.fn()} />);
    expect(screen.getAllByRole('combobox').map((box) => box.textContent)).toEqual(['Balcony', 'Mic']);
    view.rerender(<CueTargetField kind="scene.show" payload={{ sceneId: 'gone', name: 'Gone' }} options={options} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Scene' }).textContent).toBe('Choose a scene');
  });

  it('leaves targetless cues without an unnecessary control', () => {
    const { container } = render(<CueTargetField kind="video.clear" payload={{}} options={options} onChange={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('editor menus and settings', () => {
  it('creates an automation from the screen and confirms deletion from its list', async () => {
    render(<SplitPanel><AutomationEditorScreen /></SplitPanel>);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New automation' }));
    expect(fixture.createAutomation).toHaveBeenCalledOnce();
    fireEvent.contextMenu(screen.getByText('Other'), { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
    expect(fixture.deleteAutomation).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.contextMenu(screen.getByText('Other'), { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(fixture.deleteAutomation).toHaveBeenCalledWith('other'));
    fireEvent.contextMenu(screen.getByText('Other'), { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(fixture.duplicateAutomation).toHaveBeenCalledWith('other');
  }, 30000);

  it('adds the chosen step from the canvas menu', async () => {
    const add = vi.fn();
    render(<AddStepMenu alwaysShown={false} onAdd={add} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Wait' }));
    expect(add).toHaveBeenCalledWith({ kind: 'wait' });
  }, 30000);

  it('updates scope and loop settings with bounded loop counts', async () => {
    fixture.state.currentAutomation = { ...fixture.state.currentAutomation!, scopeLevel: 'item', loopEnabled: true, loopCount: 3 };
    render(<AutomationEditorInspectorPanel />);
    await choose('On scope exit', 'Revert (undo effects)');
    expect(fixture.updateFields).toHaveBeenCalledWith('demo', { onScopeExit: 'revert' });
    const count = screen.getByRole('spinbutton', { name: 'Max loops' });
    fireEvent.change(count, { target: { value: '-2' } });
    expect(fixture.updateFields).toHaveBeenCalledWith('demo', { loopCount: 1 });
    fireEvent.change(count, { target: { value: '' } });
    expect(fixture.updateFields).toHaveBeenCalledWith('demo', { loopCount: null });
    await choose('Loop', 'Run once');
    expect(fixture.updateFields).toHaveBeenCalledWith('demo', { loopEnabled: false });
  }, 30000);
});

describe('canvas editing and feedback', () => {
  it('edits wait and path labels in place and closes on Enter', () => {
    const view = render(<AutomationEditorFlowCanvas />);
    fixture.state.editingKey = 'step:w1';
    view.rerender(<AutomationEditorFlowCanvas />);
    const duration = screen.getByRole('spinbutton', { name: 'Duration' });
    fireEvent.change(duration, { target: { value: '3' } });
    expect(fixture.actions.updateWait).toHaveBeenCalledWith('w1', 3000);
    fireEvent.keyDown(duration, { key: 'Enter' });
    expect(fixture.actions.editLabel).toHaveBeenCalledWith(null);
    fixture.state.editingKey = 'path:decision:p2';
    view.rerender(<AutomationEditorFlowCanvas />);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '16:00' } });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p2', { kind: 'between', from: '14:00', to: '16:00' });
  }, 30000);

  it('uses context menus to remove nested steps and protects Otherwise', async () => {
    const view = render(<AutomationEditorFlowCanvas />);
    const node = (key: string) => {
      const found = view.container.querySelector<HTMLElement>(`[data-flow-key="${key}"]`);
      if (!found) throw new Error(`Missing ${key}`);
      return found;
    };
    fireEvent.contextMenu(node('path:decision:otherwise'));
    expect(await screen.findByText('Add step after')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.contextMenu(node('step:w1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await waitFor(() => expect(fixture.actions.removeStep).toHaveBeenCalledWith('w1'));
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.contextMenu(node('path:decision:p1'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await waitFor(() => expect(fixture.actions.removePath).toHaveBeenCalledWith('decision', 'p1'));
  }, 30000);

  it('shows trigger sources, missing targets and failed cues on the canvas', () => {
    const binding = { id: 'binding', triggerType: 'slide.activate' as const, sourceId: 'slide1',
      targetType: 'automation' as const, targetId: 'demo', config: {}, enabled: true, createdAt: '', updatedAt: '' };
    fixture.bindings = [binding, { ...binding, id: 'second', sourceId: 'slide2' }];
    fixture.state.steps = [{ id: 'cue', kind: 'cue', cueKind: 'overlay.activate', payload: {}, failurePolicy: 'continue' }];
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: 1000, endedAt: 2000, outcome: 'failed',
      steps: { cue: { status: 'failed', error: 'Overlay unavailable' } }, paths: {} };
    render(<AutomationEditorFlowCanvas />);
    expect(screen.getByText('Deck · Slide 1 and 1 more')).toBeTruthy();
    expect(screen.getByText('Choose an overlay')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Failed' })).toBeTruthy();
  });

  it('zooms on modified wheel gestures and leaves ordinary scrolling alone', () => {
    const view = render(<AutomationEditorFlowCanvas />);
    const viewport = view.container.querySelector('[data-id$="-viewport"]');
    if (!viewport) throw new Error('Missing flow viewport');
    const ordinary = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -10 });
    fireEvent(viewport, ordinary);
    expect(ordinary.defaultPrevented).toBe(false);
    const zoom = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10 });
    fireEvent(viewport, zoom);
    expect(zoom.defaultPrevented).toBe(true);
    expect(screen.getByRole('button', { name: 'Zoom to 100%' }).textContent).toBe('111%');
  });
});

describe('editor nested controls', () => {
  it('keeps keyboard selection separate from lifting an outline step', () => {
    render(<AutomationEditorStepsPanel />);
    const row = screen.getByRole('button', { name: 'Wait 1 s' });
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'step', stepId: 'w1' });
    fixture.actions.select.mockClear();
    fireEvent.keyDown(row, { key: ' ', code: 'Space' });
    expect(fixture.actions.select).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
  });

  it('edits cue type and clears its old target', async () => {
    fixture.state.steps = [{ id: 'cue', kind: 'cue', cueKind: 'overlay.activate', payload: { overlayId: 'overlay' }, failurePolicy: 'continue' }];
    fixture.state.selection = { kind: 'step', stepId: 'cue' };
    render(<AutomationEditorInspectorPanel />);
    await choose('Cue type', 'Clear all overlays');
    expect(fixture.actions.updateCue).toHaveBeenCalledWith('cue', { cueKind: 'overlay.clearAll', payload: {} });
  }, 30000);

  it('handles missing trigger slides and selects a different item', async () => {
    fixture.state.selection = { kind: 'trigger' };
    render(<AutomationEditorInspectorPanel />);
    await choose('Item', 'Song');
    expect((screen.getByRole('combobox', { name: 'Slide' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add trigger' }) as HTMLButtonElement).disabled).toBe(true);
    await choose('Item', 'Deck');
    await choose('Slide', 'Slide 2');
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    expect(fixture.createBinding).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'slide2' }));
  }, 30000);

  it('sets a trigger for a time of day, with the days it runs on', async () => {
    fixture.state.selection = { kind: 'trigger' };
    const view = render(<AutomationEditorInspectorPanel />);
    await choose('When', 'Clock reaches a time');
    fireEvent.change(screen.getByLabelText('Time', { selector: 'input' }), { target: { value: '13:00' } });
    const days = within(screen.getByRole('group', { name: 'Days' })).getAllByRole('button');
    for (const day of days) if (day.getAttribute('aria-label') !== 'Sunday') fireEvent.click(day);
    const add = screen.getByRole('button', { name: 'Add trigger' }) as HTMLButtonElement;
    fireEvent.click(add);
    const added = { triggerType: 'clock.time' as const, sourceId: null, targetType: 'automation' as const, targetId: 'demo', config: { time: '13:00', days: [0] } };
    expect(fixture.createBinding).toHaveBeenCalledExactlyOnceWith(added);
    fixture.bindings = [{ ...added, id: 'one', enabled: true, createdAt: '', updatedAt: '' }];
    view.rerender(<AutomationEditorInspectorPanel />);
    expect(screen.getByText('Sunday').parentElement?.textContent).toBe('1:00 PMSunday');
    expect(add.disabled).toBe(true);
    fireEvent.click(days[0]);
    expect(add.disabled).toBe(true);
    fireEvent.click(days[1]);
    expect(add.disabled).toBe(false);
  }, 30000);

  it('offers only timers that can do it, and takes the time as a timer shows it', async () => {
    fixture.state.selection = { kind: 'trigger' };
    render(<AutomationEditorInspectorPanel />);
    await choose('When', 'Timer starts');
    fireEvent.click(screen.getByRole('combobox', { name: 'Timer' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Sermon', 'Stopwatch']);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await choose('When', 'Timer reaches a time');
    expect((screen.getByRole('button', { name: 'Add trigger' }) as HTMLButtonElement).disabled).toBe(true);
    await choose('Timer', 'Sermon');
    const left = screen.getByLabelText('Time left');
    fireEvent.change(left, { target: { value: '5:00' } });
    fireEvent.blur(left);
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    expect(fixture.createBinding).toHaveBeenCalledExactlyOnceWith({ triggerType: 'timer.reached', sourceId: 'sermon', targetType: 'automation', targetId: 'demo', config: { seconds: 300 } });
  }, 30000);

  it('starts an output trigger on any stream, and offers every kind of trigger and cue once', async () => {
    expect(TRIGGER_GROUPS.flatMap(({ kinds }) => kinds).sort()).toEqual([...TRIGGER_TYPES].sort());
    expect(CUE_GROUPS.flatMap(({ kinds }) => kinds).sort()).toEqual([...CUE_KINDS].sort());
    fixture.state.selection = { kind: 'trigger' };
    render(<AutomationEditorInspectorPanel />);
    await choose('When', 'Stream or recording starts');
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    expect(fixture.createBinding).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ triggerType: 'output.started', sourceId: 'stream', config: {} }));
  }, 30000);

  it('names what each new trigger waits for on its card', () => {
    const base = { id: 'binding', targetType: 'automation' as const, targetId: 'demo', enabled: true, createdAt: '', updatedAt: '' };
    const card = (binding: Pick<TriggerBinding, 'triggerType' | 'sourceId' | 'config'>) => {
      fixture.bindings = [{ ...base, ...binding }];
      const view = render(<AutomationEditorFlowCanvas />);
      const text = view.container.querySelector('[data-flow-key="trigger"]')?.textContent;
      view.unmount();
      return text;
    };
    expect(card({ triggerType: 'clock.time', sourceId: null, config: { time: '10:30', days: [0, 6] } })).toBe('When clock reaches a time10:30 AM · Weekends');
    expect(card({ triggerType: 'timer.reached', sourceId: 'sermon', config: { seconds: 300 } })).toBe('When timer reaches a timeSermon · At 5:00');
    expect(card({ triggerType: 'item.live', sourceId: 'deck', config: {} })).toBe('When item goes liveDeck');
    expect(card({ triggerType: 'media.ended', sourceId: 'gone', config: {} })).toBe('When media plays to the endMissing media');
    // This computer has not said what its scenes are yet.
    expect(card({ triggerType: 'scene.live', sourceId: 'scene', config: { name: 'Camera' } })).toBe('When scene goes on ProgramCamera');
  });

  it('offers cue and flow steps through the same add menu', () => {
    const add = vi.fn();
    const entries = addStepEntries(add);
    const cue = entries.find((entry) => 'id' in entry && entry.id === 'Show');
    if (!cue || !('children' in cue) || !cue.children) throw new Error('Missing cue choices');
    const overlay = cue.children.find((entry) => 'id' in entry && entry.id === 'overlay.activate');
    if (!overlay || !('onSelect' in overlay)) throw new Error('Missing overlay action');
    overlay.onSelect?.();
    const decision = entries.find((entry) => 'id' in entry && entry.id === 'decision');
    if (!decision || !('onSelect' in decision)) throw new Error('Missing decision action');
    decision.onSelect?.();
    expect(add.mock.calls).toEqual([[{ kind: 'cue', cueKind: 'overlay.activate' }], [{ kind: 'decision' }]]);
  });

  it('protects populated branches and decisions when removing them', async () => {
    const { result } = renderHook(useConfirmRemoveStep);
    await act(async () => { await result.current.removeStep('decision'); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this decision?' }));
    expect(fixture.actions.removeStep).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    await act(async () => { await result.current.removeBranch('parallel', 'b1'); });
    expect(fixture.actions.removeBranch).toHaveBeenCalledWith('parallel', 'b1');
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove Branch 1?' }));
  });
});

describe('adding from a flow context menu', () => {
  it('inserts into the selected path rather than the root list', async () => {
    const view = render(<AutomationEditorFlowCanvas />);
    const path = view.container.querySelector('[data-flow-key="path:decision:p2"]');
    if (!path) throw new Error('Missing decision path');
    fireEvent.contextMenu(path);
    fireEvent.click(await screen.findByText('Add step after'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Wait' }));
    await waitFor(() => expect(fixture.actions.addStep).toHaveBeenCalledWith(
      { kind: 'path', stepId: 'decision', pathId: 'p2' }, 0, { kind: 'wait' },
    ));
  }, 30000);
});

describe('property panel boundaries', () => {
  it('changes path conditions while preserving the time across midnight', async () => {
    const change = vi.fn();
    render(<PathFields when={{ kind: 'before', time: '23:15' }} onChange={change} />);
    await choose('When', 'Between');
    expect(change).toHaveBeenCalledWith({ kind: 'between', from: '23:15', to: '00:15' });
  }, 30000);

  it('updates the wait unit when its duration changes outside the field', () => {
    const view = render(<WaitFields durationMs={1000} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Unit' }).textContent).toContain('seconds');
    view.rerender(<WaitFields durationMs={90000} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Unit' }).textContent).toContain('minutes');
    expect((screen.getByRole('spinbutton', { name: 'Duration' }) as HTMLInputElement).value).toBe('1.5');
  });

  it('protects the last decision path and confirms removal of populated paths', async () => {
    fixture.state.selection = { kind: 'step', stepId: 'decision' };
    const view = render(<AutomationEditorInspectorPanel />);
    const remove = screen.getAllByRole('button', { name: 'Remove path' });
    expect(remove).toHaveLength(2);
    fireEvent.click(remove[0]);
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
    expect(fixture.actions.removePath).not.toHaveBeenCalled();
    fixture.state.steps = [{ ...decision, paths: [decision.paths[0]] }];
    view.rerender(<AutomationEditorInspectorPanel />);
    expect((screen.getByRole('button', { name: 'Remove path' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('handles scope updates and a failed settings write', async () => {
    render(<AutomationEditorInspectorPanel />);
    fixture.updateFields.mockRejectedValueOnce(new Error('Automation removed'));
    await choose('Scope', 'Slide (stops when leaving the slide)');
    expect(fixture.updateFields).toHaveBeenCalledWith('demo', { scopeLevel: 'slide' });
  }, 30000);
});

describe('flow viewport behavior', () => {
  it('fits a wide flow to the viewport and clears selection on the canvas', () => {
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(700);
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500);
    try {
      const view = render(<AutomationEditorFlowCanvas />);
      const zoom = screen.getByRole('button', { name: 'Zoom to 100%' });
      expect(Number.parseInt(zoom.textContent ?? '', 10)).toBeLessThan(100);
      fireEvent.click(zoom);
      expect(zoom.textContent).toBe('100%');
      fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
      expect(Number.parseInt(zoom.textContent ?? '', 10)).toBeLessThan(100);
      const background = view.container.querySelector('.min-w-max');
      if (!background) throw new Error('Missing canvas background');
      fireEvent.click(background);
      expect(fixture.actions.select).toHaveBeenCalledWith(null);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it('shows stopped steps and ignores context menus while a run is active', () => {
    fixture.state.isRunning = true;
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: 1000, endedAt: 2000,
      outcome: 'cancelled', steps: { w1: { status: 'stopped' } }, paths: {} };
    const view = render(<AutomationEditorFlowCanvas />);
    expect(screen.getByRole('img', { name: 'Stopped' })).toBeTruthy();
    const wait = view.container.querySelector('[data-flow-key="step:w1"]');
    if (!wait) throw new Error('Missing wait');
    fireEvent.contextMenu(wait);
    expect(screen.queryByText('Add step after')).toBeNull();
  });
});

describe('editor keyboard reordering', () => {
  it('moves an outline step within its own list', async () => {
    fixture.state.steps = [{ id: 'one', kind: 'wait', durationMs: 1000 }, { id: 'two', kind: 'wait', durationMs: 2000 }];
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.textContent?.includes('Wait 2 s') && !this.textContent?.includes('Wait 1 s') ? 90 : 0;
      return new DOMRect(0, top, 100, 80);
    });
    try {
      render(<AutomationEditorStepsPanel />);
      const first = screen.getByRole('button', { name: 'Wait 1 s' });
      first.focus();
      fireEvent.keyDown(first, { key: ' ', code: 'Space' });
      await waitFor(() => expect(first.getAttribute('aria-pressed')).toBe('true'));
      fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      await waitFor(() => expect(fixture.actions.reorderSteps).toHaveBeenCalledWith({ kind: 'root' }, ['two', 'one']));
    } finally {
      rect.mockRestore();
    }
  }, 30000);

  it('persists a reordered automation list', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const name = this.textContent?.trim();
      const top = name === 'Other' ? 90 : name === 'Third' ? 180 : 0;
      return new DOMRect(0, top, 100, 80);
    });
    try {
      render(<AutomationList automations={fixture.state.automations} currentAutomationId={null}
        onSelect={vi.fn()} onDuplicate={vi.fn()} onDelete={vi.fn()} />);
      const first = screen.getByRole('button', { name: 'Demo' });
      first.focus();
      fireEvent.keyDown(first, { key: ' ', code: 'Space' });
      await waitFor(() => expect(first.getAttribute('aria-pressed')).toBe('true'));
      fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      await waitFor(() => expect(fixture.reorderAutomation).toHaveBeenCalledWith('demo', 1));
    } finally {
      rect.mockRestore();
    }
  }, 30000);
});

describe('editor recovery and nested settings', () => {
  it('edits waits and both ends of a between condition in the property panel', () => {
    fixture.state.selection = { kind: 'step', stepId: 'w1' };
    const view = render(<AutomationEditorInspectorPanel />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Duration' }), { target: { value: '4' } });
    expect(fixture.actions.updateWait).toHaveBeenCalledWith('w1', 4000);
    fixture.state.selection = { kind: 'path', stepId: 'decision', pathId: 'p2' };
    view.rerender(<AutomationEditorInspectorPanel />);
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '13:00' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '16:00' } });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p2', { kind: 'between', from: '13:00', to: '15:00' });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p2', { kind: 'between', from: '14:00', to: '16:00' });
  });

  it('confirms removal of populated paths and branches from their inspectors', async () => {
    fixture.state.selection = { kind: 'step', stepId: 'decision' };
    const view = render(<AutomationEditorInspectorPanel />);
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove path' })[0]);
    await waitFor(() => expect(fixture.actions.removePath).toHaveBeenCalledWith('decision', 'p1'));
    fixture.state.selection = { kind: 'step', stepId: 'parallel' };
    view.rerender(<AutomationEditorInspectorPanel />);
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove branch' })[0]);
    await waitFor(() => expect(fixture.actions.removeBranch).toHaveBeenCalledWith('parallel', 'b1'));
  });

  it('selects the trigger from the automation properties and outline', () => {
    const view = render(<AutomationEditorInspectorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    expect(fixture.actions.select).toHaveBeenCalledWith({ kind: 'trigger' });
    view.unmount();
    render(<AutomationEditorStepsPanel />);
    fireEvent.click(screen.getByText('Choose a trigger'));
    expect(fixture.actions.select).toHaveBeenCalledTimes(2);
  });

  it('displays fallback trigger sources for deleted slides', () => {
    const binding = { id: 'binding', triggerType: 'slide.take' as const, sourceId: 'deleted', targetType: 'automation' as const,
      targetId: 'demo', config: {}, enabled: true, createdAt: '', updatedAt: '' };
    fixture.bindings = [binding, { ...binding, id: 'startup', triggerType: 'app.startup', sourceId: null }];
    fixture.state.selection = { kind: 'trigger' };
    render(<AutomationEditorInspectorPanel />);
    expect(screen.getByText('Take').parentElement?.textContent).toContain('Missing slide');
    expect(screen.getByText('Startup').parentElement?.textContent).toContain('App');
  });

  it('reports a stopped clock without leaving its interval running', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const { result, rerender, unmount } = renderHook(({ active }) => useNow(active), { initialProps: { active: true } });
      act(() => { vi.advanceTimersByTime(200); });
      expect(result.current).toBe(1200);
      rerender({ active: false });
      expect(vi.getTimerCount()).toBe(0);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles a failed run request without starting a second run', () => {
    fixture.actions.runCurrentAutomation.mockRejectedValueOnce(new Error('Automation removed'));
    render(<RunControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    expect(fixture.actions.runCurrentAutomation).toHaveBeenCalledOnce();
  });
});

describe('editor failure recovery', () => {
  it('keeps settings usable when a concurrent deletion rejects changes', async () => {
    fixture.state.currentAutomation = { ...fixture.state.currentAutomation!, scopeLevel: 'item', loopEnabled: true, loopCount: 3 };
    render(<AutomationEditorInspectorPanel />);
    fixture.updateFields.mockRejectedValueOnce(new Error('Removed'));
    await choose('On scope exit', 'Keep running');
    fixture.updateFields.mockRejectedValueOnce(new Error('Removed'));
    await choose('Loop', 'Run once');
    fixture.updateFields.mockRejectedValueOnce(new Error('Removed'));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Max loops' }), { target: { value: '' } });
    await waitFor(() => expect(fixture.updateFields).toHaveBeenCalledWith('demo', { loopCount: null }));
    fixture.updateFields.mockRejectedValueOnce(new Error('Removed'));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Max loops' }), { target: { value: '2' } });
    await waitFor(() => expect(fixture.updateFields).toHaveBeenCalledWith('demo', { loopCount: 2 }));
  }, 30000);

  it('handles trigger creation and removal racing a deleted binding', async () => {
    fixture.state.selection = { kind: 'trigger' };
    const view = render(<AutomationEditorInspectorPanel />);
    fixture.createBinding.mockRejectedValueOnce(new Error('Removed'));
    fireEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
    await waitFor(() => expect(fixture.createBinding).toHaveBeenCalled());
    fixture.bindings = [{ id: 'binding', triggerType: 'slide.activate', sourceId: 'slide1', targetType: 'automation',
      targetId: 'demo', config: {}, enabled: true, createdAt: '', updatedAt: '' }];
    view.rerender(<AutomationEditorInspectorPanel />);
    fixture.deleteBinding.mockRejectedValueOnce(new Error('Removed'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove trigger' }));
    await waitFor(() => expect(fixture.deleteBinding).toHaveBeenCalledWith('binding'));
  });
});

describe('editor flow details', () => {
  it('adds after the trigger at the start of the root flow', async () => {
    const view = render(<AutomationEditorFlowCanvas />);
    const trigger = view.container.querySelector('[data-flow-key="trigger"]');
    if (!trigger) throw new Error('Missing trigger');
    fireEvent.contextMenu(trigger);
    fireEvent.click(await screen.findByText('Add step after'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Parallel' }));
    await waitFor(() => expect(fixture.actions.addStep).toHaveBeenCalledWith({ kind: 'root' }, 0, { kind: 'parallel' }));
  }, 30000);

  it('edits the time and start of a path from the canvas', () => {
    fixture.state.editingKey = 'path:decision:p1';
    const view = render(<AutomationEditorFlowCanvas />);
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '12:30' } });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p1', { kind: 'before', time: '12:30' });
    fixture.state.editingKey = 'path:decision:p2';
    view.rerender(<AutomationEditorFlowCanvas />);
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '13:00' } });
    expect(fixture.actions.updatePath).toHaveBeenCalledWith('decision', 'p2', { kind: 'between', from: '13:00', to: '15:00' });
  }, 30000);

  it('describes cues in the outline and marks a running cue', () => {
    fixture.state.steps = [{ id: 'cue', kind: 'cue', cueKind: 'overlay.activate', payload: { overlayId: 'overlay' }, failurePolicy: 'continue' }];
    fixture.state.run = { runId: 'run', automationId: 'demo', startedAt: 1000, endedAt: null, outcome: null,
      steps: { cue: { status: 'running' } }, paths: {} };
    fixture.state.isRunning = true;
    const view = render(<AutomationEditorFlowCanvas />);
    expect(screen.getByRole('img', { name: 'Running' })).toBeTruthy();
    view.unmount();
    render(<AutomationEditorStepsPanel />);
    expect(screen.getByText(/Activate overlay.*Lower third/)).toBeTruthy();
  });
});
