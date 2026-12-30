// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AppSnapshot } from '@lumacast/protocol';
import { makeSnapshot, firstSlide, presentation } from './fixtures/navigation-workflow';
import { ObservabilityPortProvider } from '../../../apps/cast/renderer/contexts/observability-port';
import { NavigationProvider, useNavigation } from '../../../apps/cast/renderer/contexts/navigation-context';
import { SlideProvider, useSlides } from '../../../apps/cast/renderer/contexts/slide-context';
import { classifyTakeReason } from '../../../apps/cast/renderer/contexts/slide/slide-helpers';

const fixture = vi.hoisted(() => ({ snapshot: null as AppSnapshot | null }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.snapshot }),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ resolveThemeIdForMutation: async (id: string) => id }),
}));

function Wrapper({ children }: { children: ReactNode }) {
  return <ObservabilityPortProvider port={{ record: () => {} }}><NavigationProvider><SlideProvider>{children}</SlideProvider></NavigationProvider></ObservabilityPortProvider>;
}

afterEach(() => { cleanup(); fixture.snapshot = null; });

it('waits for the project snapshot and ignores slides belonging to other owners', () => {
  const { result, rerender } = renderHook(() => ({ nav: useNavigation(), slides: useSlides() }), { wrapper: Wrapper });
  expect(result.current.nav.currentPlaylistId).toBeNull();
  expect(result.current.slides.slides).toEqual([]);
  const snapshot = makeSnapshot();
  fixture.snapshot = {
    ...snapshot,
    slides: [...snapshot.slides, { ...firstSlide, id: 'overlay-slide', kind: 'overlay', presentationId: null, overlayId: 'overlay' }],
  };
  rerender();
  expect(result.current.nav.currentPlaylistId).toBe('list');
  expect([...result.current.nav.slideCountByItem]).toEqual([['presentation:deck', 2], ['lyric:song', 1]]);
});

it('classifies adjacent takes, jumps and cross-item takes for output correlation', () => {
  const current = {
    targetEntryId: 'row', targetItemRef: presentation, targetIndex: 1,
    currentOutputEntryId: 'row', currentOutputItemRef: presentation, currentLiveIndex: 0,
  };
  expect(classifyTakeReason(current)).toBe('sequential');
  expect(classifyTakeReason({ ...current, targetIndex: 0 })).toBe('jump');
  expect(classifyTakeReason({ ...current, currentLiveIndex: -1 })).toBe('jump');
  expect(classifyTakeReason({ ...current, targetEntryId: 'another-row' })).toBe('crossItem');
  expect(classifyTakeReason({ ...current, targetItemRef: null })).toBe('crossItem');
});
