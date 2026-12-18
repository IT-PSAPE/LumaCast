// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useSlideSelection } from '../../../apps/cast/renderer/contexts/slide/use-slide-selection';
import { useSlideOutput } from '../../../apps/cast/renderer/contexts/slide/use-slide-output';
import { AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';
import { resetNdiTakeCorrelationsForTest } from '../../../apps/cast/renderer/utils/ndi-take-correlation';

const fixture = vi.hoisted(() => ({
  navigation: {} as Record<string, unknown>,
  content: {} as Record<string, unknown>,
  status: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => fixture.navigation,
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: fixture.status }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => fixture.content,
  itemRefKey: (ref: { type: string; id: string }) => `${ref.type}:${ref.id}`,
}));

const presentation = { type: 'presentation', id: 'deck' } as const;
const other = { type: 'lyric', id: 'song' } as const;
const row = (id: string) => ({
  id, kind: 'item', reference: { type: 'presentation', itemId: 'deck' },
});

function useShow() {
  const selection = useSlideSelection();
  return { ...selection, ...useSlideOutput(selection) };
}

beforeEach(() => {
  fixture.navigation = {
    currentItemRef: presentation, currentPlaylistItemRef: presentation, currentPlaylistEntryId: 'first',
    currentOutputPlaylistEntryId: null, currentOutputItemRef: null, currentPlaylistRows: [row('first'), row('repeat')],
    isDetachedDeckBrowser: false, selectPlaylistEntry: vi.fn(), selectPlaylistItem: vi.fn(),
    armOutputPlaylistEntry: vi.fn((id: string) => {
      fixture.navigation.currentOutputPlaylistEntryId = id;
      fixture.navigation.currentOutputItemRef = presentation;
    }),
    armOutputItem: vi.fn(),
  };
  fixture.content = {
    slidesForItemRef: (ref: { id: string } | null) => ref?.id === 'deck'
      ? [{ id: 'one' }, { id: 'two' }] : ref?.id === 'song' ? [{ id: 'verse' }] : [],
    liveSlideElementsBySlideId: new Map(),
  };
  fixture.status.mockClear();
});

afterEach(() => {
  cleanup();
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
});
