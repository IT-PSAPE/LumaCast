// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useSlideSelection } from '../../../apps/cast/renderer/contexts/slide/use-slide-selection';
import { useSlideOutput } from '../../../apps/cast/renderer/contexts/slide/use-slide-output';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';
import { classifyTakeReason } from '../../../apps/cast/renderer/contexts/slide/slide-helpers';
import { resetNdiTakeCorrelationsForTest } from '../../../apps/cast/renderer/utils/ndi-take-correlation';
import { PlaybackSchedulesProvider, usePlaybackSchedules } from '../../../apps/cast/renderer/contexts/playback-schedules-context';
import { useOutlineView } from '../../../apps/cast/renderer/features/items/use-slide-list-view';
import { ItemEditorSlideListItem } from '../../../apps/cast/renderer/screens/item-editor/item-editor-slide-list-item';
import { SingleSlideGrid } from '../../../apps/cast/renderer/features/items/single-slide-grid';

const fixture = vi.hoisted(() => ({
  navigation: {} as Record<string, unknown>,
  content: {} as Record<string, unknown>,
  snapshot: {} as Record<string, unknown>,
  audio: {} as Record<string, unknown>,
  show: {} as Record<string, unknown>,
  status: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: 'show' } }) }));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => fixture.navigation,
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: fixture.status, snapshot: fixture.snapshot, mutatePatch: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/contexts/observability-port', () => ({ useObservabilityPort: () => ({ record: vi.fn() }) }));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => fixture.content,
  itemRefKey: (ref: { type: string; id: string }) => `${ref.type}:${ref.id}`,
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => fixture.show,
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => fixture.audio,
  useVideo: () => ({ currentVideoAssetId: null }),
}));
vi.mock('../../../apps/cast/renderer/screens/item-editor/screen-context', () => ({
  useItemEditorScreen: () => ({
    state: { ...fixture.show, effectiveElements: [] },
    actions: { getThumbnailScene: () => ({}), getSlideElements: () => [] },
  }),
}));
vi.mock('../../../apps/cast/renderer/screens/item-editor/slide-tile', () => ({
  SortableSlideTile: ({ isLive }: { isLive: boolean }) => createElement('div', { 'data-testid': 'editor-badge', 'data-live': String(isLive) }),
}));
vi.mock('@lumacast/ui', () => ({
  ScrollArea: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useThumbnailScene: () => () => ({}),
}));
vi.mock('../../../apps/cast/renderer/features/items/deck-browser-context', () => ({
  useDeckBrowser: () => ({ gridItemSize: 2 }),
}));
vi.mock('@renderer/components/layout/sortable-list', () => ({
  SortableList: { Root: ({ children }: { children: ReactNode }) => createElement('div', null, children) },
  VIRTUALIZED_SORTABLE_MEASURING: {},
}));
vi.mock('@renderer/components/layout/thumbnail-grid', () => ({
  VirtualizedThumbnailGrid: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../../apps/cast/renderer/features/items/slide-grid-tile-body', () => ({
  SlideGridTile: () => null,
}));
vi.mock('../../../apps/cast/renderer/features/items/sortable-slide-grid-tile', () => ({
  SortableSlideGridTile: ({ slideId, isLive }: { slideId: string; isLive: boolean }) => (
    createElement('div', { 'data-testid': `grid-${slideId}`, 'data-live': String(isLive) })
  ),
}));
vi.mock('../../../apps/cast/renderer/features/items/use-slide-reorder', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../apps/cast/renderer/features/items/use-slide-reorder')>(),
  useSlideReorder: (items: unknown[]) => ({ items, dnd: { activeId: null, onKeyboardMoveToIndex: () => undefined } }),
}));
vi.mock('../../../apps/cast/renderer/features/items/use-slide-list-selection', () => ({
  useSlideListSelection: () => ({
    menuActions: {}, selectedIds: [], selection: { selectedSlideIds: new Set(), actionSlideIds: () => [] }, handleSelectionKeys: () => undefined,
  }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {} }));

const presentation = { type: 'presentation', id: 'deck' } as const;
const other = { type: 'lyric', id: 'song' } as const;
const row = (id: string) => ({
  id, kind: 'item', reference: { type: 'presentation', itemId: 'deck' },
});

function useShow() {
  const selection = useSlideSelection();
  return { ...selection, ...useSlideOutput(selection) };
}

function ScheduledShow({ children }: { children: ReactNode }) {
  fixture.show = useShow();
  return createElement(PlaybackSchedulesProvider, null, children);
}

function currentShow() {
  return fixture.show as unknown as ReturnType<typeof useShow>;
}

function setDeckSlides(...ids: string[]) {
  const deckSlides = ids.map((id) => ({ id }));
  fixture.content.resolveItemRef = () => null;
  fixture.content.slidesForItemRef = (ref: { id: string } | null) => ref?.id === 'deck'
    ? deckSlides : ref?.id === 'song' ? [{ id: 'verse' }, { id: 'chorus' }] : [];
}

beforeEach(() => {
  fixture.navigation = {
    currentItemRef: presentation, currentPlaylistItemRef: presentation, currentPlaylistEntryId: 'first',
    currentOutputPlaylistEntryId: null, currentOutputItemRef: null, currentPlaylistRows: [row('first'), row('repeat')],
    browseItem: vi.fn((ref: typeof presentation) => {
      fixture.navigation.currentItemRef = ref;
      fixture.navigation.isDetachedDeckBrowser = true;
    }),
    isDetachedDeckBrowser: false, selectPlaylistEntry: vi.fn(), selectPlaylistItem: vi.fn(),
    armOutputPlaylistEntry: vi.fn((id: string) => {
      fixture.navigation.currentOutputPlaylistEntryId = id;
      fixture.navigation.currentOutputItemRef = presentation;
    }),
    armOutputItem: vi.fn((ref: { type: string; id: string }) => {
      fixture.navigation.currentOutputPlaylistEntryId = null;
      fixture.navigation.currentOutputItemRef = ref;
    }),
    clearOutputItem: vi.fn(() => {
      fixture.navigation.currentOutputPlaylistEntryId = null;
      fixture.navigation.currentOutputItemRef = null;
    }),
  };
  fixture.content = {
    liveSlideElementsBySlideId: new Map(),
    presentationsById: new Map([['deck', {}]]), lyricsById: new Map(), mediaAssetsById: new Map([['audio', {}]]),
  };
  fixture.snapshot = {};
  fixture.audio = { currentAudioAssetId: null, isPlaybackRunning: () => false, getCurrentTime: () => 0 };
  setDeckSlides('one', 'two');
  fixture.status.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetNdiTakeCorrelationsForTest();
});

describe('show slide workflow', () => {
  it('browses without taking, then advances the armed output and clamps at the end', () => {
    const { result } = renderHook(useShow);
    act(() => result.current.setCurrentSlideIndex(0));
    expect(result.current.currentSlide?.id).toBe('one');
    expect(result.current.liveSlide).toBeNull();
    expect(fixture.navigation.armOutputPlaylistEntry).not.toHaveBeenCalled();

    act(() => result.current.takeSlide());
    expect(result.current.liveSlide?.id).toBe('one');
    expect(result.current.browsedLiveSlideId).toBe('one');
    act(() => result.current.goNext());
    expect(result.current.liveSlide?.id).toBe('two');
    act(() => result.current.goNext());
    expect(result.current.liveSlide?.id).toBe('two');
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledWith('first');
  });

  it('keeps the previous item live while browsing another playlist row', () => {
    const { result, rerender } = renderHook(useShow);
    act(() => result.current.activateSlide(0));
    Object.assign(fixture.navigation, {
      currentItemRef: other, currentPlaylistItemRef: other, currentPlaylistEntryId: 'song-row',
    });
    rerender();
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('verse');
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledTimes(1);
    expect(fixture.navigation.currentOutputItemRef).toEqual(presentation);
  });

  it('preserves the active repeated row for scheduled takes and restores without triggers', () => {
    const trigger = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
    onTestFinished(() => window.removeEventListener(AUTOMATION_TRIGGER_EVENT, trigger));
    fixture.navigation.currentOutputPlaylistEntryId = 'repeat';
    fixture.navigation.currentOutputItemRef = presentation;
    const { result } = renderHook(useShow);
    act(() => result.current.activateScheduledSlide(presentation, 'two'));
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenLastCalledWith('repeat');
    expect(trigger).toHaveBeenCalledTimes(2);
    trigger.mockClear();
    act(() => expect(result.current.restoreLiveSlide(presentation, 'one', 'first')).toBe(true));
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenLastCalledWith('first');
    expect(trigger).not.toHaveBeenCalled();
    act(() => expect(result.current.restoreLiveSlide(presentation, 'missing', 'first')).toBe(false));
  });

  it('advances a directly armed Deck item in both directions without refiring at the boundaries', () => {
    fixture.navigation.isDetachedDeckBrowser = true;
    const trigger = vi.fn();
    const live = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
    window.addEventListener(AUTOMATION_LIVE_SLIDE_EVENT, live);
    onTestFinished(() => {
      window.removeEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
      window.removeEventListener(AUTOMATION_LIVE_SLIDE_EVENT, live);
    });
    const { result } = renderHook(useShow);
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.takeSlide());
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.currentOutputPlaylistEntryId).toBeNull();
    trigger.mockClear();
    live.mockClear();
    act(() => result.current.goPrev());
    expect(trigger).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
    act(() => result.current.goNext());
    expect(result.current.liveSlide?.id).toBe('two');
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(live).toHaveBeenCalledTimes(1);
    act(() => result.current.goNext());
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(live).toHaveBeenCalledTimes(1);
    act(() => result.current.goPrev());
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputPlaylistEntry).not.toHaveBeenCalled();
    expect(fixture.navigation.armOutputItem).toHaveBeenCalledTimes(3);
  });

  it('does not take when browsing a different item or a different row for the same item', () => {
    const { result, rerender } = renderHook(useShow);
    act(() => result.current.activateSlide(0));
    fixture.navigation.currentPlaylistEntryId = 'repeat';
    rerender();
    expect(result.current.browsedLiveSlideId).toBeNull();
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('two');
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledTimes(1);

    Object.assign(fixture.navigation, { isDetachedDeckBrowser: true, currentItemRef: presentation });
    rerender();
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.goNext());
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputItem).not.toHaveBeenCalled();

    fixture.navigation.currentItemRef = other;
    rerender();
    expect(result.current.browsedLiveSlideId).toBeNull();
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('chorus');
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputItem).not.toHaveBeenCalled();
  });

  it('does not convert a directly armed item into a playlist row while browsing', () => {
    fixture.navigation.isDetachedDeckBrowser = true;
    const { result, rerender } = renderHook(useShow);
    act(() => result.current.activateSlide(0));
    fixture.navigation.isDetachedDeckBrowser = false;
    rerender();
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('two');
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputPlaylistEntry).not.toHaveBeenCalled();
    expect(fixture.navigation.currentOutputPlaylistEntryId).toBeNull();
  });

  it('browses without taking when the selected slide differs from the live slide', () => {
    setDeckSlides('one', 'two', 'three', 'four');
    const trigger = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
    onTestFinished(() => window.removeEventListener(AUTOMATION_TRIGGER_EVENT, trigger));
    const { result } = renderHook(useShow);
    act(() => result.current.activateSlide(0));
    act(() => result.current.setCurrentSlideIndex(2));
    trigger.mockClear();
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('four');
    expect(result.current.liveSlide?.id).toBe('one');
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledTimes(1);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('keeps the live slide through reorder, duplicate and deletion before it, then clears it when removed', () => {
    setDeckSlides('one', 'two', 'three');
    const trigger = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
    onTestFinished(() => window.removeEventListener(AUTOMATION_TRIGGER_EVENT, trigger));
    const { result, rerender } = renderHook(useShow);
    act(() => result.current.activateSlide(1));
    trigger.mockClear();
    setDeckSlides('three', 'one', 'two');
    rerender();
    expect(result.current.liveSlide?.id).toBe('two');
    expect(result.current.liveSlideIndex).toBe(2);
    setDeckSlides('copy', 'three', 'one', 'two');
    rerender();
    expect(result.current.liveSlide?.id).toBe('two');
    expect(result.current.liveSlideIndex).toBe(3);
    setDeckSlides('copy', 'two');
    rerender();
    expect(result.current.liveSlide?.id).toBe('two');
    expect(result.current.liveSlideIndex).toBe(1);
    setDeckSlides('copy', 'replacement');
    rerender();
    expect(result.current.liveSlide).toBeNull();
    expect(result.current.liveSlideIndex).toBe(-1);
    expect(result.current.nextLiveSlide).toBeNull();
    setDeckSlides('copy', 'two', 'replacement');
    rerender();
    expect(result.current.liveSlide).toBeNull();
    setDeckSlides('copy', 'replacement');
    rerender();
    act(() => result.current.setCurrentSlideIndex(0));
    act(() => result.current.goNext());
    expect(result.current.currentSlide?.id).toBe('replacement');
    expect(result.current.liveSlide).toBeNull();
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledTimes(1);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('tracks scheduled and restored slides by ID across changes in order', () => {
    const { result, rerender } = renderHook(useShow);
    act(() => result.current.activateScheduledSlide(presentation, 'two'));
    setDeckSlides('two', 'one');
    rerender();
    expect(result.current.liveSlide?.id).toBe('two');
    expect(result.current.liveSlideIndex).toBe(0);
    act(() => expect(result.current.restoreLiveSlide(presentation, 'one', 'repeat')).toBe(true));
    setDeckSlides('one', 'two', 'three');
    rerender();
    expect(result.current.liveSlide?.id).toBe('one');
    expect(result.current.liveSlideIndex).toBe(0);
    expect(fixture.navigation.currentOutputPlaylistEntryId).toBe('repeat');
  });

  it('classifies sequential rowless takes without confusing repeated playlist rows', () => {
    const scope = { targetItemRef: presentation, currentOutputItemRef: presentation, targetIndex: 1, currentLiveIndex: 0 };
    expect(classifyTakeReason({ ...scope, targetEntryId: null, currentOutputEntryId: null })).toBe('sequential');
    expect(classifyTakeReason({ ...scope, targetEntryId: 'repeat', currentOutputEntryId: 'first' })).toBe('crossItem');
    expect(classifyTakeReason({ ...scope, targetEntryId: null, currentOutputEntryId: 'first' })).toBe('crossItem');
  });

  it('marks the live slide in the outline for the matching scope independently of browse selection', () => {
    const { result, rerender } = renderHook(() => {
      fixture.show = useShow();
      return useOutlineView();
    });
    act(() => currentShow().activateSlide(0));
    act(() => currentShow().setCurrentSlideIndex(1));
    expect(result.current.rows.map((row) => row.state)).toEqual(['live', 'selected']);
    fixture.navigation.currentPlaylistEntryId = 'repeat';
    rerender();
    expect(result.current.rows.map((row) => row.state)).not.toContain('live');
    fixture.navigation.isDetachedDeckBrowser = true;
    rerender();
    expect(result.current.rows.map((row) => row.state)).not.toContain('live');
    act(() => currentShow().activateSlide(0));
    act(() => currentShow().setCurrentSlideIndex(1));
    expect(result.current.rows.map((row) => row.state)).toEqual(['live', 'selected']);
    Object.assign(fixture.navigation, { isDetachedDeckBrowser: false, currentItemRef: other });
    rerender();
    expect(result.current.rows.map((row) => row.state)).not.toContain('live');
  });

  it('shows the editor badge only for the live slide in the matching scope', () => {
    function EditorBadge() {
      fixture.show = useShow();
      const slide = currentShow().slides[0];
      return createElement(ItemEditorSlideListItem, {
        slide, index: 0, isSelected: false, actionSlideIds: [], onSelect: () => undefined,
      });
    }
    const { getByTestId, rerender } = render(createElement(EditorBadge));
    act(() => currentShow().activateSlide(0));
    expect(getByTestId('editor-badge').getAttribute('data-live')).toBe('true');
    fixture.navigation.currentPlaylistEntryId = 'repeat';
    rerender(createElement(EditorBadge));
    expect(getByTestId('editor-badge').getAttribute('data-live')).toBe('false');
    Object.assign(fixture.navigation, { isDetachedDeckBrowser: true, currentItemRef: presentation });
    rerender(createElement(EditorBadge));
    act(() => currentShow().activateSlide(0));
    expect(getByTestId('editor-badge').getAttribute('data-live')).toBe('true');
    Object.assign(fixture.navigation, { isDetachedDeckBrowser: false, currentItemRef: other });
    rerender(createElement(EditorBadge));
    expect(getByTestId('editor-badge').getAttribute('data-live')).toBe('false');
  });

  it('shows the grid badge for direct and matching playlist output only', () => {
    function GridBadges() {
      fixture.show = useShow();
      return createElement(SingleSlideGrid, { integrations: {} as Parameters<typeof SingleSlideGrid>[0]['integrations'] });
    }
    const { getByTestId, rerender } = render(createElement(GridBadges));
    act(() => currentShow().activateSlide(0));
    act(() => currentShow().setCurrentSlideIndex(1));
    expect(getByTestId('grid-one').getAttribute('data-live')).toBe('true');
    expect(getByTestId('grid-two').getAttribute('data-live')).toBe('false');
    fixture.navigation.currentPlaylistEntryId = 'repeat';
    rerender(createElement(GridBadges));
    expect(getByTestId('grid-one').getAttribute('data-live')).toBe('false');
    fixture.navigation.isDetachedDeckBrowser = true;
    rerender(createElement(GridBadges));
    act(() => currentShow().activateSlide(0));
    expect(getByTestId('grid-one').getAttribute('data-live')).toBe('true');
    Object.assign(fixture.navigation, { isDetachedDeckBrowser: false, currentItemRef: other });
    rerender(createElement(GridBadges));
    expect(getByTestId('grid-verse').getAttribute('data-live')).toBe('false');
  });

  it('clears output when a timed live slide is deleted and waits for an explicit take', () => {
    vi.useFakeTimers();
    setDeckSlides('one', 'two', 'three');
    fixture.snapshot = { playbackSchedules: [{
      id: 'timing', kind: 'slide-timing', enabled: true, itemRef: presentation,
      steps: ['one', 'two', 'three'].map((slideId) => ({ slideId, durationMs: 1000 })),
    }] };
    const { rerender } = renderHook(() => usePlaybackSchedules(), { wrapper: ScheduledShow });
    act(() => currentShow().activateSlide(0));
    act(() => vi.advanceTimersByTime(800));
    setDeckSlides('two', 'three');
    rerender();
    expect(fixture.navigation.clearOutputItem).toHaveBeenCalledTimes(1);
    expect(fixture.navigation.currentOutputItemRef).toBeNull();
    act(() => vi.advanceTimersByTime(5000));
    expect(currentShow().liveSlide).toBeNull();
    expect(fixture.navigation.armOutputPlaylistEntry).toHaveBeenCalledTimes(1);
    act(() => currentShow().activateSlide(0));
    act(() => vi.advanceTimersByTime(1100));
    expect(currentShow().liveSlide?.id).toBe('three');
  });

  it('opens a synced deck directly, follows its live cursor and leaves playlist browsing intact', () => {
    vi.useFakeTimers();
    let time = 0;
    fixture.navigation.currentItemRef = null;
    fixture.audio = { currentAudioAssetId: 'audio', isPlaying: true, isPlaybackRunning: () => true, getCurrentTime: () => time };
    fixture.snapshot = { playbackSchedules: [{
      id: 'audio:audio', kind: 'audio-sync', enabled: true, itemRef: presentation, audioAssetId: 'audio',
      markers: [{ id: 'a', timeMs: 500, slideId: 'one' }, { id: 'b', timeMs: 1000, slideId: 'two' }],
    }] };
    const { rerender } = renderHook(() => usePlaybackSchedules(), { wrapper: ScheduledShow });
    expect(fixture.navigation.browseItem).toHaveBeenCalledWith(presentation);
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide).toBeNull();
    time = 0.6;
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().browsedLiveSlideId).toBe('one');
    time = 1.2;
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().currentSlideIndex).toBe(1);
    expect(currentShow().browsedLiveSlideId).toBe('two');
    expect(currentShow().isOutputArmedOnCurrent).toBe(true);
    fixture.audio.isPlaying = false;
    rerender();
    fixture.audio.isPlaying = true;
    rerender();
    expect(fixture.navigation.browseItem).toHaveBeenCalledTimes(1);
    expect(fixture.navigation.armOutputPlaylistEntry).not.toHaveBeenCalled();
    expect(fixture.navigation.currentPlaylistEntryId).toBe('first');
  });

  it('suspends audio sync after deleting the live slide, including when markers disappear and return', () => {
    vi.useFakeTimers();
    setDeckSlides('one', 'two', 'three');
    let audioTime = 0;
    fixture.audio = { currentAudioAssetId: 'audio', isPlaybackRunning: () => true, getCurrentTime: () => audioTime };
    fixture.snapshot = { playbackSchedules: [{
      id: 'sync', kind: 'audio-sync', enabled: true, itemRef: presentation, audioAssetId: 'audio',
      markers: ['one', 'two', 'three'].map((slideId, index) => ({ id: `m${index}`, timeMs: index * 1000, slideId })),
    }] };
    const { result, rerender } = renderHook(() => usePlaybackSchedules(), { wrapper: ScheduledShow });
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide?.id).toBe('one');
    setDeckSlides('two', 'three');
    rerender();
    expect(fixture.navigation.currentOutputItemRef).toBeNull();
    expect(result.current.syncSuspended).toBe(true);
    audioTime = 2;
    act(() => vi.advanceTimersByTime(2000));
    expect(currentShow().liveSlide).toBeNull();
    setDeckSlides();
    rerender();
    setDeckSlides('one', 'two', 'three');
    rerender();
    expect(result.current.syncSuspended).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(currentShow().liveSlide).toBeNull();
    act(() => result.current.resumeSync());
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide?.id).toBe('three');
  });

  it.each([false, true])('starts a different audio track after clearing output (clear audio: %s)', (clearAudio) => {
    vi.useFakeTimers();
    setDeckSlides('one', 'two', 'three');
    fixture.content.mediaAssetsById = new Map([['audio', {}], ['audio-b', {}]]);
    fixture.audio = { currentAudioAssetId: 'audio', isPlaybackRunning: () => true, getCurrentTime: () => 0 };
    fixture.snapshot = { playbackSchedules: [
      { id: 'sync-a', kind: 'audio-sync', enabled: true, itemRef: presentation, audioAssetId: 'audio',
        markers: [{ id: 'a', timeMs: 0, slideId: 'one' }] },
      { id: 'sync-b', kind: 'audio-sync', enabled: true, itemRef: presentation, audioAssetId: 'audio-b',
        markers: [{ id: 'b', timeMs: 0, slideId: 'two' }] },
    ] };
    const { result, rerender } = renderHook(() => usePlaybackSchedules(), { wrapper: ScheduledShow });
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide?.id).toBe('one');
    (fixture.navigation.clearOutputItem as () => void)();
    if (clearAudio) fixture.audio = { ...fixture.audio, currentAudioAssetId: null };
    rerender();
    expect(currentShow().liveSlide).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(currentShow().liveSlide).toBeNull();
    fixture.audio = { ...fixture.audio, currentAudioAssetId: 'audio-b' };
    rerender();
    expect(result.current.syncSuspended).toBe(false);
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide?.id).toBe('two');
  });

  it('allows the same audio track to start again when rearmed after Clear All', () => {
    vi.useFakeTimers();
    fixture.audio = { currentAudioAssetId: 'audio', isPlaybackRunning: () => true, getCurrentTime: () => 0 };
    fixture.snapshot = { playbackSchedules: [{
      id: 'sync', kind: 'audio-sync', enabled: true, itemRef: presentation, audioAssetId: 'audio',
      markers: [{ id: 'a', timeMs: 0, slideId: 'one' }],
    }] };
    const { result, rerender } = renderHook(() => usePlaybackSchedules(), { wrapper: ScheduledShow });
    act(() => vi.advanceTimersByTime(20));
    (fixture.navigation.clearOutputItem as () => void)();
    fixture.audio = { ...fixture.audio, currentAudioAssetId: null };
    rerender();
    act(() => vi.advanceTimersByTime(1000));
    expect(currentShow().liveSlide).toBeNull();
    fixture.audio = { ...fixture.audio, currentAudioAssetId: 'audio' };
    rerender();
    expect(result.current.syncSuspended).toBe(false);
    act(() => vi.advanceTimersByTime(20));
    expect(currentShow().liveSlide?.id).toBe('one');
  });
});
