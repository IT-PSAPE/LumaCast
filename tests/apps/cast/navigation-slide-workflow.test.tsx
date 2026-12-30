// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AppSnapshot } from '@lumacast/protocol';
import {
  TestCastProvider, recordEvent, useTestCast, makeSnapshot, makeSlide, deckRow, duplicateRow, songRow, separator,
  firstSlide, secondSlide, songSlide, presentation, lyric, playlist, otherPlaylist,
} from './fixtures/navigation-workflow';
import { NavigationProvider, useNavigation, useNavigationActions, useNavigationState, useOutputArmVersion } from '../../../apps/cast/renderer/contexts/navigation-context';
import { SlideProvider, useSlides, useSlideActions, useSlideData, findCreatedSlideIndex } from '../../../apps/cast/renderer/contexts/slide-context';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';

const mocks = vi.hoisted(() => ({
  api: {
    createPlaylist: vi.fn(), createItem: vi.fn(), saveLyric: vi.fn(), createSeparator: vi.fn(),
    renameSeparator: vi.fn(), setSeparatorColor: vi.fn(), addItemToPlaylist: vi.fn(),
    renamePlaylist: vi.fn(), setPlaylistIcon: vi.fn(), setPlaylistOrder: vi.fn(), movePlaylistRow: vi.fn(),
    removePlaylistRow: vi.fn(), renamePresentation: vi.fn(), renameLyric: vi.fn(), deletePresentation: vi.fn(),
    deleteLyric: vi.fn(), movePresentation: vi.fn(), moveLyric: vi.fn(),
    createSlide: vi.fn(), deleteSlide: vi.fn(), duplicateSlide: vi.fn(), setSlideOrder: vi.fn(),
    updateSlideNotes: vi.fn(), updateSlideBackground: vi.fn(), setLyricBlankSlides: vi.fn(),
  },
  resolveTheme: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', async () => ({
  useCast: (await import('./fixtures/navigation-workflow')).useTestCast,
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ resolveThemeIdForMutation: mocks.resolveTheme }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: mocks.api }));

function Wrapper({ children }: { children: ReactNode }) {
  return <TestCastProvider><NavigationProvider><SlideProvider>{children}</SlideProvider></NavigationProvider></TestCastProvider>;
}
function renderWorkflow() {
  return renderHook(() => ({
    nav: useNavigation(), navActions: useNavigationActions(), navState: useNavigationState(), armVersion: useOutputArmVersion(),
    slides: useSlides(), slideActions: useSlideActions(), slideData: useSlideData(), cast: useTestCast(),
  }), { wrapper: Wrapper });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveTheme.mockImplementation(async (id: string) => id);
});
afterEach(cleanup);

it('recovers playlist selection while keeping Program independent of the browsed row', () => {
  const { result } = renderWorkflow();
  expect(result.current.nav.currentPlaylistId).toBe(playlist.id);
  expect(result.current.nav.currentPlaylistRows.map((row) => row.id)).toEqual([deckRow.id, separator.id, songRow.id, duplicateRow.id]);
  expect(result.current.nav.currentPlaylistEntryId).toBeNull();
  const actions = result.current.navActions;
  act(() => actions.selectPlaylistEntry(separator.id));
  expect(result.current.nav.currentPlaylistEntryId).toBeNull();
  act(() => actions.selectPlaylistEntry(duplicateRow.id));
  expect(result.current.nav.currentPlaylistEntryId).toBe(duplicateRow.id);
  act(() => actions.armOutputPlaylistEntry(duplicateRow.id));
  expect(result.current.nav.currentOutputPlaylistEntryId).toBe(duplicateRow.id);
  expect(result.current.armVersion).toBe(1);
  act(() => actions.setCurrentPlaylistId(otherPlaylist.id));
  expect(result.current.nav.currentPlaylistRows).toEqual([]);
  expect(result.current.nav.currentItemRef).toBeNull();
  expect(result.current.nav.currentOutputItemRef).toEqual(presentation);
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot,
    playlistEntries: result.current.cast.snapshot.playlistEntries.filter((row) => row.id !== duplicateRow.id),
  }));
  expect(result.current.nav.currentOutputPlaylistEntryId).toBeNull();
  expect(result.current.nav.currentOutputItemRef).toEqual(presentation);
  act(() => actions.browseItem(lyric));
  expect(result.current.nav.isDetachedDeckBrowser).toBe(true);
  expect(result.current.nav.currentItem?.title).toBe('Morning');
  act(() => actions.armOutputItem(lyric));
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot,
    playlists: [playlist],
    lyrics: [],
  }));
  expect(result.current.nav.currentPlaylistId).toBe(playlist.id);
  expect(result.current.nav.currentOutputItemRef).toBeNull();
  expect(result.current.nav.currentItemRef).toBeNull();
  expect(result.current.nav.isDetachedDeckBrowser).toBe(false);
  expect(result.current.navActions).toBe(actions);
});

it('preserves a lyric selection across playlist switches and resolves repeated item rows', () => {
  const { result } = renderWorkflow();
  act(() => result.current.nav.selectPlaylistItem(presentation));
  expect(result.current.nav.currentPlaylistEntryId).toBe(deckRow.id);
  act(() => result.current.nav.selectPlaylistEntry(songRow.id));
  act(() => result.current.nav.setCurrentPlaylistId(otherPlaylist.id));
  // Explicit playlist changes clear the browse selection.
  expect(result.current.nav.currentPlaylistItemRef).toBeNull();
  act(() => result.current.nav.selectPlaylistItem(lyric));
  expect(result.current.nav.currentPlaylistEntryId).toBeNull();
  expect(result.current.nav.currentPlaylistItemRef).toEqual(lyric);
  act(() => result.current.cast.setSnapshot({ ...result.current.cast.snapshot }));
  expect(result.current.nav.currentPlaylistItemRef).toEqual(lyric);
  act(() => result.current.nav.clearOutputItem());
  act(() => result.current.nav.armOutputPlaylistEntry('missing'));
  expect(result.current.armVersion).toBe(0);
});

it('leaves the navigation state alone when another slide of the live item is taken', () => {
  const { result } = renderWorkflow();
  act(() => result.current.navActions.armOutputPlaylistEntry(deckRow.id));
  const { navState, armVersion } = result.current;
  act(() => result.current.navActions.armOutputPlaylistEntry(deckRow.id));
  // Every list and tile of Show reads this value, so a new one renders all of them for each slide.
  expect(result.current.navState).toBe(navState);
  expect(result.current.armVersion).toBe(armVersion + 1);
});

it('deduplicates creation, resolves themes, selects created items, and retries failed creation', async () => {
  const { result } = renderWorkflow();
  const created = deferred<{ itemId: string; patch: AppSnapshot }>();
  const next = { ...makeSnapshot(), lyrics: [...makeSnapshot().lyrics, { id: 'new-song', title: 'New Lyric', order: 1, createdAt: '', updatedAt: '' }] };
  mocks.api.createItem.mockReturnValueOnce(created.promise);
  let first!: Promise<void>;
  let second!: Promise<void>;
  await act(async () => {
    first = result.current.nav.createItem({ type: 'lyric', name: '  ', themeId: 'theme', blankSlideMode: 'both', playlistId: 'list', position: 2 });
    second = result.current.nav.createItem({ type: 'lyric', name: '  ', themeId: 'theme', blankSlideMode: 'both', playlistId: 'list', position: 2 });
    await Promise.resolve();
    expect(mocks.api.createItem).toHaveBeenCalledTimes(1);
    created.resolve({ itemId: 'new-song', patch: next });
    await Promise.all([first, second]);
  });
  expect(mocks.api.createItem).toHaveBeenCalledWith({
    type: 'lyric', title: 'New Lyric', themeId: 'theme', blankSlideMode: 'both', playlistId: 'list', position: 2,
  });
  expect(result.current.nav.currentItemRef).toEqual({ type: 'lyric', id: 'new-song' });
  expect(result.current.nav.recentlyCreatedId).toBe('new-song');
  act(() => result.current.nav.clearRecentlyCreated());
  mocks.resolveTheme.mockResolvedValueOnce(null);
  await act(async () => {
    await expect(result.current.nav.createItem({ type: 'presentation', name: 'Slides', themeId: 'bad' })).rejects.toThrow('Failed to resolve theme');
  });
  expect(mocks.api.createItem).toHaveBeenCalledTimes(1);
  mocks.api.createItem.mockResolvedValueOnce({ itemId: 'deck', patch: next });
  await act(async () => result.current.nav.createPresentation());
  expect(mocks.api.createItem).toHaveBeenLastCalledWith({ type: 'presentation', title: 'New Presentation', themeId: null, playlistId: null, position: undefined });
  expect(result.current.nav.currentItemRef).toEqual(presentation);
});

it('saves new and existing lyrics without changing an existing browse selection', async () => {
  const { result } = renderWorkflow();
  const input = { title: 'Morning', themeId: 'theme', blankSlideMode: 'both' as const, slides: [] };
  mocks.api.saveLyric.mockResolvedValue({ itemId: 'song', patch: makeSnapshot() });
  await act(async () => result.current.nav.saveLyric(input));
  expect(result.current.nav.currentItemRef).toEqual(lyric);
  expect(result.current.nav.recentlyCreatedId).toBe('song');
  act(() => result.current.nav.browseItem(presentation));
  await act(async () => result.current.nav.saveLyric({ ...input, lyricId: 'song', expectedRevision: 'rev' }));
  expect(result.current.nav.currentItemRef).toEqual(presentation);
  expect(mocks.api.saveLyric).toHaveBeenLastCalledWith({ ...input, lyricId: 'song', expectedRevision: 'rev' });
  mocks.resolveTheme.mockResolvedValueOnce(null);
  await act(async () => {
    await expect(result.current.nav.saveLyric(input)).rejects.toThrow('Failed to resolve theme');
  });
});

it('routes playlist and item mutations to the correct operations and propagates failures', async () => {
  const { result } = renderWorkflow();
  const base = makeSnapshot();
  const newList = { ...playlist, id: 'new-list', name: 'New Playlist', order: 2 };
  const newSeparator = { ...separator, id: 'new-separator', order: 4 };
  // Another operator's playlist arrives with ours, ahead of it.
  const next = {
    ...base,
    playlists: [...base.playlists, { ...playlist, id: 'from-someone-else', order: 2 }, newList],
    playlistEntries: [...base.playlistEntries, newSeparator],
    upserts: { playlists: [newList], playlistEntries: [newSeparator] },
  };
  for (const api of Object.values(mocks.api)) api.mockResolvedValue(next);
  await act(async () => result.current.nav.createPlaylist());
  expect(result.current.nav.currentPlaylistId).toBe('new-list');
  expect(result.current.nav.recentlyCreatedId).toBe('new-list');
  act(() => result.current.nav.setCurrentPlaylistId('list'));
  // The returned snapshot is stable across this sequence.
  await act(async () => result.current.nav.createSeparator());
  await act(async () => {
    await result.current.nav.renameSeparator('divider', 'Bridge');
    await result.current.nav.setSeparatorColor('divider', 'red');
    await result.current.nav.renamePlaylist('list', 'Morning');
    await result.current.nav.setPlaylistIcon('list', 'star');
    await result.current.nav.reorderPlaylist('list', 1);
    await result.current.nav.movePlaylistRow('divider', 0);
    await result.current.nav.removePlaylistRow('divider');
    await result.current.nav.renameItem(presentation, 'Welcome');
    await result.current.nav.renameItem(lyric, 'Song');
    await result.current.nav.moveItem(presentation, 'up');
    await result.current.nav.moveItem(lyric, 'down');
    await result.current.nav.deleteItem(presentation);
    await result.current.nav.deleteItem(lyric);
  });
  expect(mocks.api.renameSeparator).toHaveBeenCalledWith('divider', 'Bridge');
  expect(mocks.api.setSeparatorColor).toHaveBeenCalledWith('divider', 'red');
  expect(mocks.api.renamePlaylist).toHaveBeenCalledWith('list', 'Morning');
  expect(mocks.api.setPlaylistIcon).toHaveBeenCalledWith('list', 'star');
  expect(mocks.api.setPlaylistOrder).toHaveBeenCalledWith('list', 1);
  expect(mocks.api.movePlaylistRow).toHaveBeenCalledWith('divider', 0);
  expect(mocks.api.removePlaylistRow).toHaveBeenCalledWith('divider');
  expect(mocks.api.renamePresentation).toHaveBeenCalledWith('deck', 'Welcome');
  expect(mocks.api.renameLyric).toHaveBeenCalledWith('song', 'Song');
  expect(mocks.api.movePresentation).toHaveBeenCalledWith('deck', 'up');
  expect(mocks.api.moveLyric).toHaveBeenCalledWith('song', 'down');
  expect(mocks.api.deletePresentation).toHaveBeenCalledWith('deck');
  expect(mocks.api.deleteLyric).toHaveBeenCalledWith('song');
  const added = { ...deckRow, id: 'added', order: 5, createdAt: '2030-01-01T00:00:00.000Z' };
  const rows = [added, ...next.playlistEntries];
  mocks.api.addItemToPlaylist.mockResolvedValueOnce({ ...next, playlistEntries: rows, upserts: { playlistEntries: rows } });
  await act(async () => {
    expect(await result.current.nav.addItemToPlaylist('list', presentation, 5)).toBe('added');
  });
  expect(result.current.nav.currentPlaylistEntryId).toBe('added');
  mocks.api.removePlaylistRow.mockRejectedValueOnce(new Error('Row removed'));
  await act(async () => {
    await expect(result.current.nav.removePlaylistRow('added')).rejects.toThrow('Row removed');
  });
});

it('takes, steps and restores slides by identity with independent browsing and automation events', () => {
  const events: unknown[] = [];
  recordEvent.mockClear();
  const record = (event: Event) => events.push((event as CustomEvent).detail);
  window.addEventListener(AUTOMATION_LIVE_SLIDE_EVENT, record);
  window.addEventListener(AUTOMATION_TRIGGER_EVENT, record);
  try {
    const { result } = renderWorkflow();
    act(() => result.current.slides.selectPlaylistEntry(duplicateRow.id));
    expect(result.current.slides.currentSlideIndex).toBe(-1);
    act(() => result.current.slides.setCurrentSlideIndex(999));
    expect(result.current.slides.currentSlide?.id).toBe(secondSlide.id);
    act(() => result.current.slides.takeSlide());
    expect(result.current.nav.currentOutputPlaylistEntryId).toBe(duplicateRow.id);
    expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
    expect(result.current.slides.isOutputArmedOnCurrent).toBe(true);
    expect(events).toContainEqual({ triggerType: 'slide.take', sourceId: secondSlide.id });
    act(() => result.current.slides.goPrev());
    expect(result.current.slides.liveSlide?.id).toBe(firstSlide.id);
    act(() => result.current.slides.goPrev());
    expect(result.current.slides.currentSlideIndex).toBe(0);
    act(() => result.current.slides.goNext());
    expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
    act(() => result.current.slides.selectPlaylistEntry(songRow.id));
    act(() => result.current.slides.setCurrentSlideIndex(1));
    expect(result.current.slides.currentSlide?.id).toBe(songSlide.id);
    expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
    act(() => result.current.slides.goNext());
    expect(result.current.slides.currentSlide?.runtimeBlank).toBe('end');
    expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
    act(() => result.current.slides.activateScheduledSlide(presentation, firstSlide.id));
    expect(result.current.nav.currentOutputPlaylistEntryId).toBe(duplicateRow.id);
    expect(result.current.slides.liveSlide?.id).toBe(firstSlide.id);
    act(() => result.current.nav.browseItem(lyric));
    act(() => result.current.slides.activateSlide(1));
    expect(result.current.nav.currentOutputPlaylistEntryId).toBeNull();
    expect(result.current.slides.liveSlide?.id).toBe(songSlide.id);
    // Every slide that went live, taken by hand, stepped to or scheduled. Browsing is no event.
    expect(recordEvent.mock.calls.map(([category, message, { item, slide }]) => [category, message, item, slide])).toEqual([
      ['slide', 'Slide shown', 'Welcome', 2], ['slide', 'Slide shown', 'Welcome', 1], ['slide', 'Slide shown', 'Welcome', 2],
      ['slide', 'Slide shown', 'Welcome', 1], ['slide', 'Slide shown', 'Morning', 2],
    ]);
    act(() => result.current.slides.clearCurrentSlideSelection());
    expect(result.current.slides.currentSlideIndex).toBe(-1);
    expect(result.current.slides.restoreLiveSlide(presentation, 'missing', null)).toBe(false);
    act(() => expect(result.current.slides.restoreLiveSlide(presentation, firstSlide.id, deckRow.id)).toBe(true));
    expect(result.current.nav.currentOutputPlaylistEntryId).toBe(deckRow.id);
    act(() => expect(result.current.slides.restoreLiveSlide(lyric, songSlide.id, 'wrong')).toBe(true));
    expect(result.current.nav.currentOutputPlaylistEntryId).toBeNull();
    expect(result.current.slides.liveSlide?.id).toBe(songSlide.id);
  } finally {
    window.removeEventListener(AUTOMATION_LIVE_SLIDE_EVENT, record);
    window.removeEventListener(AUTOMATION_TRIGGER_EVENT, record);
  }
});

it('edits stored slides around runtime blanks and preserves selection after changes', async () => {
  const { result } = renderWorkflow();
  act(() => result.current.slides.selectPlaylistEntry(songRow.id));
  expect(result.current.slides.slides.map((slide) => slide.runtimeBlank ?? slide.id)).toEqual(['start', 'verse', 'end']);
  const [start] = result.current.slides.slides;
  act(() => result.current.slides.setCurrentSlideIndex(0));
  await act(async () => {
    await result.current.slides.deleteSlide(start.id);
    await result.current.slides.duplicateSlide(start.id);
    await result.current.slides.moveSlide(start.id, 'down');
    await result.current.slides.reorderSlide(songSlide.id, 0);
    await result.current.slides.updateCurrentSlideNotes('ignored');
    await result.current.slides.updateCurrentSlideBackground(null);
  });
  expect(mocks.api.deleteSlide).not.toHaveBeenCalled();
  expect(mocks.api.setSlideOrder).not.toHaveBeenCalled();
  expect(mocks.api.updateSlideNotes).not.toHaveBeenCalled();
  const next = { ...makeSnapshot(), slides: [firstSlide, secondSlide, songSlide, makeSlide('verse-two', 1, 'lyric')] };
  mocks.api.createSlide.mockResolvedValue({ ...next, upserts: { slides: [next.slides[3]] } });
  await act(async () => result.current.slides.createSlide());
  expect(mocks.api.createSlide).toHaveBeenCalledWith({ presentationId: null, lyricId: 'song' });
  expect(result.current.slides.currentSlideIndex).toBe(2);
  for (const api of [mocks.api.duplicateSlide, mocks.api.setSlideOrder, mocks.api.deleteSlide, mocks.api.updateSlideNotes, mocks.api.updateSlideBackground, mocks.api.setLyricBlankSlides]) api.mockResolvedValue(next);
  await act(async () => result.current.slides.moveSlide(songSlide.id, 'down'));
  expect(mocks.api.setSlideOrder).toHaveBeenCalledWith({ slideId: 'verse', newOrder: 1 });
  expect(result.current.slides.currentSlideIndex).toBe(2);
  await act(async () => result.current.slides.reorderSlide('verse-two', 1));
  expect(mocks.api.setSlideOrder).toHaveBeenLastCalledWith({ slideId: 'verse-two', newOrder: 0 });
  expect(result.current.slides.currentSlideIndex).toBe(1);
  await act(async () => {
    await result.current.slides.updateCurrentSlideNotes('notes');
    await result.current.slides.updateCurrentSlideBackground(null);
    await result.current.slides.duplicateSlide(songSlide.id);
    await result.current.slides.deleteSlide('verse-two');
    await result.current.slides.setLyricBlankSlides('end');
  });
  expect(mocks.api.updateSlideNotes).toHaveBeenCalledWith({ slideId: 'verse', notes: 'notes' });
  expect(mocks.api.updateSlideBackground).toHaveBeenCalledWith({ slideId: 'verse', background: null });
  expect(mocks.api.duplicateSlide).toHaveBeenCalledWith('verse');
  expect(mocks.api.deleteSlide).toHaveBeenCalledWith('verse-two');
  expect(mocks.api.setLyricBlankSlides).toHaveBeenCalledWith({ lyricId: 'song', mode: 'end' });
  expect(findCreatedSlideIndex(next, lyric, new Set(['verse']))).toBe(1);
  expect(findCreatedSlideIndex(next, presentation, new Set(['first', 'second']))).toBeNull();
});

it('handles empty selections, direct takes, and a live slide moved or removed from its item', async () => {
  const { result } = renderWorkflow();
  act(() => {
    result.current.slides.activateSlide(0);
    result.current.slides.takeSlide();
    result.current.slides.armCurrentPlaylistSelection();
    result.current.slides.goNext();
    result.current.slides.goPrev();
    result.current.slides.activateScheduledSlide(presentation, 'missing');
  });
  await act(async () => result.current.slides.createSlide());
  expect(mocks.api.createSlide).not.toHaveBeenCalled();

  act(() => result.current.slides.selectPlaylistEntry(deckRow.id));
  act(() => result.current.slides.setCurrentSlideIndex(0));
  act(() => result.current.slides.armCurrentPlaylistSelection());
  expect(result.current.slides.liveSlide?.id).toBe(firstSlide.id);
  act(() => result.current.slides.activateSlide(1));
  expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot,
    slides: [{ ...secondSlide, order: 0 }, { ...firstSlide, order: 1 }, songSlide],
  }));
  expect(result.current.slides.liveSlideIndex).toBe(0);
  expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot, slides: [firstSlide, songSlide],
  }));
  expect(result.current.nav.currentOutputItemRef).toBeNull();
  expect(result.current.slides.liveSlide).toBeNull();

  act(() => result.current.nav.setCurrentPlaylistId(otherPlaylist.id));
  act(() => result.current.slides.activateScheduledSlide(lyric, songSlide.id));
  expect(result.current.nav.currentOutputPlaylistEntryId).toBeNull();
  expect(result.current.nav.currentOutputItemRef).toEqual(lyric);
  expect(result.current.slides.liveSlide?.id).toBe(songSlide.id);
  act(() => result.current.nav.browseItem(presentation));
  act(() => result.current.slides.setCurrentSlideIndex(-20));
  act(() => result.current.slides.takeSlide());
  expect(result.current.slides.liveSlide?.id).toBe(firstSlide.id);
  expect(result.current.nav.currentOutputItemRef).toEqual(presentation);
  await act(async () => {
    await result.current.slides.setLyricBlankSlides('both');
    await result.current.slides.duplicateSlide('missing');
    await result.current.slides.moveSlide(firstSlide.id, 'up');
    await result.current.slides.reorderSlide(firstSlide.id, -1);
    await result.current.slides.reorderSlide(firstSlide.id, 0);
  });
  expect(mocks.api.setLyricBlankSlides).not.toHaveBeenCalled();
  expect(mocks.api.duplicateSlide).not.toHaveBeenCalled();
  expect(mocks.api.setSlideOrder).not.toHaveBeenCalled();
});

it('propagates slide editing failures without moving the selection', async () => {
  const { result } = renderWorkflow();
  act(() => result.current.slides.selectPlaylistEntry(deckRow.id));
  act(() => result.current.slides.setCurrentSlideIndex(1));
  mocks.api.deleteSlide.mockRejectedValueOnce(new Error('Slide gone'));
  await act(async () => {
    await expect(result.current.slides.deleteSlide(secondSlide.id)).rejects.toThrow('Slide gone');
  });
  expect(result.current.slides.currentSlide?.id).toBe(secondSlide.id);
  mocks.api.duplicateSlide.mockRejectedValueOnce(new Error('Write failed'));
  await act(async () => {
    await expect(result.current.slides.duplicateSlide(firstSlide.id)).rejects.toThrow('Write failed');
  });
  expect(result.current.slides.currentSlide?.id).toBe(secondSlide.id);
});

it('recovers an empty project and a removed playlist without arming missing items', async () => {
  const { result } = renderWorkflow();
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot, playlists: [], playlistEntries: [], presentations: [], lyrics: [], slides: [],
  }));
  expect(result.current.nav.currentPlaylistId).toBeNull();
  expect(result.current.nav.currentPlaylistRows).toEqual([]);
  expect(result.current.slides.slides).toEqual([]);
  await act(async () => result.current.nav.createSeparator());
  expect(mocks.api.createSeparator).not.toHaveBeenCalled();
  act(() => result.current.nav.browseItem(lyric));
  act(() => result.current.cast.setSnapshot({ ...result.current.cast.snapshot }));
  expect(result.current.nav.currentItemRef).toBeNull();
  expect(result.current.nav.isDetachedDeckBrowser).toBe(false);
});

it('releases an in-flight creation after persistence fails and selects a created separator', async () => {
  const { result } = renderWorkflow();
  mocks.api.createItem.mockRejectedValueOnce(new Error('Database busy'));
  await act(async () => {
    await expect(result.current.nav.createItem({ type: 'presentation', name: 'Outline' })).rejects.toThrow('Database busy');
  });
  mocks.api.createItem.mockResolvedValueOnce({ itemId: 'deck', patch: makeSnapshot() });
  await act(async () => result.current.nav.createItem({ type: 'presentation', name: 'Outline' }));
  expect(mocks.api.createItem).toHaveBeenCalledTimes(2);
  const snapshot = makeSnapshot();
  const divider = { ...separator, id: 'new-divider', order: 4 };
  mocks.api.createSeparator.mockResolvedValueOnce({
    ...snapshot, playlistEntries: [...snapshot.playlistEntries, divider], upserts: { playlistEntries: [divider] },
  });
  await act(async () => result.current.nav.createSeparator());
  expect(result.current.nav.recentlyCreatedId).toBe('new-divider');
  expect(mocks.api.createSeparator).toHaveBeenCalledWith('list', 'New Separator');
});

it('reconciles a removed selected row to another occurrence and clears it when none remain', () => {
  const { result } = renderWorkflow();
  act(() => result.current.nav.selectPlaylistEntry(deckRow.id));
  act(() => result.current.nav.armOutputPlaylistEntry(deckRow.id));
  expect(result.current.nav.slideCountByItem.get('presentation:deck')).toBe(2);
  expect(result.current.nav.slideCountByItem.get('lyric:song')).toBe(1);
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot, playlistEntries: [duplicateRow, songRow, separator],
  }));
  expect(result.current.nav.currentPlaylistEntryId).toBe(duplicateRow.id);
  expect(result.current.nav.currentOutputPlaylistEntryId).toBeNull();
  expect(result.current.nav.currentOutputItemRef).toEqual(presentation);
  act(() => result.current.cast.setSnapshot({
    ...result.current.cast.snapshot, playlistEntries: [songRow, separator],
  }));
  expect(result.current.nav.currentPlaylistEntryId).toBeNull();
  expect(result.current.nav.currentPlaylistItemRef).toBeNull();
});

it('moves the browse cursor without taking while Program is on another slide', () => {
  const { result } = renderWorkflow();
  act(() => result.current.slides.selectPlaylistItem(presentation));
  act(() => result.current.slides.setCurrentSlideIndex(0));
  act(() => result.current.slides.goNext());
  expect(result.current.slides.currentSlide?.id).toBe(secondSlide.id);
  expect(result.current.slides.liveSlide).toBeNull();
  act(() => result.current.slides.goPrev());
  expect(result.current.slides.currentSlide?.id).toBe(firstSlide.id);
  act(() => result.current.slides.takeSlide());
  expect(result.current.slides.liveSlide?.id).toBe(firstSlide.id);
  act(() => result.current.slides.goNext());
  expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
  act(() => result.current.slides.goNext());
  expect(result.current.slides.liveSlide?.id).toBe(secondSlide.id);
});
