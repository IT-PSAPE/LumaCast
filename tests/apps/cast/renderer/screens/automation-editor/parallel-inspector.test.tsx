import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftStep } from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-draft';
import { ParallelInspector } from '../../../../../../apps/cast/renderer/screens/automation-editor/parallel-inspector';

type Parallel = Extract<DraftStep, { kind: 'parallel' }>;

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  steps: [] as unknown[],
  addBranch: vi.fn(),
  removeBranch: vi.fn(),
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));
vi.mock('../../../../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: { steps: mocks.steps },
    actions: { addBranch: mocks.addBranch, removeBranch: mocks.removeBranch },
  }),
}));

const wait = (id: string): DraftStep => ({ id, kind: 'wait', durationMs: 1000 });
const parallel = (branches: Parallel['branches']): Parallel => ({ id: 'parallel', kind: 'parallel', branches });

function open(step: Parallel) {
  mocks.steps = [step];
  return render(<ParallelInspector step={step} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('ParallelInspector', () => {
  it('lists each branch with how many steps it holds', () => {
    open(parallel([
      { id: 'one', steps: [wait('a'), wait('b'), wait('c'), wait('d'), wait('e')] },
      { id: 'two', steps: [wait('f')] },
      { id: 'three', steps: [] },
    ]));

    const group = screen.getByRole('group', { name: 'Branches' });
    expect(within(group).getByText('Branch 1')).toBeInTheDocument();
    expect(within(group).getByText('5 steps')).toBeInTheDocument();
    expect(within(group).getByText('1 step')).toBeInTheDocument();
    expect(within(group).getByText('Empty')).toBeInTheDocument();
  });

  it('counts the steps inside nested steps too', () => {
    open(parallel([
      { id: 'one', steps: [{ id: 'inner', kind: 'parallel', branches: [{ id: 'x', steps: [wait('a')] }, { id: 'y', steps: [] }] }] },
      { id: 'two', steps: [] },
    ]));
    expect(screen.getByText('2 steps')).toBeInTheDocument();
  });

  it('adds a branch', () => {
    open(parallel([{ id: 'one', steps: [] }, { id: 'two', steps: [] }]));
    fireEvent.click(screen.getByRole('button', { name: 'Add branch' }));
    expect(mocks.addBranch).toHaveBeenCalledWith('parallel');
  });

  it('cannot remove a branch while there are only the minimum', () => {
    open(parallel([{ id: 'one', steps: [] }, { id: 'two', steps: [] }]));
    for (const button of screen.getAllByRole('button', { name: 'Remove branch' })) expect(button).toBeDisabled();
  });

  it('removes an empty branch without asking', async () => {
    open(parallel([{ id: 'one', steps: [] }, { id: 'two', steps: [] }, { id: 'three', steps: [] }]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove branch' })[2]);
    await waitFor(() => expect(mocks.removeBranch).toHaveBeenCalledWith('parallel', 'three'));
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('asks before removing a branch that has steps, and removes it once confirmed', async () => {
    open(parallel([{ id: 'one', steps: [wait('a'), wait('b')] }, { id: 'two', steps: [] }, { id: 'three', steps: [] }]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove branch' })[0]);
    await waitFor(() => expect(mocks.removeBranch).toHaveBeenCalledWith('parallel', 'one'));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove Branch 1?', tone: 'danger' }));
  });

  it('keeps the branch when the question is declined', async () => {
    mocks.confirm.mockResolvedValue(false);
    open(parallel([{ id: 'one', steps: [wait('a')] }, { id: 'two', steps: [] }, { id: 'three', steps: [] }]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove branch' })[0]);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
    expect(mocks.removeBranch).not.toHaveBeenCalled();
  });
});
