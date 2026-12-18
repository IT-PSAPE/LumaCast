// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PresentationTheme, Slide, SlideElement } from '@lumacast/composition';
import type { AppSnapshot } from '@lumacast/protocol';
import {
  ThemeDraftProjectionContext, useProjectContent, type ThemeDraftProjection,
} from '../../../apps/cast/renderer/contexts/use-project-content';
import type { ReactNode } from 'react';

const fixture = vi.hoisted(() => ({ snapshot: null as AppSnapshot | null }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.snapshot }),
}));

const element: SlideElement = {
  id: 'theme-text', slideId: 'theme-slide', type: 'text', x: 10, y: 0, width: 100, height: 50,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
  payload: { text: 'Text', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
};
const theme: PresentationTheme = {
  id: 'theme', slideId: 'theme-slide', name: 'Theme', width: 1920, height: 1080, order: 0,
  elements: [element], createdAt: '', updatedAt: '',
};
const slide: Slide = {
  id: 'slide', presentationId: 'presentation', lyricId: null, presentationThemeId: null,
  lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
  kind: 'presentation', width: 1920, height: 1080, notes: '', order: 0,
  backgroundSource: 'theme', createdAt: '', updatedAt: '',
};
const projection: ThemeDraftProjection = {
  presentation: new Map([['theme', { ...theme, elements: [{ ...element, x: 99 }] }]]),
  lyric: null,
  overlay: null,
};

function Wrapper({ children }: { children: ReactNode }) {
  return <ThemeDraftProjectionContext.Provider value={projection}>{children}</ThemeDraftProjectionContext.Provider>;
}

afterEach(cleanup);

it('resolves persisted slide content independently of unsaved theme drafts', () => {
  fixture.snapshot = {
    presentations: [{ id: 'presentation', title: 'Presentation', themeId: 'theme', order: 0, createdAt: '', updatedAt: '' }],
    lyrics: [], slides: [slide], slideElements: [], mediaAssets: [], overlays: [], presentationThemes: [theme],
    lyricThemes: [], overlayThemes: [], stages: [], playlists: [], playlistEntries: [], cues: [], automations: [], triggerBindings: [],
  };
  const { result } = renderHook(() => ({
    live: useProjectContent(),
    persisted: useProjectContent({ includeThemeDrafts: false }),
  }), { wrapper: Wrapper });
  expect(result.current.live.liveSlideElementsBySlideId.get('slide')?.[0]?.x).toBe(99);
  expect(result.current.persisted.liveSlideElementsBySlideId.get('slide')?.[0]?.x).toBe(10);
});
