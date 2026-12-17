import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Automation, AutomationRunView, AutomationStep, Cue, TriggerBinding } from '@lumacast/automation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationEditorFlowCanvas } from '../../../../../../apps/cast/renderer/screens/automation-editor/flow-canvas';
import { AutomationEditorScreenProvider, useAutomationEditorScreen } from '../../../../../../apps/cast/renderer/screens/automation-editor/screen-context';

const mocks = vi.hoisted(() => ({
  automations: [] as unknown[],
  currentAutomationId: 'a' as string | null,
  bindings: [] as unknown[],
  run: null as unknown,
  confirm: vi.fn(),
  setAutomationSteps: vi.fn(),
  runAutomation: vi.fn(),
  stopAutomation: vi.fn(),
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));
vi.mock('@renderer/features/automation', async () => ({
  ...await import('@renderer/features/automation/flow-layout'),
  ...await import('@renderer/features/automation/cue-icons'),
  useAutomation: () => ({
    state: { automations: mocks.automations, currentAutomationId: mocks.currentAutomationId, bindings: mocks.bindings },
    actions: {
      setCurrentAutomationId: vi.fn(),
      updateAutomationFields: vi.fn(),
      deleteAutomation: vi.fn(),
      setAutomationSteps: mocks.setAutomationSteps,
      ensureCue: async (draft: { kind: string; payload: unknown }) => cues.find((cue) => cue.kind === (draft.kind) && JSON.stringify(cue.payload) === JSON.stringify(draft.payload)),
      runAutomation: mocks.runAutomation,
      stopAutomation: mocks.stopAutomation,
      clearAutomationRun: vi.fn(),
    },
  }),
  useAutomationRun: () => mocks.run,
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: 'automation-editor' } }) }));

const cues = [
  { id: 'cue-clear', kind: 'overlay.clearAll', payload: {}, failurePolicy: 'continue' },
  { id: 'cue-name', kind: 'overlay.activate', payload: { overlayId: 'o1' }, failurePolicy: 'continue' },
  { id: 'cue-qr', kind: 'overlay.activate', payload: { overlayId: 'o2' }, failurePolicy: 'continue' },
] as unknown as Cue[];
const content = {
  cuesById: new Map(cues.map((cue) => [cue.id, cue])),
  overlays: [{ id: 'o1', name: 'Speaker Name' }, { id: 'o2', name: 'Giving QR' }],
  stages: [],
  mediaAssets: [],
  automations: [],
  presentations: [{ id: 'p1', title: 'Built to Last' }],
  lyrics: [],
  slidesForItemRef: () => [{ id: 'slide-1' }, { id: 'slide-2' }],
};
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => content }));

const STEPS: AutomationStep[] = [
  {
    id: 'par',
    kind: 'parallel',
    branches: [
      { id: 'b1', steps: [{ id: 'clear', kind: 'cue', cueId: 'cue-clear' }, { id: 'wait', kind: 'wait', durationMs: 8000 }] },
      { id: 'b2', steps: [{ id: 'name', kind: 'cue', cueId: 'cue-name' }] },
    ],
  },
  {
    id: 'dec',
    kind: 'decision',
    paths: [{ id: 'early', when: { kind: 'before', time: '11:00' }, steps: [{ id: 'qr', kind: 'cue', cueId: 'cue-qr' }] }],
    otherwise: [],
  },
];

function automation(steps: AutomationStep[]): Automation {
  return { id: 'a', name: 'Start of message', description: '', steps } as unknown as Automation;
}

const binding = (id: string, sourceId: string | null, triggerType = 'slide.take'): TriggerBinding => ({ id, sourceId, triggerType, targetType: 'automation', targetId: 'a' }) as unknown as TriggerBinding;

/** What the property panel would be about, and the steps as they are now. */
function Probe() {
  const { state } = useAutomationEditorScreen();
  return <output data-testid="probe">{JSON.stringify({ selection: state.selection, steps: state.steps })}</output>;
}
const probe = () => JSON.parse(screen.getByTestId('probe').textContent ?? '') as { selection: unknown; steps: Array<{ id: string; kind: string; branches: Array<{ steps: Array<{ kind: string; durationMs?: number }> }> }> };

const tree = () => <AutomationEditorScreenProvider><AutomationEditorFlowCanvas /><Probe /></AutomationEditorScreenProvider>;

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
  mocks.automations = [automation(STEPS)];
  mocks.currentAutomationId = 'a';
  mocks.bindings = [binding('t1', 'slide-1')];
  mocks.run = null;
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.runAutomation.mockReset().mockResolvedValue(undefined);
  mocks.setAutomationSteps.mockReset().mockResolvedValue(undefined);
  mocks.stopAutomation.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('AutomationEditorFlowCanvas', () => {
  it('shows every step, and what starts it', () => {
    render(tree());
    const flow = screen.getByRole('region', { name: 'Start of message steps' });
    const names = within(flow).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent).filter((name) => name !== 'Add step');
    expect(names[0]).toBe('When slide is takenBuilt to Last · Slide 1');
    for (const name of ['Parallel', 'ClearAll overlays', '8 s', 'Activate overlaySpeaker Name', 'When all finish', 'DecisionTime of day', 'Activate overlayGiving QR', 'Otherwise']) expect(names).toContain(name);
    expect(names.some((name) => name?.startsWith('Before '))).toBe(true);
  });

  it('counts further triggers, and asks for one when there are none', () => {
    mocks.bindings = [binding('t1', 'slide-1'), binding('t2', 'slide-2'), binding('t3', null, 'app.startup')];
    const { unmount } = render(tree());
    expect(screen.getByText('Built to Last · Slide 1 and 2 more')).toBeInTheDocument();
    unmount();
    mocks.bindings = [];
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: /Choose a trigger/ }));
    expect(probe().selection).toEqual({ kind: 'trigger' });
  });

  it('says what to do when nothing is open', () => {
    mocks.currentAutomationId = null;
    render(tree());
    expect(screen.getByText('Select an automation to edit')).toBeInTheDocument();
  });

  it('selects a step on click, and nothing on a click beside it', () => {
    render(tree());
    const card = screen.getByRole('button', { name: /Speaker Name/ });
    fireEvent.click(card);
    expect(probe().selection).toEqual({ kind: 'step', stepId: 'name' });
    expect(card).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(card.parentElement!);
    expect(probe().selection).toBeNull();
  });

  it('marks both ends of a parallel as one step', () => {
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'When all finish' }));
    expect(probe().selection).toEqual({ kind: 'step', stepId: 'par' });
    expect(screen.getByRole('button', { name: 'Parallel' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('changes a wait right where it is', async () => {
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: '8 s' }));
    const duration = await screen.findByLabelText('Duration');
    fireEvent.change(duration, { target: { value: '12' } });
    expect(screen.getByRole('button', { name: '12 s' })).toBeInTheDocument();
    expect(probe().steps[0].branches[0].steps[1].durationMs).toBe(12_000);
    fireEvent.keyDown(duration, { key: 'Enter' });
    expect(screen.queryByLabelText('Duration')).toBeNull();
  });

  it('opens the time of a path, and nothing for Otherwise', async () => {
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: /^Before / }));
    expect(await screen.findByLabelText('Time')).toBeInTheDocument();
    expect(probe().selection).toEqual({ kind: 'path', stepId: 'dec', pathId: 'early' });
    fireEvent.click(screen.getByRole('button', { name: 'Otherwise' }));
    expect(screen.queryByLabelText('Time')).toBeNull();
    expect(probe().selection).toEqual({ kind: 'path', stepId: 'dec', pathId: 'otherwise' });
  });

  it('adds a step where the + is, and selects it', async () => {
    mocks.automations = [automation([])];
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Parallel' }));
    const { selection, steps } = probe();
    expect(steps).toMatchObject([{ kind: 'parallel' }]);
    expect(selection).toEqual({ kind: 'step', stepId: steps[0].id });
  });

  it('removes a step with Delete without asking, and asks when steps inside it go too', async () => {
    render(tree());
    fireEvent.keyDown(screen.getByRole('button', { name: /Speaker Name/ }), { key: 'Delete' });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Speaker Name/ })).toBeNull();

    mocks.confirm.mockResolvedValue(false);
    await act(async () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Parallel' }), { key: 'Delete' }); });
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this parallel?', description: 'The 2 steps in its branches will be removed too.' }));
    expect(probe().steps.map((step) => step.kind)).toEqual(['parallel', 'decision']);
  });

  it('keeps the trigger and the last path when Delete is pressed on them', () => {
    render(tree());
    fireEvent.keyDown(screen.getByRole('button', { name: /^When slide is taken/ }), { key: 'Delete' });
    fireEvent.keyDown(screen.getByRole('button', { name: /^Before / }), { key: 'Delete' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Otherwise' }), { key: 'Delete' });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(probe().steps.map((step) => step.kind)).toEqual(['parallel', 'decision']);
  });

  it('offers a step after this one, and removing it, on a right-click', async () => {
    render(tree());
    fireEvent.contextMenu(screen.getByRole('button', { name: /All overlays/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    expect(screen.queryByRole('button', { name: /All overlays/ })).toBeNull();
    expect(probe().steps[0].branches[0].steps.map((step) => step.kind)).toEqual(['wait']);
  });
});

describe('a wait added from a menu', () => {
  it('is ready to type in, whichever menu it came from', async () => {
    render(tree());
    fireEvent.contextMenu(screen.getByRole('button', { name: /Speaker Name/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add step after' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Wait' }));
    await waitFor(() => { expect(screen.getByLabelText('Duration')).toHaveFocus(); });
    expect(probe().steps[0].branches[1].steps.map((step) => step.kind)).toEqual(['cue', 'wait']);
  });
});

describe('a run on the canvas', () => {
  const run = (over: Partial<AutomationRunView>): AutomationRunView => ({ runId: 'r', automationId: 'a', startedAt: 10_000, endedAt: null, outcome: null, steps: {}, paths: {}, ...over });

  it('counts down, says how long it has run, and hides everything that edits', () => {
    vi.useFakeTimers({ now: 13_000 });
    mocks.run = run({ steps: { par: { status: 'running' }, clear: { status: 'done' }, wait: { status: 'running', endsAt: 18_000 } } });
    render(tree());
    expect(screen.getByText('Running 0:03')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '5 s' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add step' })).toBeNull();
    expect(within(screen.getByRole('button', { name: /All overlays/ })).getByRole('img', { name: 'Done' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('Running 0:05')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3 s' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: /All overlays/ }), { key: 'Delete' });
    expect(screen.getByRole('button', { name: /All overlays/ })).toBeInTheDocument();
  });

  it('stops with Cancel or Revert', () => {
    mocks.run = run({});
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    expect(mocks.stopAutomation.mock.calls).toEqual([['a', 'cancel'], ['a', 'revert']]);
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
  });

  it.each([['finished', 'Finished 0:08'], ['failed', 'Failed 0:08'], ['cancelled', 'Cancelled 0:08']] as const)('says how it ended: %s', (outcome, text) => {
    mocks.run = run({ outcome, endedAt: 18_000 });
    render(tree());
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeEnabled();
  });

  it('marks the step that failed', () => {
    mocks.run = run({ steps: { name: { status: 'failed', error: 'Overlay is missing' } } });
    render(tree());
    expect(within(screen.getByRole('button', { name: /Speaker Name/ })).getByRole('img', { name: 'Failed' })).toBeInTheDocument();
  });

  it('runs what is saved as it is, and saves first when something changed', async () => {
    render(tree());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run now' })); });
    expect(mocks.setAutomationSteps).not.toHaveBeenCalled();
    expect(mocks.runAutomation).toHaveBeenCalledWith('a');

    fireEvent.keyDown(screen.getByRole('button', { name: '8 s' }), { key: 'Delete' });
    mocks.runAutomation.mockClear();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and run' })); });
    expect(mocks.setAutomationSteps).toHaveBeenCalledTimes(1);
    expect(mocks.setAutomationSteps.mock.invocationCallOrder[0]).toBeLessThan(mocks.runAutomation.mock.invocationCallOrder[0]);
  });
});
