// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextMenu } from '@lumacast/ui';
import { SlideTagManagerProvider, useSlideTagManager } from '../../../apps/cast/renderer/features/items/slide-tag-manager';
import { SlideTagMenu } from '../../../apps/cast/renderer/features/items/slide-tag-menu';
import type { SlideTag } from '@lumacast/composition';

const state = vi.hoisted(() => ({
  tags: [{ id: 'tag', name: 'Verse', colorKey: 'blue' }] as SlideTag[],
  create: vi.fn(async () => ({})), update: vi.fn(async () => ({})), remove: vi.fn(async () => ({})),
  assign: vi.fn(async () => ({})), status: vi.fn(), confirm: vi.fn(async () => true),
  mutate: vi.fn(async (operation: () => Promise<unknown>) => operation()),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: state.mutate, setStatusText: state.status }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ slideTags: state.tags }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({
  castApi: { createSlideTag: state.create, updateSlideTag: state.update, deleteSlideTag: state.remove, assignSlideTags: state.assign },
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => state.confirm,
}));

function ManagerActions() {
  const manager = useSlideTagManager();
  return <>
    <button onClick={manager.openCreate}>Create tag</button>
    <button onClick={() => manager.openRename(state.tags[0])}>Rename tag</button>
    <button onClick={() => void manager.recolor(state.tags[0], 'green')}>Recolor tag</button>
    <button onClick={() => void manager.remove(state.tags[0])}>Delete tag</button>
  </>;
}

beforeEach(() => { vi.clearAllMocks(); state.confirm.mockResolvedValue(true); });
afterEach(cleanup);

it('creates and renames tags, retaining the editor after a failed save', async () => {
  render(<SlideTagManagerProvider><ManagerActions /></SlideTagManagerProvider>);
  fireEvent.click(screen.getByText('Create tag'));
  const name = screen.getByLabelText('Name');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: '  Chorus  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Green' }));
  state.create.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText('Name')).toBeTruthy();
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
  await waitFor(() => expect(screen.queryByText('New slide tag')).toBeNull());
  expect(state.create).toHaveBeenLastCalledWith({ name: 'Chorus', colorKey: 'green' });
  expect(state.status).toHaveBeenCalledWith('Created slide tag');
  fireEvent.click(screen.getByText('Rename tag'));
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Verse');
  expect(screen.queryByRole('button', { name: 'Green' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Verse 2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.update).toHaveBeenCalledWith({ id: 'tag', name: 'Verse 2' }));
}, 30000);

it('recolors tags and confirms deletion', async () => {
  render(<SlideTagManagerProvider><ManagerActions /></SlideTagManagerProvider>);
  fireEvent.click(screen.getByText('Recolor tag'));
  await waitFor(() => expect(state.update).toHaveBeenCalledWith({ id: 'tag', colorKey: 'green' }));
  state.confirm.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByText('Delete tag'));
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Delete tag'));
  await waitFor(() => expect(state.remove).toHaveBeenCalledWith('tag'));
  expect(state.status).toHaveBeenCalledWith('Deleted slide tag');
}, 30000);

it('assigns a tag to all selected slides from the slide menu', async () => {
  render(
    <SlideTagManagerProvider>
      <ContextMenu.Root open position={{ x: 30, y: 30 }}>
        <ContextMenu.Portal><ContextMenu.Menu><SlideTagMenu slideIds={['a', 'b']} /></ContextMenu.Menu></ContextMenu.Portal>
      </ContextMenu.Root>
    </SlideTagManagerProvider>,
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tag' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Verse' }));
  await waitFor(() => expect(state.assign).toHaveBeenCalledWith({ slideIds: ['a', 'b'], tagId: 'tag' }));
  expect(state.status).toHaveBeenCalledWith('Tagged 2 slides');
}, 30000);

it('clears a tag and starts a new tag from the menu', async () => {
  const menu = () => (
    <SlideTagManagerProvider>
      <ContextMenu.Root open position={{ x: 30, y: 30 }}>
        <ContextMenu.Portal><ContextMenu.Menu><SlideTagMenu slideIds={['a']} /></ContextMenu.Menu></ContextMenu.Portal>
      </ContextMenu.Root>
    </SlideTagManagerProvider>
  );
  const view = render(menu());
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tag' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'None' }));
  await waitFor(() => expect(state.assign).toHaveBeenCalledWith({ slideIds: ['a'], tagId: null }));
  expect(state.status).toHaveBeenCalledWith('Cleared slide tag');
  view.unmount();
  render(menu());
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tag' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Add tag…' }));
  expect(await screen.findByText('New slide tag')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
}, 30000);

it('opens the selected tag for renaming from the management menu', async () => {
  render(
    <SlideTagManagerProvider>
      <ContextMenu.Root open position={{ x: 30, y: 30 }}>
        <ContextMenu.Portal><ContextMenu.Menu><SlideTagMenu slideIds={['a']} /></ContextMenu.Menu></ContextMenu.Portal>
      </ContextMenu.Root>
    </SlideTagManagerProvider>,
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tag' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Manage tags' }));
  const verse = await screen.findAllByRole('menuitem', { name: 'Verse' });
  fireEvent.click(verse[verse.length - 1]);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
  expect((await screen.findByLabelText('Name') as HTMLInputElement).value).toBe('Verse');
}, 30000);
