// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemBinRow } from '../../../apps/cast/renderer/features/items/item-bin-row-body';
import { ItemBinTile } from '../../../apps/cast/renderer/features/items/item-bin-tile-body';
import { readItemDragData } from '../../../apps/cast/renderer/utils/item-drag';

const state = vi.hoisted(() => ({
  open: vi.fn(), rename: vi.fn(), move: vi.fn(), moveGroup: vi.fn(), deleteGroup: vi.fn(),
  remove: vi.fn(async () => {}), confirm: vi.fn(async () => true),
  duplicate: vi.fn(async () => ({ itemId: 'copy', patch: { changes: [] } })),
  blank: vi.fn(async () => ({ changes: [] })), status: vi.fn(),
  mutate: vi.fn(async (operation: () => Promise<unknown>) => operation()),
  report: vi.fn(),
  run: vi.fn(async (_label: string, operation: () => Promise<unknown>) => operation()),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ browseItem: state.open, deleteItem: state.remove }),
  useNavigationActions: () => ({ browseItem: state.open, deleteItem: state.remove }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: { lyrics: [{ id: 'song', blankSlideMode: 'end' }] }, mutatePatch: state.mutate,
    runOperation: state.run, setStatusText: state.status }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({
  castApi: { duplicateItem: state.duplicate, setLyricBlankSlides: state.blank }, reportCastError: state.report,
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: { type: string; id: string }) => `${ref.type}:${ref.id}`,
  useProjectContent: () => ({ slideElementsBySlideId: new Map() }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => new Map() }));
vi.mock('../../../apps/cast/renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: () => <span>Slide preview</span>,
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => state.confirm,
}));

const itemRef = { type: 'lyric', id: 'song' } as const;
const props = {
  item: { id: 'song', title: 'Morning song' }, itemRef, slides: [], isSelected: false,
  isEditing: false, isFirst: true, isLast: false, onOpen: state.open, onRename: state.rename,
  onMove: state.move, onMoveItems: state.moveGroup, onDeleteItems: state.deleteGroup,
};
function dragTransfer() {
  const data = new Map<string, string>();
  return {
    effectAllowed: 'none',
    get types() { return [...data.keys()]; },
    setData(type: string, value: string) { data.set(type, value); },
    getData(type: string) { return data.get(type) ?? ''; },
  } as unknown as DataTransfer;
}
beforeEach(() => {
  vi.clearAllMocks();
  state.confirm.mockResolvedValue(true);
  state.duplicate.mockResolvedValue({ itemId: 'copy', patch: { changes: [] } });
});
afterEach(cleanup);

describe.each([['list', ItemBinRow], ['tile', ItemBinTile]] as const)('%s item actions', (_mode, Item) => {
  it('leaves nothing unhandled when a delete is refused', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    state.remove.mockRejectedValueOnce(new Error('This lyric is live. Only the Show operator can remove it.'));
    render(<Item {...props} />);
    fireEvent.contextMenu(screen.getByText('Morning song'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(state.remove).toHaveBeenCalledWith(itemRef));
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('opens, renames and exports the typed item on drag', () => {
    const view = render(<Item {...props} />);
    const surface = screen.getByText('Morning song').closest('[role="button"]')!;
    fireEvent.click(surface);
    expect(state.open).toHaveBeenCalledWith(itemRef, expect.anything());
    fireEvent.doubleClick(screen.getByText('Morning song'));
    const input = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: '  Evening song  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.rename).toHaveBeenCalledWith(itemRef, 'Evening song');
    view.rerender(<Item {...props} isEditing />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    expect(state.rename).toHaveBeenCalledTimes(1);
    const transfer = dragTransfer();
    fireEvent.dragStart(screen.getByText('Morning song').closest('[draggable="true"]')!, { dataTransfer: transfer });
    expect(transfer.effectAllowed).toBe('copy');
    expect(readItemDragData(transfer)).toEqual(itemRef);
  });

  it('routes group actions to the selection and handles duplicate failure', async () => {
    const targets = [itemRef, { type: 'lyric', id: 'other' } as const];
    const view = render(<Item {...props} actionItemRefs={targets} />);
    const surface = screen.getByText('Morning song').closest('[role="button"]')!;
    fireEvent.contextMenu(surface, { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    expect(state.moveGroup).toHaveBeenCalledWith(targets, 'up');
    fireEvent.contextMenu(surface, { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 items' }));
    expect(state.deleteGroup).toHaveBeenCalledWith(targets);
    view.rerender(<Item {...props} />);
    state.duplicate.mockRejectedValueOnce(new Error('offline'));
    fireEvent.contextMenu(surface, { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(state.report).toHaveBeenCalledWith('Duplicate "Morning song"', new Error('offline')));
  }, 30000);
});

it('moves and duplicates an item from its menu', async () => {
  render(<ItemBinRow {...props} />);
  const openMenu = () => fireEvent.contextMenu(screen.getByText('Morning song').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
  openMenu();
  expect((await screen.findByRole('menuitem', { name: 'Move up' })).getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
  expect(state.move).toHaveBeenCalledWith(itemRef, 'down');
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
  await waitFor(() => expect(state.open).toHaveBeenCalledWith({ type: 'lyric', id: 'copy' }));
  expect(state.status).toHaveBeenCalledWith('Duplicated "Morning song"');
}, 30000);

it('updates lyric blank slides from the item menu', async () => {
  render(<ItemBinRow {...props} />);
  fireEvent.contextMenu(screen.getByText('Morning song').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Blank slides' }));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Beginning and end' }));
  await waitFor(() => expect(state.blank).toHaveBeenCalledWith({ lyricId: 'song', mode: 'both' }));
}, 30000);

it('confirms single-item deletion from the keyboard', async () => {
  render(<ItemBinRow {...props} />);
  const surface = screen.getByText('Morning song').closest('[role="button"]')!;
  state.confirm.mockResolvedValueOnce(false);
  fireEvent.keyDown(surface, { key: 'Delete' });
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.keyDown(surface, { key: 'Backspace' });
  await waitFor(() => expect(state.remove).toHaveBeenCalledWith(itemRef));
}, 30000);

it('renames and confirms deletion of a tile through its menu', async () => {
  render(<ItemBinTile {...props} isFirst={false} />);
  const surface = screen.getByText('Morning song').closest('[role="button"]')!;
  const openMenu = () => fireEvent.contextMenu(surface, { clientX: 30, clientY: 30 });
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
  expect(state.move).toHaveBeenCalledWith(itemRef, 'up');
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Evening song' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(state.rename).toHaveBeenCalledWith(itemRef, 'Evening song');
  state.confirm.mockResolvedValueOnce(false);
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.keyDown(surface.closest('[draggable="true"]')!, { key: 'Delete' });
  await waitFor(() => expect(state.remove).toHaveBeenCalledWith(itemRef));
}, 30000);

it('moves and deletes selected tiles as a group', async () => {
  const targets = [itemRef, { type: 'lyric', id: 'other' } as const];
  render(<ItemBinTile {...props} actionItemRefs={targets} />);
  const surface = screen.getByText('Morning song').closest('[role="button"]')!;
  fireEvent.contextMenu(surface, { clientX: 30, clientY: 30 });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move down' }));
  expect(state.moveGroup).toHaveBeenCalledWith(targets, 'down');
  fireEvent.keyDown(surface.closest('[draggable="true"]')!, { key: 'Delete' });
  expect(state.deleteGroup).toHaveBeenCalledWith(targets);
  expect(state.remove).not.toHaveBeenCalled();
}, 30000);
