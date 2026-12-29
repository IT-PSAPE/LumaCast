// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRef } from '@lumacast/composition';
import { DeckBinPanel } from '../../../apps/cast/renderer/features/items/deck-bin-panel';
import { useDeckBinSort } from '../../../apps/cast/renderer/hooks/use-bin-sort';

const state = vi.hoisted(() => ({
  presentations: [
    { id: 'p1', title: 'Opening', order: 0, createdAt: '1', updatedAt: '3' },
    { id: 'p2', title: 'Closing', order: 1, createdAt: '2', updatedAt: '2' },
  ],
  lyrics: [
    { id: 'l1', title: 'Alpha', order: 0, createdAt: '1', updatedAt: '3' },
    { id: 'l2', title: 'Bravo', order: 1, createdAt: '2', updatedAt: '2' },
    { id: 'l3', title: 'Charlie', order: 2, createdAt: '3', updatedAt: '1' },
  ],
  slidesByItem: new Map([['lyric:l1', [{ id: 's1' }, { id: 's2' }]], ['presentation:p2', [{ id: 's3' }]]]),
  search: '',
  mode: 'list',
  browse: vi.fn(),
  rename: vi.fn(async () => {}),
  move: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  confirm: vi.fn(async () => true),
  openCreate: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentDrawerItemRef: { type: 'lyric', id: 'l2' }, isDetachedDeckBrowser: true,
    browseItem: state.browse, renameItem: state.rename, moveItem: state.move, deleteItem: state.remove,
  }),
  useNavigationActions: () => ({
    currentDrawerItemRef: { type: 'lyric', id: 'l2' }, isDetachedDeckBrowser: true,
    browseItem: state.browse, renameItem: state.rename, moveItem: state.move, deleteItem: state.remove,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: ItemRef) => `${ref.type}:${ref.id}`,
  useProjectContent: () => state,
}));
vi.mock('../../../apps/cast/renderer/components/controls/bin-controls', () => ({
  useBinControls: () => ({ state: { searchValue: state.search, viewMode: state.mode, grid: { value: 4 } } }),
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => state.confirm,
}));
vi.mock('../../../apps/cast/renderer/features/items/create-item', () => ({
  useCreateItem: () => ({ open: state.openCreate }),
}));
vi.mock('../../../apps/cast/renderer/features/items/create-item-drop-zone', () => ({
  CreateItemDropZone: ({ itemType, onActivate }: { itemType: string; onActivate: () => void }) =>
    <button onClick={onActivate}>Create {itemType}</button>,
}));
vi.mock('../../../apps/cast/renderer/components/layout/virtualized-grouped-collection', () => ({
  GroupedVirtualizedCollection: ({ sections, renderListItem, renderGridItem, renderEmptyState, mode }: {
    sections: { key: string; items: { id: string }[] }[];
    renderListItem: (item: { id: string }, index: number, section: object) => React.ReactNode;
    renderGridItem: (item: { id: string }, index: number, section: object) => React.ReactNode;
    renderEmptyState: (section: object) => React.ReactNode;
    mode: string;
  }) => <div>{sections.map(section => <section key={section.key} aria-label={section.key}>
    {section.items.length ? section.items.map((item, index) =>
      <div key={item.id}>{(mode === 'list' ? renderListItem : renderGridItem)(item, index, section)}</div>) : renderEmptyState(section)}
  </section>)}</div>,
}));
vi.mock('../../../apps/cast/renderer/features/items/item-bin-row-body', () => ({ ItemBinRow: TestItem }));
vi.mock('../../../apps/cast/renderer/features/items/item-bin-tile-body', () => ({ ItemBinTile: TestItem }));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  createHistoryBatchId: () => 'test-batch',
  useAppStore: (select: (state: { project: number }) => unknown) => select({ project: 0 }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: vi.fn(), setStatusText: vi.fn() }),
}));

function TestItem({ item, itemRef, onOpen, onRename, onMoveItems, onDeleteItems, onMove, actionItemRefs, isSelected, isMultiSelected }: {
  item: { title: string }; itemRef: ItemRef; onOpen: (ref: ItemRef, event: React.MouseEvent<HTMLElement>) => void;
  onRename: (ref: ItemRef, title: string) => void;
  onMoveItems: (refs: ItemRef[], direction: 'up' | 'down') => Promise<void>;
  onDeleteItems: (refs: ItemRef[]) => Promise<void>; onMove: (ref: ItemRef, direction: 'up' | 'down') => void; actionItemRefs: ItemRef[];
  isSelected: boolean; isMultiSelected: boolean;
}) {
  return <div data-testid={itemRef.id}>
    <button aria-pressed={isSelected || isMultiSelected} onClick={event => onOpen(itemRef, event)}>{item.title}</button>
    <button onClick={() => onRename(itemRef, 'New title')}>Rename {item.title}</button>
    <button onClick={() => onMove(itemRef, 'up')}>Move one {item.title}</button>
    <button onClick={() => void onMoveItems(actionItemRefs, 'up')}>Move {item.title} up</button>
    <button onClick={() => void onMoveItems(actionItemRefs, 'down')}>Move {item.title} down</button>
    <button onClick={() => void onDeleteItems(actionItemRefs)}>Delete {item.title}</button>
  </div>;
}

beforeEach(() => {
  state.search = '';
  state.mode = 'list';
  vi.clearAllMocks();
  state.confirm.mockResolvedValue(true);
  state.move.mockResolvedValue(undefined);
  state.remove.mockResolvedValue(undefined);
  state.rename.mockResolvedValue(undefined);
  const { result, unmount } = renderHook(useDeckBinSort);
  act(() => result.current.setSort({ key: 'name', direction: 'asc' }));
  unmount();
});
afterEach(cleanup);

describe('deck bin interactions', () => {
  it('groups and filters items, sorts by slide count, and opens the matching type', () => {
    const { result } = renderHook(useDeckBinSort);
    const panel = render(<DeckBinPanel />);
    expect(within(screen.getByRole('region', { name: 'lyric' })).getAllByRole('button')[0].textContent).toBe('Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Opening' }));
    expect(state.browse).toHaveBeenCalledWith({ type: 'presentation', id: 'p1' });
    fireEvent.click(screen.getByRole('button', { name: 'Bravo' }), { ctrlKey: true });
    expect(state.browse).toHaveBeenCalledTimes(1);
    act(() => result.current.setSort({ key: 'slides', direction: 'desc' }));
    expect(within(screen.getByRole('region', { name: 'lyric' })).getAllByRole('button')[0].textContent).toBe('Alpha');
    expect(within(screen.getByRole('region', { name: 'presentation' })).getAllByRole('button')[0].textContent).toBe('Closing');
    state.search = 'slide 2';
    panel.rerender(<DeckBinPanel />);
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Opening' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create presentation' }));
    expect(state.openCreate).toHaveBeenCalledWith('presentation');
  });

  it('moves a range in direction order and retains unprocessed selections on failure', async () => {
    render(<DeckBinPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Charlie' }), { shiftKey: true });
    state.move.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('removed'));
    fireEvent.click(screen.getByRole('button', { name: 'Move Charlie down' }));
    await vi.waitFor(() => expect(state.move).toHaveBeenCalledTimes(2));
    expect(state.move.mock.calls).toEqual([
      [{ type: 'lyric', id: 'l3' }, 'down'],
      [{ type: 'lyric', id: 'l2' }, 'down'],
    ]);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Alpha' }).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByRole('button', { name: 'Charlie' }).getAttribute('aria-pressed')).toBe('false');
  }, 30000);

  it('honors deletion cancellation and preserves remaining selection after a failure', async () => {
    render(<DeckBinPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Charlie' }), { shiftKey: true });
    state.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Charlie' }));
    await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledTimes(1));
    expect(state.remove).not.toHaveBeenCalled();
    state.remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Charlie' }));
    await vi.waitFor(() => expect(state.remove).toHaveBeenCalledTimes(2));
    expect(state.remove.mock.calls).toEqual([[{ type: 'lyric', id: 'l1' }], [{ type: 'lyric', id: 'l2' }]]);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Alpha' }).getAttribute('aria-pressed')).toBe('false'));
    expect(screen.getByRole('button', { name: 'Charlie' }).getAttribute('aria-pressed')).toBe('true');
  }, 30000);

  it('supports grid selection shortcuts and absorbs stale rename and move failures', async () => {
    state.mode = 'grid';
    const { container } = render(<DeckBinPanel />);
    fireEvent.keyDown(container.querySelector('[data-shortcuts-scope]')!, { key: 'a', ctrlKey: true });
    expect(screen.getByRole('button', { name: 'Opening' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(container.querySelector('[data-shortcuts-scope]')!, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Opening' }).getAttribute('aria-pressed')).toBe('false');
    state.rename.mockRejectedValueOnce(new Error('gone'));
    fireEvent.click(screen.getByRole('button', { name: 'Rename Opening' }));
    expect(state.rename).toHaveBeenCalledWith({ type: 'presentation', id: 'p1' }, 'New title');
    await act(async () => {});
  }, 30000);
});

it('moves and deletes selected items across sections in order', async () => {
  render(<DeckBinPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Bravo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Opening' }), { shiftKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Move Opening up' }));
  await vi.waitFor(() => expect(state.move).toHaveBeenCalledTimes(4));
  expect(state.move.mock.calls).toEqual([
    [{ type: 'lyric', id: 'l2' }, 'up'],
    [{ type: 'lyric', id: 'l3' }, 'up'],
    [{ type: 'presentation', id: 'p1' }, 'up'],
    [{ type: 'presentation', id: 'p2' }, 'up'],
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Delete Opening' }));
  await vi.waitFor(() => expect(state.remove).toHaveBeenCalledTimes(4));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Opening' }).getAttribute('aria-pressed')).toBe('false'));
  state.move.mockRejectedValueOnce(new Error('removed'));
  fireEvent.click(screen.getByRole('button', { name: 'Move one Alpha' }));
  expect(state.move).toHaveBeenLastCalledWith({ type: 'lyric', id: 'l1' }, 'up');
}, 30000);
