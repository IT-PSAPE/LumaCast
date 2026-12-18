// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeckBrowserToolbar } from '../../../apps/cast/renderer/features/items/deck-browser-toolbar';
import type { PlaylistDeckSequenceItem } from '../../../apps/cast/renderer/features/items/use-playlist-deck-sequence';

const state = vi.hoisted(() => ({
  item: { id: 'song', blankSlideMode: 'end' } as { id: string; blankSlideMode?: string } | null,
  ref: { type: 'lyric', id: 'song' } as { type: string; id: string } | null,
  mode: 'grid', create: vi.fn(async () => {}), blank: vi.fn(async () => {}),
  editor: vi.fn(), setMode: vi.fn(), setSize: vi.fn(), select: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItem: state.item, currentItemRef: state.ref, currentPlaylistEntryId: 'second' }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({ createSlide: state.create, setLyricBlankSlides: state.blank, selectPlaylistEntry: state.select }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: { deckBrowserGridItemSize: 3, deckBrowserGridSizeMin: 1, deckBrowserGridSizeMax: 6,
      deckBrowserGridSizeStep: 1, slideBrowserMode: state.mode },
    actions: { setDeckBrowserGridItemSize: state.setSize, setSlideBrowserMode: state.setMode },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({}) }));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: {} }));
vi.mock('../../../apps/cast/renderer/features/items/lyric-editor', () => ({
  useLyricEditor: () => ({ open: state.editor }),
}));
vi.mock('../../../apps/cast/renderer/features/items/slide-timing-modal', () => ({
  SlideTimingModal: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => isOpen
    ? <button onClick={onClose}>Close timing</button> : null,
}));
const items = [
  { entryId: 'first', item: { title: 'Song' }, occurrenceIndex: 1 },
  { entryId: 'second', item: { title: 'Song' }, occurrenceIndex: 2 },
] as PlaylistDeckSequenceItem[];
beforeEach(() => {
  vi.clearAllMocks();
  state.item = { id: 'song', blankSlideMode: 'end' };
  state.ref = { type: 'lyric', id: 'song' };
  state.mode = 'grid';
});
afterEach(cleanup);
async function menuItem(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'View options' }));
  return screen.findByRole('menuitem', { name });
}

it('labels repeated playlist entries and selects the correct occurrence', () => {
  render(<DeckBrowserToolbar items={items} showPlaylistTabs />);
  expect(screen.getByRole('tab', { name: 'Song (2)' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('tab', { name: 'Song' }));
  expect(state.select).toHaveBeenCalledWith('first');
});

it('adds slides and opens the lyric and timing editors', async () => {
  render(<DeckBrowserToolbar items={items} showPlaylistTabs={false} />);
  fireEvent.click(await menuItem('Add slide'));
  expect(state.create).toHaveBeenCalled();
  fireEvent.click(await menuItem('Open lyric editor'));
  expect(state.editor).toHaveBeenCalled();
  fireEvent.click(await menuItem('Slide timing'));
  fireEvent.click(screen.getByRole('button', { name: 'Close timing' }));
  expect(screen.queryByText('Close timing')).toBeNull();
}, 30000);

it('updates lyric blanks and changes the browser layout', async () => {
  render(<DeckBrowserToolbar items={[]} showPlaylistTabs={false} />);
  fireEvent.click(await menuItem('Blank slides'));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Beginning and end' }));
  await waitFor(() => expect(state.blank).toHaveBeenCalledWith('both'));
  fireEvent.click(await menuItem('List'));
  expect(state.setMode).toHaveBeenCalledWith('list');
  state.mode = 'list';
  fireEvent.click(await menuItem('Grid'));
  expect(state.setMode).toHaveBeenCalledWith('grid');
}, 30000);

it('disables item actions when no deck is open', async () => {
  state.item = null;
  state.ref = null;
  render(<DeckBrowserToolbar items={[]} showPlaylistTabs={false} />);
  expect((await menuItem('Add slide')).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menuitem', { name: 'Open lyric editor' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menuitem', { name: 'Slide timing' }).getAttribute('aria-disabled')).toBe('true');
}, 30000);
