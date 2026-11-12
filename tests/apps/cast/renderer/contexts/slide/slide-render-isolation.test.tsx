import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Slide } from '@lumacast/composition';
import { SlideProvider, useSlideActions, useSlideData, useSlides } from '../../../../../../apps/cast/renderer/contexts/slide-context';

// Browsing to another slide changes slide data only; the stable actions
// consumer must not re-render.

const ITEM_REF = { type: 'presentation', id: 'item1' } as const;
const mocks = vi.hoisted(() => ({
  setStatusText: vi.fn(),
  navigation: null as unknown,
  slides: [{ id: 's1' }, { id: 's2' }, { id: 's3' }] as unknown[],
  elementsBySlide: new Map(),
}));
mocks.navigation = {
  currentItemRef: ITEM_REF,
  currentPlaylistEntryId: 'entry-a',
  currentPlaylistItemRef: ITEM_REF,
  currentPlaylistRows: [],
  currentOutputPlaylistEntryId: null,
  currentOutputItemRef: null,
  isDetachedDeckBrowser: false,
  armOutputPlaylistEntry: vi.fn(),
  armOutputItem: vi.fn(),
  selectPlaylistEntry: vi.fn(),
  selectPlaylistItem: vi.fn(),
};

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: vi.fn(), runOperation: vi.fn(), setStatusText: mocks.setStatusText }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => mocks.navigation,
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: { type: string; id: string }) => `${ref.type}:${ref.id}`,
  useProjectContent: () => ({
    slidesForItemRef: () => mocks.slides,
    liveSlideElementsBySlideId: mocks.elementsBySlide,
  }),
}));

const renders = { actions: 0, data: 0, merged: 0 };
let latestActions: ReturnType<typeof useSlideActions> | null = null;
let latestData: ReturnType<typeof useSlideData> | null = null;
let latestMerged: ReturnType<typeof useSlides> | null = null;

function ActionsConsumer() { latestActions = useSlideActions(); renders.actions += 1; return null; }
function DataConsumer() { latestData = useSlideData(); renders.data += 1; return null; }
function MergedConsumer() { latestMerged = useSlides(); renders.merged += 1; return null; }

afterEach(cleanup);

function mount() {
  for (const key of Object.keys(renders) as (keyof typeof renders)[]) renders[key] = 0;
  render(
    <SlideProvider>
      <ActionsConsumer />
      <DataConsumer />
      <MergedConsumer />
    </SlideProvider>,
  );
}

describe('SlideProvider render isolation', () => {
  it('does not re-render actions consumers when the browsed slide changes', () => {
    mount();
    const before = { ...renders };
    const actionsBefore = latestActions!;
    const goNextBefore = actionsBefore.goNext;

    act(() => { latestActions!.setCurrentSlideIndex(1); });

    expect(latestData!.currentSlideIndex).toBe(1);
    expect((latestData!.currentSlide as Slide | null)?.id).toBe('s2');
    expect(renders.data).toBeGreaterThan(before.data);
    expect(renders.merged).toBeGreaterThan(before.merged);
    expect(renders.actions).toBe(before.actions);
    expect(latestActions).toBe(actionsBefore);
    expect(latestActions!.goNext).toBe(goNextBefore);
  });

  it('actions read the latest state after data changes', () => {
    mount();
    act(() => { latestActions!.setCurrentSlideIndex(0); });
    const goNext = latestActions!.goNext;
    act(() => { goNext(); });
    expect(latestData!.currentSlideIndex).toBe(1);
    act(() => { goNext(); });
    expect(latestData!.currentSlideIndex).toBe(2);
  });

  it('merges data and actions for useSlides consumers', () => {
    mount();
    expect(latestMerged).toMatchObject({ slides: mocks.slides, isOutputArmedOnCurrent: false });
    for (const key of Object.keys(latestActions!) as (keyof typeof latestActions)[]) {
      expect(latestMerged![key]).toBe(latestActions![key]);
    }
  });

  it('throws outside a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<ActionsConsumer />)).toThrow('useSlideActions must be used within SlideProvider');
    spy.mockRestore();
  });
});
