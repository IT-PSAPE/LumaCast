import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftStep } from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-draft';
import { DecisionInspector } from '../../../../../../apps/cast/renderer/screens/automation-editor/decision-inspector';

type Decision = Extract<DraftStep, { kind: 'decision' }>;

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  steps: [] as unknown[],
  addPath: vi.fn(),
  removePath: vi.fn(),
  updatePath: vi.fn(),
  reorderPaths: vi.fn(),
  commit: null as null | ((change: { orderedIds: string[] }) => void),
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));
vi.mock('@renderer/components/layout/sortable-list', () => ({
  SortableList: { Root: ({ children }: { children: ReactNode }) => <>{children}</> },
  useSortableItem: () => ({ containerRef: () => undefined, containerStyle: {}, handleProps: {} }),
  useSortableOrder: (options: { items: unknown[]; commit: (change: { orderedIds: string[] }) => void }) => {
    mocks.commit = options.commit;
    return { items: options.items, dnd: { ids: [], activeId: null, disabled: false, onKeyboardMoveToIndex: vi.fn(), onDragStart: vi.fn(), onDragEnd: vi.fn(), onDragCancel: vi.fn() } };
  },
}));
vi.mock('../../../../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: { steps: mocks.steps },
    actions: { addPath: mocks.addPath, removePath: mocks.removePath, updatePath: mocks.updatePath, reorderPaths: mocks.reorderPaths },
  }),
}));

const decision = (paths: Decision['paths']): Decision => ({ id: 'decision', kind: 'decision', paths, otherwise: [] });
const before = (id: string, time: string, steps: DraftStep[] = []) => ({ id, when: { kind: 'before' as const, time }, steps });

function open(step: Decision) {
  mocks.steps = [step];
  return render(<DecisionInspector step={step} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('DecisionInspector', () => {
  it('lists a row of fields per path, then Otherwise, which is always last', () => {
    open(decision([before('a', '11:00'), { id: 'b', when: { kind: 'between', from: '12:00', to: '14:00' }, steps: [] }]));

    const group = screen.getByRole('group', { name: 'Paths' });
    expect(within(group).getAllByRole('combobox', { name: 'When' })).toHaveLength(2);
    expect(within(group).getByLabelText('Time')).toHaveValue('11:00');
    expect(within(group).getByLabelText('From')).toHaveValue('12:00');
    expect(within(group).getByLabelText('To')).toHaveValue('14:00');
    expect(within(group).getByText('Otherwise')).toBeInTheDocument();
    expect(within(group).getByText('Always last')).toBeInTheDocument();
  });

  it('adds a path', () => {
    open(decision([before('a', '11:00')]));
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    expect(mocks.addPath).toHaveBeenCalledWith('decision');
  });

  it('changes a path when its time is edited', () => {
    open(decision([before('a', '11:00'), before('b', '17:00')]));
    fireEvent.change(screen.getAllByLabelText('Time')[1], { target: { value: '18:30' } });
    expect(mocks.updatePath).toHaveBeenCalledWith('decision', 'b', { kind: 'before', time: '18:30' });
  });

  it('cannot remove the only path', () => {
    open(decision([before('a', '11:00')]));
    expect(screen.getByRole('button', { name: 'Remove path' })).toBeDisabled();
  });

  it('removes an empty path without asking', async () => {
    open(decision([before('a', '11:00'), before('b', '17:00')]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove path' })[1]);
    await waitFor(() => expect(mocks.removePath).toHaveBeenCalledWith('decision', 'b'));
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('asks before removing a path that has steps', async () => {
    open(decision([before('a', '11:00', [{ id: 'wait', kind: 'wait', durationMs: 1000 }]), before('b', '17:00')]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove path' })[0]);
    await waitFor(() => expect(mocks.removePath).toHaveBeenCalledWith('decision', 'a'));
    expect(mocks.confirm).toHaveBeenCalledOnce();
  });

  it('keeps a path with steps when the question is declined', async () => {
    mocks.confirm.mockResolvedValue(false);
    open(decision([before('a', '11:00', [{ id: 'wait', kind: 'wait', durationMs: 1000 }]), before('b', '17:00')]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove path' })[0]);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
    expect(mocks.removePath).not.toHaveBeenCalled();
  });

  it('reorders the paths when one is dropped', () => {
    open(decision([before('a', '11:00'), before('b', '17:00')]));
    expect(screen.getAllByRole('button', { name: 'Reorder path' })).toHaveLength(2);
    mocks.commit?.({ orderedIds: ['b', 'a'] });
    expect(mocks.reorderPaths).toHaveBeenCalledWith('decision', ['b', 'a']);
  });
});
