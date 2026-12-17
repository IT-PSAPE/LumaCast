import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftStep } from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-draft';
import { AutomationEditorStepsPanel } from '../../../../../../apps/cast/renderer/screens/automation-editor/steps-panel';

interface SortedList { items: DraftStep[]; commit: (change: { orderedIds: string[] }) => void; disabled?: boolean }

const mocks = vi.hoisted(() => ({
  automation: { id: 'automation' } as { id: string } | null,
  steps: [] as unknown[],
  selection: null as unknown,
  isRunning: false,
  bindings: [] as unknown[],
  select: vi.fn(),
  reorderSteps: vi.fn(),
  lists: [] as unknown[],
  dragged: [] as { id: string; disabled: boolean | undefined }[],
}));

vi.mock('../../../../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: { currentAutomation: mocks.automation, steps: mocks.steps, selection: mocks.selection, isRunning: mocks.isRunning },
    actions: { select: mocks.select, reorderSteps: mocks.reorderSteps },
  }),
}));
vi.mock('@renderer/features/automation', async () => ({
  ...await import('@renderer/features/automation/flow-layout'),
  ...await import('@renderer/features/automation/cue-icons'),
  useAutomation: () => ({ actions: { getBindingsForAutomation: () => mocks.bindings } }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ overlays: [], stages: [], mediaAssets: [], automations: [] }),
}));
vi.mock('@renderer/components/layout/sortable-list', () => ({
  SortableList: { Root: ({ children }: { children: ReactNode }) => <>{children}</> },
  useSortableItem: (id: string, disabled?: boolean) => {
    mocks.dragged.push({ id, disabled });
    return { containerRef: () => undefined, containerStyle: {}, handleProps: { 'data-drag': id } };
  },
  useSortableOrder: (options: SortedList & { items: DraftStep[] }) => {
    mocks.lists.push(options);
    return { items: options.items, dnd: { ids: [], activeId: null, disabled: Boolean(options.disabled), onKeyboardMoveToIndex: vi.fn(), onDragStart: vi.fn(), onDragEnd: vi.fn(), onDragCancel: vi.fn() } };
  },
}));

const cue = (id: string): DraftStep => ({ id, kind: 'cue', cueKind: 'overlay.clearAll', payload: {}, failurePolicy: 'continue' });
const wait = (id: string, durationMs = 500): DraftStep => ({ id, kind: 'wait', durationMs });

const tree: DraftStep[] = [
  cue('first'),
  { id: 'parallel', kind: 'parallel', branches: [{ id: 'b1', steps: [wait('w1'), cue('second')] }, { id: 'b2', steps: [] }] },
  { id: 'decision', kind: 'decision', paths: [{ id: 'early', when: { kind: 'before', time: '11:00' }, steps: [wait('w2', 8000)] }], otherwise: [wait('w3', 2000)] },
];

const rows = () => screen.getAllByRole('button').map((row) => row.textContent);
const row = (name: string | RegExp) => screen.getByRole('button', { name });
const listOf = (...ids: string[]) => (mocks.lists as SortedList[]).find((list) => list.items.map((step) => step.id).join() === ids.join())!;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.automation = { id: 'automation' };
  mocks.steps = tree;
  mocks.selection = null;
  mocks.isRunning = false;
  mocks.bindings = [];
  mocks.lists = [];
  mocks.dragged = [];
});
afterEach(cleanup);

describe('AutomationEditorStepsPanel', () => {
  it('says so when no automation is open', () => {
    mocks.automation = null;
    render(<AutomationEditorStepsPanel />);
    expect(screen.getByText('No automation selected.')).toBeInTheDocument();
  });

  it('always has the trigger row, which asks for a trigger until there is one', () => {
    mocks.steps = [];
    render(<AutomationEditorStepsPanel />);
    expect(rows()).toEqual(['Choose a trigger']);
  });

  it('names the trigger by when it fires', () => {
    mocks.steps = [];
    mocks.bindings = [{ id: 'one', triggerType: 'slide.take' }, { id: 'two', triggerType: 'slide.exit' }];
    render(<AutomationEditorStepsPanel />);
    expect(rows()).toEqual(['Slide is taken']);
  });

  it('lists the trigger, then the steps in the order they run, with branches and paths', () => {
    render(<AutomationEditorStepsPanel />);
    expect(rows()).toEqual([
      'Choose a trigger',
      'Clear all overlays',
      'Parallel',
      'Branch 1',
      'Wait 0.5 s',
      'Clear all overlays',
      'Branch 2',
      'Decision',
      expect.stringMatching(/^Before /),
      'Wait 8 s',
      'Otherwise',
      'Wait 2 s',
    ]);
  });

  it('nests each level one step in', () => {
    render(<AutomationEditorStepsPanel />);
    const depth = (name: string) => {
      let level = 0;
      for (let node = row(name).parentElement; node && !node.hasAttribute('data-ui-region'); node = node.parentElement) {
        if (node.className.includes('pl-3')) level += 1;
      }
      return level;
    };
    expect([depth('Parallel'), depth('Branch 1'), depth('Wait 0.5 s'), depth('Wait 8 s')]).toEqual([0, 1, 2, 2]);
  });

  it('selects what is clicked', () => {
    render(<AutomationEditorStepsPanel />);

    fireEvent.click(row('Choose a trigger'));
    expect(mocks.select).toHaveBeenLastCalledWith({ kind: 'trigger' });
    fireEvent.click(row('Wait 0.5 s'));
    expect(mocks.select).toHaveBeenLastCalledWith({ kind: 'step', stepId: 'w1' });
    fireEvent.click(row(/^Before /));
    expect(mocks.select).toHaveBeenLastCalledWith({ kind: 'path', stepId: 'decision', pathId: 'early' });
    fireEvent.click(row('Otherwise'));
    expect(mocks.select).toHaveBeenLastCalledWith({ kind: 'path', stepId: 'decision', pathId: 'otherwise' });
  });

  it('selects the parallel when one of its branches is clicked', () => {
    render(<AutomationEditorStepsPanel />);
    fireEvent.click(row('Branch 2'));
    expect(mocks.select).toHaveBeenLastCalledWith({ kind: 'step', stepId: 'parallel' });
  });

  it.each([
    [{ kind: 'trigger' }, 'Choose a trigger'],
    [{ kind: 'step', stepId: 'second' }, 'Clear all overlays'],
    [{ kind: 'step', stepId: 'parallel' }, 'Parallel'],
    [{ kind: 'path', stepId: 'decision', pathId: 'otherwise' }, 'Otherwise'],
  ])('marks the row for %j as selected', (selection, name) => {
    mocks.selection = selection;
    render(<AutomationEditorStepsPanel />);
    const current = screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'true');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(name);
  });

  it('does not mark a branch as selected with its parallel', () => {
    mocks.selection = { kind: 'step', stepId: 'parallel' };
    render(<AutomationEditorStepsPanel />);
    expect(row('Branch 1')).not.toHaveAttribute('aria-current');
  });

  it('only lets steps be dragged, each within its own list', () => {
    render(<AutomationEditorStepsPanel />);
    expect(new Set(mocks.dragged.map((entry) => entry.id))).toEqual(new Set(['first', 'parallel', 'decision', 'w1', 'second', 'w2', 'w3']));
  });

  it('reorders the list a step is in', () => {
    render(<AutomationEditorStepsPanel />);

    listOf('first', 'parallel', 'decision').commit({ orderedIds: ['decision', 'first', 'parallel'] });
    expect(mocks.reorderSteps).toHaveBeenLastCalledWith({ kind: 'root' }, ['decision', 'first', 'parallel']);

    listOf('w1', 'second').commit({ orderedIds: ['second', 'w1'] });
    expect(mocks.reorderSteps).toHaveBeenLastCalledWith({ kind: 'branch', stepId: 'parallel', branchId: 'b1' }, ['second', 'w1']);

    listOf('w2').commit({ orderedIds: ['w2'] });
    expect(mocks.reorderSteps).toHaveBeenLastCalledWith({ kind: 'path', stepId: 'decision', pathId: 'early' }, ['w2']);

    listOf('w3').commit({ orderedIds: ['w3'] });
    expect(mocks.reorderSteps).toHaveBeenLastCalledWith({ kind: 'path', stepId: 'decision', pathId: 'otherwise' }, ['w3']);
  });

  it('turns dragging off while the automation runs', () => {
    mocks.isRunning = true;
    render(<AutomationEditorStepsPanel />);
    expect((mocks.lists as SortedList[]).every((list) => list.disabled)).toBe(true);
    expect(mocks.dragged.every((entry) => entry.disabled)).toBe(true);
    expect(document.querySelector('[data-drag]')).toBeNull();
  });

  it('keeps the outline region name', () => {
    const { container } = render(<AutomationEditorStepsPanel />);
    expect(container.querySelector('[data-ui-region="steps-panel"]')).not.toBeNull();
  });
});
