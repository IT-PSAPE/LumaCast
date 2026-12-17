import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { NavigationProvider, useNavigation } from '../../../../../apps/cast/renderer/contexts/navigation-context';
import { SlideProvider, useSlides } from '../../../../../apps/cast/renderer/contexts/slide-context';

const mocks = vi.hoisted(() => ({
  snapshot: null as AppSnapshot | null,
  content: null as unknown,
}));

vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: mocks.snapshot, setStatusText: vi.fn() }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ resolveThemeIdForMutation: vi.fn() }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: { type: string; id: string }) => `${ref.type}:${ref.id}`,
  useProjectContent: () => mocks.content,
}));

const first = { type: 'presentation', id: 'first' } as const;
const second = { type: 'presentation', id: 'second' } as const;

function row(id: string, playlistId: string, itemId: string) {
  return { id, playlistId, kind: 'item', reference: { type: 'presentation', itemId }, order: 0 };
}

function setSnapshot(entries = [
  row('first-row', 'one', 'first'),
  row('duplicate-row', 'two', 'first'),
  row('second-row', 'two', 'second'),
], presentationIds = ['first', 'second'], playlistIds = ['one', 'two']) {
  const presentationsById = new Map(presentationIds.map((id) => [id, { id }]));
  const slides = [
    { id: 'first-1', presentationId: 'first', lyricId: null },
    { id: 'first-2', presentationId: 'first', lyricId: null },
    { id: 'second-1', presentationId: 'second', lyricId: null },
  ].filter((slide) => presentationIds.includes(slide.presentationId));
  mocks.snapshot = {
    playlists: playlistIds.map((id) => ({ id })),
    playlistEntries: entries,
    presentations: [...presentationsById.values()],
    lyrics: [],
    slides,
  } as unknown as AppSnapshot;
  mocks.content = {
    presentationsById,
    lyricsById: new Map(),
    slides,
    resolveItemRef: (ref: typeof first | null) => ref ? presentationsById.get(ref.id) ?? null : null,
    slidesForItemRef: (ref: typeof first | null) => ref ? slides.filter((slide) => slide.presentationId === ref.id) : [],
    liveSlideElementsBySlideId: new Map(),
  };
}

function Wrapper({ children }: { children: ReactNode }) {
  return <NavigationProvider><SlideProvider>{children}</SlideProvider></NavigationProvider>;
}

function renderPlayback() {
  return renderHook(() => ({ navigation: useNavigation(), slides: useSlides() }), { wrapper: Wrapper });
}

beforeEach(() => { setSnapshot(); });
afterEach(() => { cleanup(); });

describe('Show playlist browsing and Program', () => {
  it('keeps the live slide and original row while browsing, until a new take or clear', () => {
    const { result } = renderPlayback();
    act(() => { result.current.navigation.selectPlaylistEntry('first-row'); });
    act(() => { result.current.slides.activateSlide(1); });
    const version = result.current.navigation.outputArmVersion;
    expect(result.current.slides.liveSlide?.id).toBe('first-2');

    act(() => { result.current.navigation.setCurrentPlaylistId('two'); });
    act(() => { result.current.navigation.selectPlaylistEntry('duplicate-row'); });
    expect(result.current.navigation.currentOutputItemRef).toEqual(first);
    expect(result.current.navigation.currentOutputPlaylistEntryId).toBe('first-row');
    expect(result.current.slides.liveSlide?.id).toBe('first-2');
    expect(result.current.slides.isOutputArmedOnCurrent).toBe(false);
    expect(result.current.navigation.outputArmVersion).toBe(version);

    act(() => { result.current.navigation.selectPlaylistEntry('second-row'); });
    act(() => { result.current.slides.setCurrentSlideIndex(0); });
    act(() => { result.current.slides.takeSlide(); });
    expect(result.current.navigation.currentOutputItemRef).toEqual(second);
    expect(result.current.navigation.currentOutputPlaylistEntryId).toBe('second-row');
    expect(result.current.slides.liveSlide?.id).toBe('second-1');

    act(() => { result.current.navigation.clearOutputItem(); });
    expect(result.current.navigation.currentOutputItemRef).toBeNull();
    expect(result.current.slides.liveSlide).toBeNull();
  });

  it('keeps a removed live row as direct output and clears only when its item is deleted', () => {
    const { result, rerender } = renderPlayback();
    act(() => { result.current.navigation.selectPlaylistEntry('first-row'); });
    act(() => { result.current.slides.activateSlide(1); });
    act(() => { result.current.navigation.setCurrentPlaylistId('two'); });

    setSnapshot([row('duplicate-row', 'two', 'first'), row('second-row', 'two', 'second')]);
    rerender();
    expect(result.current.navigation.currentOutputItemRef).toEqual(first);
    expect(result.current.navigation.currentOutputPlaylistEntryId).toBeNull();
    expect(result.current.slides.liveSlide?.id).toBe('first-2');

    setSnapshot([row('second-row', 'two', 'second')], ['second']);
    rerender();
    expect(result.current.navigation.currentOutputItemRef).toBeNull();
    expect(result.current.slides.liveSlide).toBeNull();
  });

  it('restores a missing row as direct output even if another row references the item', () => {
    const { result } = renderPlayback();
    act(() => { result.current.navigation.setCurrentPlaylistId('two'); });
    let restored = false;
    act(() => { restored = result.current.slides.restoreLiveSlide(first, 'first-2', 'missing-row'); });
    expect(restored).toBe(true);
    expect(result.current.navigation.currentOutputItemRef).toEqual(first);
    expect(result.current.navigation.currentOutputPlaylistEntryId).toBeNull();
    expect(result.current.slides.liveSlide?.id).toBe('first-2');
    act(() => { restored = result.current.slides.restoreLiveSlide(first, 'missing-slide', null); });
    expect(restored).toBe(false);
    expect(result.current.slides.liveSlide?.id).toBe('first-2');
  });

  it('clears the browse selection when the last playlist is deleted without clearing Program', () => {
    const { result, rerender } = renderPlayback();
    act(() => { result.current.navigation.selectPlaylistEntry('first-row'); });
    act(() => { result.current.slides.activateSlide(1); });
    setSnapshot([], ['first', 'second'], []);
    rerender();
    expect(result.current.navigation.currentPlaylistId).toBeNull();
    expect(result.current.navigation.currentPlaylistEntryId).toBeNull();
    expect(result.current.navigation.currentItemRef).toBeNull();
    expect(result.current.navigation.currentOutputItemRef).toEqual(first);
    expect(result.current.navigation.currentOutputPlaylistEntryId).toBeNull();
    expect(result.current.slides.liveSlide?.id).toBe('first-2');
  });
});
