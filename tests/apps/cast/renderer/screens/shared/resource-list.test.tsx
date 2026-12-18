import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceList } from '../../../../../../apps/cast/renderer/screens/shared/resource-list';

const mocks = vi.hoisted(() => ({
  onOpen: vi.fn(),
  reorder: vi.fn(),
  sortableOptions: null as null | { selectedIds: ReadonlySet<string> },
}));

vi.mock('@renderer/components/layout/sortable-list', () => ({
  SortableList: { Root: ({ children }: { children: ReactNode }) => <>{children}</> },
  useSortableOrder: (options: { items: unknown[]; selectedIds: ReadonlySet<string> }) => {
    mocks.sortableOptions = options;
    return {
      items: options.items,
      dnd: { ids: [], activeId: null, disabled: false, onKeyboardMoveToIndex: vi.fn(), onDragStart: vi.fn(), onDragEnd: vi.fn(), onDragCancel: vi.fn() },
    };
  },
}));

const items = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() }));

function renderList(parentKeyDown?: () => void) {
  return render(
    <div onKeyDown={parentKeyDown}>
      <ResourceList
        items={items}
        currentId="a"
        scope="test"
        ariaLabel="Things"
        reorder={mocks.reorder}
        onOpen={mocks.onOpen}
        renderRow={(item, row) => (
          <button type="button" data-testid={item.id} data-active={row.isActive} data-selected={row.selection.selectedIds.has(item.id)} onClick={row.onSelect} onContextMenu={row.onContextMenu}>
            {item.name}
          </button>
        )}
      />
    </div>,
  );
}

const selected = (id: string) => screen.getByTestId(id).getAttribute('data-selected');

beforeEach(() => {
  mocks.sortableOptions = null;
  vi.clearAllMocks();
});

describe('ResourceList', () => {
  it('opens on a plain click, and toggles or ranges the selection without replacing the open resource', () => {
    renderList();

    fireEvent.click(screen.getByTestId('a'));
    fireEvent.click(screen.getByTestId('b'), { ctrlKey: true });

    expect(mocks.onOpen).toHaveBeenCalledOnce();
    expect(mocks.onOpen).toHaveBeenCalledWith('a');
    expect(selected('a')).toBe('true');
    expect(selected('b')).toBe('true');

    fireEvent.click(screen.getByTestId('d'), { shiftKey: true });

    expect(mocks.onOpen).toHaveBeenCalledOnce();
    expect(selected('a')).toBe('false');
    expect(['b', 'c', 'd'].map(selected)).toEqual(['true', 'true', 'true']);
    expect(mocks.sortableOptions?.selectedIds).toEqual(new Set(['b', 'c', 'd']));
  });

  it('marks the current resource active and labels the grid', () => {
    renderList();

    expect(screen.getByTestId('a').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('b').getAttribute('data-active')).toBe('false');
    expect(screen.getByRole('grid', { name: 'Things' })).toBeTruthy();
  });

  it('opens an unselected resource on right click but keeps a modified click as selection only', () => {
    renderList();

    fireEvent.contextMenu(screen.getByTestId('c'));
    expect(mocks.onOpen).toHaveBeenCalledWith('c');

    mocks.onOpen.mockClear();
    fireEvent.contextMenu(screen.getByTestId('d'), { metaKey: true });
    expect(mocks.onOpen).not.toHaveBeenCalled();
    expect(selected('d')).toBe('true');
  });

  it('keeps select-all and clear-selection shortcuts inside the list', () => {
    const parentKeyDown = vi.fn();
    renderList(parentKeyDown);

    fireEvent.keyDown(screen.getByTestId('a'), { key: 'a', ctrlKey: true });

    expect(screen.getByRole('grid').getAttribute('data-shortcuts-scope')).toBe('ignore');
    expect(mocks.sortableOptions?.selectedIds).toEqual(new Set(['a', 'b', 'c', 'd']));
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId('a'), { key: 'Escape' });

    expect(mocks.sortableOptions?.selectedIds).toEqual(new Set());
    expect(parentKeyDown).not.toHaveBeenCalled();
  });
});
