import { vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { GroupElementPayload, Presentation, SlideBackground, SlideElement } from '@lumacast/composition';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { applyPatch } from '@lumacast/protocol';
import { AssetEditorProvider } from '../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { NavigationProvider } from '../../../../../../apps/cast/renderer/contexts/navigation-context';
import { themeMocks } from './theme-mocks';

// Fixtures and the provider harness shared by the theme-editor tests. Each test
// file keeps its own `vi.mock` calls (they must be hoisted per file) and points
// them at `themeMocks`.

export function makeTextElement(id: Id, text: string, slideId = ''): SlideElement {
  const now = new Date().toISOString();
  return {
    id,
    slideId,
    type: 'text',
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    layer: 'content',
    payload: {
      text,
      fontFamily: 'Avenir Next',
      fontSize: 48,
      color: '#FFFFFF',
      alignment: 'left',
      weight: '400',
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function makeGroupElement(id: Id, children: SlideElement[], slideId = ''): SlideElement {
  const now = new Date().toISOString();
  return {
    id,
    slideId,
    type: 'group',
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    layer: 'content',
    payload: { children } satisfies GroupElementPayload,
    createdAt: now,
    updatedAt: now,
  };
}

// #219 item-model refactor decision D2: the theme families share one
// structural row shape — there is no `kind` discriminant on the row itself,
// only on which snapshot array it lives in.
export interface ThemeFixture {
  id: Id;
  slideId: Id;
  name: string;
  width: number;
  height: number;
  order: number;
  background?: SlideBackground | null;
  elements: SlideElement[];
  createdAt: string;
  updatedAt: string;
}

export function makeTheme(id: Id, name: string, partial: Partial<ThemeFixture> = {}): ThemeFixture {
  const now = new Date().toISOString();
  return {
    id,
    slideId: `${id}:slide`,
    name,
    width: 1920,
    height: 1080,
    order: 0,
    createdAt: now,
    updatedAt: now,
    elements: [makeTextElement(`${id}:title`, name, `${id}:slide`)],
    ...partial,
  };
}

export function makePresentation(id: Id, title: string, themeId: Id | null): Presentation {
  const now = new Date().toISOString();
  return { id, title, themeId, order: 0, createdAt: now, updatedAt: now };
}

export function makeSnapshot(partial: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    presentations: [],
    lyrics: [],
    slides: [],
    slideElements: [],
    mediaAssets: [],
    overlays: [],
    presentationThemes: [],
    lyricThemes: [],
    overlayThemes: [],
    stages: [],
    playlists: [],
    playlistEntries: [],
    cues: [],
    automations: [],
    triggerBindings: [],
    ...partial,
  };
}

function makeProjectContent(snapshot: AppSnapshot) {
  const presentationsById = new Map(snapshot.presentations.map((p) => [p.id, p]));
  const lyricsById = new Map(snapshot.lyrics.map((l) => [l.id, l]));

  return {
    presentations: snapshot.presentations,
    lyrics: snapshot.lyrics,
    slides: snapshot.slides,
    slideElements: snapshot.slideElements,
    mediaAssets: [],
    overlays: snapshot.overlays,
    presentationThemes: snapshot.presentationThemes,
    lyricThemes: snapshot.lyricThemes,
    overlayThemes: snapshot.overlayThemes,
    stages: snapshot.stages,
    cues: [],
    automations: [],
    triggerBindings: [],
    presentationsById,
    lyricsById,
    slidesByItem: new Map(),
    slideElementsBySlideId: new Map(snapshot.slides.map((slide) => [slide.id, snapshot.slideElements.filter((element) => element.slideId === slide.id)])),
    mediaAssetsById: new Map(),
    overlaysById: new Map(snapshot.overlays.map((o) => [o.id, o])),
    presentationThemesById: new Map(snapshot.presentationThemes.map((t) => [t.id, t])),
    lyricThemesById: new Map(snapshot.lyricThemes.map((t) => [t.id, t])),
    overlayThemesById: new Map(snapshot.overlayThemes.map((t) => [t.id, t])),
    stagesById: new Map(snapshot.stages.map((s) => [s.id, s])),
    cuesById: new Map(),
    automationsById: new Map(),
    resolveItemRef: (ref: { type: string; id: Id } | null | undefined) => {
      if (!ref) return null;
      if (ref.type === 'presentation') return presentationsById.get(ref.id) ?? null;
      return lyricsById.get(ref.id) ?? null;
    },
    slidesForItemRef: () => [],
  };
}

/**
 * Mounts the asset editor (and, with `withNavigation`, the navigation provider)
 * over an in-memory snapshot that `mutatePatch` applies patches to. Returns the
 * hook result: `result.current` holds whatever `useValue` returns.
 */
export function mountThemeEditors<T>(
  initial: AppSnapshot,
  useValue: () => T,
  { withNavigation = false }: { withNavigation?: boolean } = {},
): { current: T } {
  let snapshot = initial;
  themeMocks.cast.snapshot = initial;
  themeMocks.cast.mutatePatch = async (action: () => Promise<SnapshotPatch>): Promise<AppSnapshot> => {
    const patch = await action();
    snapshot = applyPatch(snapshot, patch);
    return snapshot;
  };
  themeMocks.cast.runOperation = async (_text: string, action: () => Promise<unknown>) => action();
  themeMocks.cast.setStatusText = vi.fn();
  themeMocks.project.value = makeProjectContent(initial);
  themeMocks.workbench.state = {
    state: {
      workbenchMode: 'show',
      overlayDefaults: { animationKind: 'none', durationMs: 0, autoClearDurationMs: null },
    },
  };

  const wrapper = ({ children }: { children: ReactNode }) => (
    <AssetEditorProvider>
      {withNavigation ? <NavigationProvider>{children}</NavigationProvider> : children}
    </AssetEditorProvider>
  );
  return renderHook(useValue, { wrapper }).result;
}

export function setCastApi(overrides: Record<string, unknown>): void {
  (window as unknown as { castApi: Record<string, unknown> }).castApi = {
    createTheme: vi.fn(),
    updateTheme: vi.fn(),
    deleteTheme: vi.fn(),
    applyThemeToItem: vi.fn(),
    applyThemeToOverlay: vi.fn(),
    detachThemeFromItem: vi.fn(),
    syncThemeToLinkedItems: vi.fn(),
    createItem: vi.fn(),
    ...overrides,
  };
}
