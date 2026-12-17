import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@lumacast/kernel';
import type { useMultiSelection } from '@lumacast/selection';
import { AutomationList } from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-list';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  duplicateAutomation: vi.fn(),
  deleteAutomation: vi.fn(),
  reorderAutomation: vi.fn(),
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));

vi.mock('@renderer/features/automation/automation-context', () => ({
  useAutomation: () => ({ actions: {
    duplicateAutomation: mocks.duplicateAutomation,
    deleteAutomation: mocks.deleteAutomation,
    reorderAutomation: mocks.reorderAutomation,
  } }),
}));

vi.mock('@renderer/components/layout/sortable-list', async () => {
  return {
    SortableList: { Root: ({ children }: { children: ReactNode }) => <>{children}</> },
    useSortableOrder: (options: { items: unknown[] }) => ({
      items: options.items,
      dnd: { ids: [], activeId: null, disabled: false, onKeyboardMoveToIndex: vi.fn(), onDragStart: vi.fn(), onDragEnd: vi.fn(), onDragCancel: vi.fn() },
    }),
  };
});

vi.mock('../../../../../../apps/cast/renderer/screens/automation-editor/automation-list-item', () => ({
  AutomationListItem: (props: {
    automation: { id: Id; name: string };
    selection: ReturnType<typeof useMultiSelection>;
    onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onDuplicateMany: (ids: Id[]) => void;
    onDeleteMany: (ids: Id[]) => void;
  }) => (
    <div>
      <button
        type="button"
        data-testid={`automation-${props.automation.id}`}
        data-selected={props.selection.selectedIds.has(props.automation.id) ? 'true' : 'false'}
        onClick={props.onSelect}
      >{props.automation.name}</button>
      <button type="button" data-testid={`duplicate-selected-${props.automation.id}`} onClick={() => props.onDuplicateMany(props.selection.actionIds(props.automation.id))}>
        Duplicate selected
      </button>
      <button type="button" data-testid={`delete-selected-${props.automation.id}`} onClick={() => props.onDeleteMany(props.selection.actionIds(props.automation.id))}>
        Delete selected
      </button>
    </div>
  ),
}));

const automations = [
  { id: 'automation-a' as Id, name: 'Automation A' },
  { id: 'automation-b' as Id, name: 'Automation B' },
  { id: 'automation-c' as Id, name: 'Automation C' },
] as never[];

beforeEach(() => {
  mocks.confirm.mockResolvedValue(true);
  mocks.duplicateAutomation.mockResolvedValue(null);
  mocks.deleteAutomation.mockResolvedValue(undefined);
  mocks.reorderAutomation.mockResolvedValue(undefined);
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(true);
});

describe('AutomationList bulk actions', () => {
  it('confirms once before deleting the selected automations', async () => {
    render(
      <AutomationList
        automations={automations}
        currentAutomationId="automation-a"
        onSelect={vi.fn()}
        onDuplicate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('automation-automation-a'));
    fireEvent.click(screen.getByTestId('automation-automation-b'), { metaKey: true });
    fireEvent.click(screen.getByTestId('delete-selected-automation-a'));

    await waitFor(() => {
      expect(mocks.deleteAutomation).toHaveBeenNthCalledWith(1, 'automation-a');
      expect(mocks.deleteAutomation).toHaveBeenNthCalledWith(2, 'automation-b');
    });
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete 2 automations?' }));
  });

  it('stops deleting after a failure and keeps the failed and pending automations selected', async () => {
    mocks.deleteAutomation.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('delete failed'));
    const parentKeyDown = vi.fn();
    const { rerender } = render(
      <div onKeyDown={parentKeyDown}>
        <AutomationList
          automations={automations}
          currentAutomationId="automation-a"
          onSelect={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>,
    );

    fireEvent.click(screen.getByTestId('automation-automation-a'));
    fireEvent.click(screen.getByTestId('automation-automation-b'), { ctrlKey: true });
    fireEvent.click(screen.getByTestId('automation-automation-c'), { ctrlKey: true });
    fireEvent.click(screen.getByTestId('delete-selected-automation-a'));

    await waitFor(() => expect(mocks.deleteAutomation).toHaveBeenCalledTimes(2));
    expect(mocks.deleteAutomation).toHaveBeenNthCalledWith(1, 'automation-a');
    expect(mocks.deleteAutomation).toHaveBeenNthCalledWith(2, 'automation-b');
    expect(mocks.deleteAutomation).not.toHaveBeenCalledWith('automation-c');

    rerender(
      <div onKeyDown={parentKeyDown}>
        <AutomationList
          automations={automations.slice(1)}
          currentAutomationId="automation-b"
          onSelect={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>,
    );
    expect(screen.getByTestId('automation-automation-b').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('automation-automation-c').getAttribute('data-selected')).toBe('true');
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it('stops duplicating after the first rejected automation', async () => {
    mocks.duplicateAutomation.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('duplicate failed'));
    render(
      <AutomationList
        automations={automations}
        currentAutomationId="automation-a"
        onSelect={vi.fn()}
        onDuplicate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('automation-automation-a'));
    fireEvent.click(screen.getByTestId('automation-automation-b'), { metaKey: true });
    fireEvent.click(screen.getByTestId('automation-automation-c'), { metaKey: true });
    fireEvent.click(screen.getByTestId('duplicate-selected-automation-a'));

    await waitFor(() => expect(mocks.duplicateAutomation).toHaveBeenCalledTimes(2));
    expect(mocks.duplicateAutomation).toHaveBeenNthCalledWith(1, 'automation-a');
    expect(mocks.duplicateAutomation).toHaveBeenNthCalledWith(2, 'automation-b');
    expect(mocks.duplicateAutomation).not.toHaveBeenCalledWith('automation-c');
  });

  it('keeps select-all and clear-selection shortcuts inside the resource list', () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <AutomationList
          automations={automations}
          currentAutomationId="automation-a"
          onSelect={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>,
    );

    fireEvent.keyDown(screen.getByTestId('automation-automation-a'), { key: 'a', ctrlKey: true });

    expect(screen.getByRole('grid').getAttribute('data-shortcuts-scope')).toBe('ignore');
    expect(screen.getByTestId('automation-automation-a').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('automation-automation-b').getAttribute('data-selected')).toBe('true');
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId('automation-automation-a'), { key: 'Escape' });

    expect(screen.getByTestId('automation-automation-a').getAttribute('data-selected')).toBe('false');
    expect(screen.getByTestId('automation-automation-b').getAttribute('data-selected')).toBe('false');
    expect(parentKeyDown).not.toHaveBeenCalled();
  });
});
