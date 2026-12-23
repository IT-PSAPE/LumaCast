// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_OFF, type SessionState } from '@lumacast/protocol';
import { useSessionStore } from '@renderer/contexts/session/session-store';
import { AutomationEditorFlowCanvas } from '../../../apps/cast/renderer/screens/automation-editor/flow-canvas';

const fixture = vi.hoisted(() => ({
  running: false,
  steps: [
    { id: 'decision', kind: 'decision', paths: [{ id: 'path', when: { kind: 'before', time: '12:00' }, steps: [] }], otherwise: [] },
    { id: 'wait', kind: 'wait', durationMs: 1000 },
  ],
  removeStep: vi.fn(),
  removePath: vi.fn(),
  select: vi.fn(),
  editLabel: vi.fn(),
  addStep: vi.fn(),
  duplicateStep: vi.fn(),
}));

vi.mock('@lumacast/ui', async () => {
  const { createElement } = await import('react');
  const { cn } = await import('../../../packages/ui/src/cn');
  const { cv } = await import('../../../packages/ui/src/cv');
  return {
    cn, cv,
    ScrollArea: ({ children, viewportRef }: { children: import('react').ReactNode; viewportRef: import('react').Ref<HTMLDivElement> }) =>
      createElement('div', { ref: viewportRef }, children),
    Tooltip: ({ children }: { children: import('react').ReactNode }) => children,
    PointContextMenu: () => null,
    usePointContextMenu: () => ({ open: false, position: null, show: vi.fn(), close: vi.fn() }),
  };
});
vi.mock('../../../apps/cast/renderer/features/automation', async () => ({
  ...await import('../../../apps/cast/renderer/features/automation/flow-layout'),
  useAutomation: () => ({ state: { bindings: [] } }),
  useCueContext: () => ({}),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({}) }));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: {
      currentAutomation: { id: 'automation', name: 'Automation' },
      steps: fixture.steps, selection: null, editingKey: null, run: null, isRunning: fixture.running,
    },
    actions: { select: fixture.select, editLabel: fixture.editLabel, addStep: fixture.addStep, duplicateStep: fixture.duplicateStep },
  }),
}));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/use-confirm-remove-step', () => ({
  useConfirmRemoveStep: () => ({ removeStep: fixture.removeStep, removePath: fixture.removePath }),
}));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/add-step-menu', async () => {
  const { createElement } = await import('react');
  return {
    AddStepMenu: ({ open }: { open: boolean }) => createElement('button', { 'aria-label': 'Add step', 'data-open': String(open) }),
    addStepEntries: () => [],
  };
});
vi.mock('../../../apps/cast/renderer/screens/automation-editor/flow-zoom', async () => {
  const { createElement } = await import('react');
  return {
    clampZoom: (value: number) => value,
    FlowZoom: ({ zoom }: { zoom: number }) => createElement('output', { 'data-testid': 'zoom' }, zoom),
  };
});
vi.mock('../../../apps/cast/renderer/screens/automation-editor/run-controls', () => ({ RunControls: () => null }));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/path-fields', () => ({ PathFields: () => null }));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/wait-fields', () => ({ WaitFields: () => null }));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/step-icon', () => ({
  DecisionIcon: () => null, ParallelIcon: () => null, StepIcon: () => null, TriggerIcon: () => null, WaitIcon: () => null,
}));
vi.mock('../../../apps/cast/renderer/screens/automation-editor/use-trigger-sources', () => ({
  useTriggerSources: () => ({ describeOnCard: () => '' }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.running = false;
});
afterEach(cleanup);

function key(node: Element, options: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true, ...options });
  fireEvent(node, event);
  return event.defaultPrevented;
}

function node(container: HTMLElement, key: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-flow-key="${key}"]`);
  if (!element) throw new Error(`Missing flow node ${key}`);
  return element;
}

it('removes a focused step only with an unmodified key', () => {
  const { container } = render(<AutomationEditorFlowCanvas />);
  const wait = node(container, 'step:wait');
  wait.focus();
  expect(key(wait, { key: 'Backspace', ctrlKey: true })).toBe(false);
  expect(key(wait, { key: 'Delete', shiftKey: true })).toBe(false);
  expect(key(wait, { key: 'Backspace', ctrlKey: true, shiftKey: true })).toBe(false);
  expect(key(wait, { key: 'Backspace', metaKey: true, shiftKey: true })).toBe(false);
  expect(fixture.removeStep).not.toHaveBeenCalled();
  expect(fixture.removePath).not.toHaveBeenCalled();
  expect(key(wait)).toBe(true);
  expect(fixture.removeStep).toHaveBeenCalledWith('wait');
});

it('names who controls Automation above the flow, not over it', () => {
  useSessionStore.setState({ session: {
    phase: 'active', selfId: 'ben', connection: 'connected',
    roster: { hostId: 'ana', members: [{ id: 'ana', name: 'Ana', joinOrder: 0 }, { id: 'ben', name: 'Ben', joinOrder: 1 }], owners: { show: 'ana', stream: 'ana', automation: 'ana' } },
  } as unknown as SessionState });
  try {
    const { container, getByRole } = render(<AutomationEditorFlowCanvas />);
    expect(container.textContent).toContain('Ana controls Automation');
    expect(getByRole('group', { name: 'Automation flow' }).textContent).not.toContain('Ana');
  } finally {
    useSessionStore.setState({ session: SESSION_OFF });
  }
});

it('removes a path when the decision has more than the minimum', () => {
  const decision = fixture.steps[0];
  if (!decision.paths) throw new Error('Expected decision paths');
  decision.paths.push({ id: 'second', when: { kind: 'before', time: '13:00' }, steps: [] });
  try {
    const { container } = render(<AutomationEditorFlowCanvas />);
    expect(key(node(container, 'path:decision:path'))).toBe(true);
    expect(fixture.removePath).toHaveBeenCalledWith('decision', 'path');
  } finally {
    decision.paths.pop();
  }
});

it('protects the trigger, Otherwise and minimum paths, and all nodes while running', () => {
  const view = render(<AutomationEditorFlowCanvas />);
  for (const id of ['trigger', 'path:decision:otherwise', 'path:decision:path']) {
    expect(key(node(view.container, id))).toBe(true);
  }
  expect(fixture.removeStep).not.toHaveBeenCalled();
  expect(fixture.removePath).not.toHaveBeenCalled();
  fixture.running = true;
  view.rerender(<AutomationEditorFlowCanvas />);
  expect(key(node(view.container, 'step:wait'))).toBe(true);
  expect(fixture.removeStep).not.toHaveBeenCalled();
});

it('duplicates the focused step, opens Add after it, focuses the trigger and fits the flow', () => {
  const { container, getByTestId } = render(<AutomationEditorFlowCanvas />);
  const wait = node(container, 'step:wait');
  wait.focus();
  expect(key(wait, { key: 'd', ctrlKey: true, shiftKey: true })).toBe(false);
  expect(key(wait, { key: 'd', ctrlKey: true, metaKey: true })).toBe(false);
  expect(fixture.duplicateStep).not.toHaveBeenCalled();
  expect(key(wait, { key: 'd', ctrlKey: true })).toBe(true);
  expect(fixture.duplicateStep).toHaveBeenCalledWith('wait');
  expect(key(wait, { key: 'a' })).toBe(true);
  expect(container.querySelectorAll('[data-open="true"]')).toHaveLength(1);
  expect(key(wait, { key: 't' })).toBe(true);
  expect(fixture.select).toHaveBeenCalledWith({ kind: 'trigger' });
  expect(document.activeElement).toBe(node(container, 'trigger'));
  expect(key(wait, { key: 'f' })).toBe(true);
  expect(Number(getByTestId('zoom').textContent)).not.toBe(1);
});

it('blocks edit shortcuts while running and rejects modified activation', () => {
  fixture.running = true;
  const { container } = render(<AutomationEditorFlowCanvas />);
  const wait = node(container, 'step:wait');
  expect(key(wait, { key: 'd', ctrlKey: true })).toBe(true);
  expect(key(wait, { key: 'a' })).toBe(true);
  expect(key(wait, { key: ' ', ctrlKey: true })).toBe(true);
  expect(key(wait, { key: 'Enter', shiftKey: true })).toBe(true);
  expect(fixture.duplicateStep).not.toHaveBeenCalled();
  expect(container.querySelector('[data-open="true"]')).toBeNull();
});
