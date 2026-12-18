import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@lumacast/kernel';
import type { SelectionModifiers, useMultiSelection } from '@lumacast/selection';
import { ResourceListItem } from '../../../../../../apps/cast/renderer/screens/shared/resource-list-item';

const mocks = vi.hoisted(() => ({
  buildRenderScene: vi.fn(),
  confirm: vi.fn(),
  triggerRef: vi.fn(),
  containerRef: vi.fn(),
  mediaProxyMap: new Map(),
}));

vi.mock('../../../../../../apps/cast/renderer/rendering/build-render-scene', () => ({
  buildRenderScene: (...args: unknown[]) => mocks.buildRenderScene(...args),
}));

vi.mock('../../../../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({
  useMediaProxyMap: () => mocks.mediaProxyMap,
}));

vi.mock('../../../../../../apps/cast/renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: (props: { surface: string }) => <div data-testid="lazy-scene-stage" data-surface={props.surface} />,
}));

vi.mock('../../../../../../apps/cast/renderer/components/display/thumbnail', async () => {
  const React = await import('react');
  const Tile = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean }>(
    ({ children, selected, ...props }, ref) => (
      <button ref={ref} type="button" data-testid="tile" data-selected={selected ? 'true' : 'false'} {...props}>{children}</button>
    ),
  );
  Tile.displayName = 'ThumbnailTile';
  return {
    Thumbnail: {
      Tile,
      Body: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Caption: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    },
  };
});

vi.mock('@renderer/components/layout/use-scroll-active-item', () => ({
  useScrollAreaActiveItem: () => ({ current: null }),
}));

vi.mock('@lumacast/ui', async () => {
  const actual = await vi.importActual<typeof import('@lumacast/ui')>('@lumacast/ui');
  return {
    ...actual,
    useConfirm: () => mocks.confirm,
    useContextMenuTrigger: () => ({ ref: mocks.triggerRef, onContextMenu: vi.fn() }),
    ContextMenu: {
      Root: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      Portal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      Menu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Item: ({ children, onSelect }: { children: React.ReactNode; onSelect?: () => void }) => <button type="button" onClick={onSelect}>{children}</button>,
      Separator: () => <hr />,
    },
  };
});

vi.mock('@renderer/components/layout/sortable-list', () => ({
  useSortableItem: () => ({ containerRef: mocks.containerRef, containerStyle: { opacity: 1 }, handleProps: { 'data-sortable-handle': 'row' } }),
}));

beforeEach(() => {
  mocks.buildRenderScene.mockReturnValue({ width: 1920, height: 1080 });
});

afterEach(() => {
  vi.clearAllMocks();
});

function makeSelection(ids: string[] = ['r-1']): ReturnType<typeof useMultiSelection> {
  return {
    selectedIds: new Set<Id>(ids as Id[]),
    select: (_id: Id, _modifiers?: SelectionModifiers) => {},
    actionIds: (id: Id) => (ids.includes(id) ? (ids as Id[]) : [id]),
    clearSelection: () => {},
    selectAll: () => {},
  };
}

const elements: never[] = [];

function props(overrides: Partial<ComponentProps<typeof ResourceListItem>> = {}): ComponentProps<typeof ResourceListItem> {
  return {
    id: 'r-1',
    name: 'Row 1',
    noun: 'stage',
    preview: { width: 1920, height: 1080, background: null, elements },
    isActive: false,
    selection: makeSelection(),
    onSelect: vi.fn(),
    onContextMenu: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    ...overrides,
  };
}

describe('ResourceListItem', () => {
  it('renders the preview through LazySceneStage and keeps the row selectable and sortable', () => {
    const onSelect = vi.fn();
    render(<ResourceListItem {...props({ onSelect })} />);

    const tile = screen.getByTestId('tile');
    expect(screen.getByTestId('lazy-scene-stage').getAttribute('data-surface')).toBe('list');
    expect(tile.getAttribute('data-sortable-handle')).toBe('row');
    expect(tile.getAttribute('data-selected')).toBe('true');

    fireEvent.click(tile);
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('does not rebuild the scene when unrelated row state changes', () => {
    const { rerender } = render(<ResourceListItem {...props()} />);

    rerender(<ResourceListItem {...props({ name: 'Renamed', isActive: true })} />);

    expect(mocks.buildRenderScene).toHaveBeenCalledTimes(1);
  });

  it.each(['overlay', 'stage', 'theme'])('confirms a selected group of %ss once before deleting each', async (noun) => {
    const onDelete = vi.fn();
    mocks.confirm.mockResolvedValue(true);
    render(<ResourceListItem {...props({ noun, onDelete, selection: makeSelection(['r-1', 'r-2']) })} />);

    expect(screen.getByRole('button', { name: `Duplicate 2 ${noun}s` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Delete 2 ${noun}s` }));

    await waitFor(() => {
      expect(onDelete).toHaveBeenNthCalledWith(1, 'r-1');
      expect(onDelete).toHaveBeenNthCalledWith(2, 'r-2');
    });
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: `Delete 2 ${noun}s?`, description: `These ${noun}s will be permanently removed.` }));
  });

  it('names a single resource in the confirmation and deletes nothing when declined', async () => {
    const onDelete = vi.fn();
    mocks.confirm.mockResolvedValue(false);
    render(<ResourceListItem {...props({ onDelete })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete "Row 1"?', description: 'This stage will be permanently removed.' })));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('offers Rename only for a single resource and duplicates the whole selection', () => {
    const onRename = vi.fn();
    const onDuplicate = vi.fn();
    const { unmount } = render(<ResourceListItem {...props({ onRename, onDuplicate })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onRename).toHaveBeenCalledWith('r-1');
    unmount();

    render(<ResourceListItem {...props({ onDuplicate, selection: makeSelection(['r-1', 'r-2']) })} />);
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate 2 stages' }));
    expect(onDuplicate).toHaveBeenNthCalledWith(1, 'r-1');
    expect(onDuplicate).toHaveBeenNthCalledWith(2, 'r-2');
  });

  it('starts a rename on a caption double click only when asked, without selecting the row', () => {
    const onRename = vi.fn();
    const onSelect = vi.fn();
    const { rerender } = render(<ResourceListItem {...props({ onRename, onSelect })} />);

    fireEvent.doubleClick(screen.getByText('Row 1'));
    expect(onRename).not.toHaveBeenCalled();

    rerender(<ResourceListItem {...props({ onRename, onSelect, renameOnDoubleClick: true })} />);
    fireEvent.doubleClick(screen.getByText('Row 1'));
    expect(onRename).toHaveBeenCalledWith('r-1');
  });
});
