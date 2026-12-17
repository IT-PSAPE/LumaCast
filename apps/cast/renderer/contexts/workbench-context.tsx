import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { OverlayAnimation } from '@lumacast/composition';
import { OverlayStackContext, useOverlayStack, type OverlayStackValue } from '@lumacast/ui';
import type { DrawerTab, DrawerViewModeMap, InspectorTab, ProgramGridDensity, ProgramMode, ProgramSurfaceKind, ResourceDrawerViewMode, SettingsTabId, SlideBrowserMode, WorkbenchMode } from '../types/ui';
import { useGridSize } from '../hooks/use-grid-size';
import { useLocalStorage } from '../hooks/use-local-storage';

// ─── Slide browser preference ───────────────────────────────────────

interface OverlayDefaultsState {
  animationKind: OverlayAnimation['kind'];
  autoClearDurationMs: number | null;
  durationMs: number;
}

type WorkbenchContextValue = {
  state: {
    deckBrowserGridItemSize: number;
    deckBrowserGridSizeMax: number;
    deckBrowserGridSizeMin: number;
    deckBrowserGridSizeStep: number;
    drawerTab: DrawerTab;
    drawerViewModes: DrawerViewModeMap;
    inspectorTab: InspectorTab;
    overlayDefaults: OverlayDefaultsState;
    programMode: ProgramMode;
    programSingleSurface: ProgramSurfaceKind;
    programGridDensity: ProgramGridDensity;
    slideBrowserMode: SlideBrowserMode;
    settingsTab: SettingsTabId;
    workbenchMode: WorkbenchMode;
  };
  actions: {
    setDeckBrowserGridItemSize: (size: number) => void;
    setDrawerTab: (tab: DrawerTab) => void;
    setDrawerViewMode: (tab: DrawerTab, mode: ResourceDrawerViewMode) => void;
    setInspectorTab: (tab: InspectorTab) => void;
    updateOverlayDefaults: (next: Partial<OverlayDefaultsState>) => void;
    setProgramMode: (mode: ProgramMode) => void;
    setProgramSingleSurface: (surface: ProgramSurfaceKind) => void;
    setProgramGridDensity: (density: ProgramGridDensity) => void;
    setSlideBrowserMode: (mode: SlideBrowserMode) => void;
    setSettingsTab: (tab: SettingsTabId) => void;
    setWorkbenchMode: (mode: WorkbenchMode) => void;
  };
  overlayStack: OverlayStackValue;
};

const WorkbenchStateContext = createContext<WorkbenchContextValue['state'] | null>(null);
const WorkbenchActionsContext = createContext<WorkbenchContextValue['actions'] | null>(null);
const WORKBENCH_MODE_STORAGE_KEY = 'lumacast.workbench-mode.v1';
const SLIDE_BROWSER_MODE_STORAGE_KEY = 'lumacast.slide-browser-mode.v1';
const LEGACY_DECK_BROWSER_STORAGE_KEY = 'lumacast.deck-browser-preferences.v1';
const DRAWER_VIEW_MODES_STORAGE_KEY = 'lumacast.drawer-view-modes.v1';
const DEFAULT_DRAWER_VIEW_MODES: DrawerViewModeMap = { deck: 'grid', image: 'grid', video: 'grid', audio: 'list', themes: 'grid' };
const OVERLAY_DEFAULTS_STORAGE_KEY = 'lumacast.overlay-defaults.v1';
const PROGRAM_MODE_STORAGE_KEY = 'lumacast.program-mode.v1';
const PROGRAM_SINGLE_SURFACE_STORAGE_KEY = 'lumacast.program-single-surface.v1';
const PROGRAM_GRID_DENSITY_STORAGE_KEY = 'lumacast.program-grid-density.v1';
// `stream` is deliberately absent: it is valid to enter, never to restore. Opening Stream starts the stream runtime
// (cameras, microphones), so a stored `stream` mode launches as Show.
const RESTORABLE_MODES = new Set<WorkbenchMode>(['show', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'macro-editor', 'settings']);
const DEFAULT_OVERLAY_DEFAULTS: OverlayDefaultsState = {
  animationKind: 'dissolve',
  durationMs: 400,
  autoClearDurationMs: null,
};

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [workbenchMode, setWorkbenchMode] = useLocalStorage<WorkbenchMode>(WORKBENCH_MODE_STORAGE_KEY, 'show', parseWorkbenchMode);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('deck');
  const [drawerViewModes, setDrawerViewModesRaw] = useLocalStorage<DrawerViewModeMap>(
    DRAWER_VIEW_MODES_STORAGE_KEY,
    DEFAULT_DRAWER_VIEW_MODES,
    parseDrawerViewModes,
    JSON.stringify,
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('presentation');
  const [legacySlideBrowserMode] = useState(readLegacySlideBrowserMode);
  const [slideBrowserMode, setSlideBrowserMode] = useLocalStorage<SlideBrowserMode>(
    SLIDE_BROWSER_MODE_STORAGE_KEY,
    legacySlideBrowserMode ?? 'grid',
    parseSlideBrowserMode,
  );
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('appearance');
  const [overlayDefaults, setOverlayDefaults] = useLocalStorage<OverlayDefaultsState>(
    OVERLAY_DEFAULTS_STORAGE_KEY,
    DEFAULT_OVERLAY_DEFAULTS,
    parseOverlayDefaults,
    JSON.stringify,
  );
  const [programMode, setProgramMode] = useLocalStorage<ProgramMode>(
    PROGRAM_MODE_STORAGE_KEY,
    'single',
    parseProgramMode,
  );
  const [programSingleSurface, setProgramSingleSurface] = useLocalStorage<ProgramSurfaceKind>(
    PROGRAM_SINGLE_SURFACE_STORAGE_KEY,
    'program',
    parseProgramSurfaceKind,
  );
  const [programGridDensity, setProgramGridDensity] = useLocalStorage<ProgramGridDensity>(
    PROGRAM_GRID_DENSITY_STORAGE_KEY,
    1,
    parseProgramGridDensity,
  );
  const {
    gridSize: deckBrowserGridItemSize,
    setGridSize: setDeckBrowserGridItemSize,
    min: deckBrowserGridSizeMin,
    max: deckBrowserGridSizeMax,
    step: deckBrowserGridSizeStep,
  } = useGridSize('lumacast.grid-size.slide-browser', 6, 4, 8);

  // Overlay stack (modal/dialog portal) — shared implementation, see @lumacast/ui.
  const overlayStack = useOverlayStack();

  const setDrawerViewMode = useCallback((tab: DrawerTab, mode: ResourceDrawerViewMode) => {
    setDrawerViewModesRaw({ ...drawerViewModes, [tab]: mode });
  }, [drawerViewModes, setDrawerViewModesRaw]);

  useEffect(() => {
    const storedMode = window.localStorage.getItem(SLIDE_BROWSER_MODE_STORAGE_KEY);
    if (storedMode === null || parseSlideBrowserMode(storedMode) === null) {
      window.localStorage.setItem(SLIDE_BROWSER_MODE_STORAGE_KEY, slideBrowserMode);
    }
    window.localStorage.removeItem(LEGACY_DECK_BROWSER_STORAGE_KEY);
  }, [slideBrowserMode]);

  const updateOverlayDefaults = useCallback((next: Partial<OverlayDefaultsState>) => {
    setOverlayDefaults(sanitizeOverlayDefaults({
      ...overlayDefaults,
      ...next,
    }));
  }, [overlayDefaults, setOverlayDefaults]);

  const state = useMemo<WorkbenchContextValue['state']>(() => ({
    deckBrowserGridItemSize,
    deckBrowserGridSizeMax,
    deckBrowserGridSizeMin,
    deckBrowserGridSizeStep,
    drawerTab,
    drawerViewModes,
    inspectorTab,
    overlayDefaults,
    programMode,
    programSingleSurface,
    programGridDensity,
    slideBrowserMode,
    settingsTab,
    workbenchMode,
  }), [
    deckBrowserGridItemSize,
    deckBrowserGridSizeMax,
    deckBrowserGridSizeMin,
    deckBrowserGridSizeStep,
    drawerTab,
    drawerViewModes,
    inspectorTab,
    overlayDefaults,
    programMode,
    programSingleSurface,
    programGridDensity,
    slideBrowserMode,
    settingsTab,
    workbenchMode,
  ]);

  const actions = useMemo<WorkbenchContextValue['actions']>(() => ({
    setDeckBrowserGridItemSize,
    setDrawerTab,
    setDrawerViewMode,
    setInspectorTab,
    updateOverlayDefaults,
    setProgramMode,
    setProgramSingleSurface,
    setProgramGridDensity,
    setSlideBrowserMode,
    setSettingsTab,
    setWorkbenchMode,
  }), [
    setDeckBrowserGridItemSize,
    setDrawerTab,
    setDrawerViewMode,
    setInspectorTab,
    updateOverlayDefaults,
    setProgramMode,
    setProgramSingleSurface,
    setProgramGridDensity,
    setSlideBrowserMode,
    setSettingsTab,
    setWorkbenchMode,
  ]);

  return (
    <WorkbenchStateContext.Provider value={state}>
      <WorkbenchActionsContext.Provider value={actions}>
        <OverlayStackContext.Provider value={overlayStack}>
          {children}
        </OverlayStackContext.Provider>
      </WorkbenchActionsContext.Provider>
    </WorkbenchStateContext.Provider>
  );
}

export function useWorkbench(): WorkbenchContextValue {
  const state = useContext(WorkbenchStateContext);
  const actions = useContext(WorkbenchActionsContext);
  const overlayStack = useContext(OverlayStackContext);
  if (!state || !actions || !overlayStack) throw new Error('useWorkbench must be used within WorkbenchProvider');
  return { state, actions, overlayStack };
}

function parseWorkbenchMode(raw: string): WorkbenchMode | null {
  return RESTORABLE_MODES.has(raw as WorkbenchMode) ? (raw as WorkbenchMode) : null;
}

function isValidViewMode(value: unknown): value is ResourceDrawerViewMode {
  return value === 'grid' || value === 'list';
}

function parseDrawerViewModes(raw: string): DrawerViewModeMap | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const deck = parsed.deck;
    const image = parsed.image;
    const video = parsed.video;
    const audio = parsed.audio;
    const themes = parsed.themes;
    if (!isValidViewMode(deck) || !isValidViewMode(image) || !isValidViewMode(video) || !isValidViewMode(audio) || !isValidViewMode(themes)) return null;
    return { deck, image, video, audio, themes };
  } catch {
    return null;
  }
}

function parseSlideBrowserMode(raw: string): SlideBrowserMode | null {
  return raw === 'grid' || raw === 'list' ? raw : null;
}

function readLegacySlideBrowserMode(): SlideBrowserMode | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_DECK_BROWSER_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { slideBrowserMode?: unknown };
    return parsed.slideBrowserMode === 'grid' || parsed.slideBrowserMode === 'list'
      ? parsed.slideBrowserMode
      : null;
  } catch {
    return null;
  }
}

function parseOverlayDefaults(raw: string): OverlayDefaultsState | null {
  try {
    return sanitizeOverlayDefaults(JSON.parse(raw) as Partial<OverlayDefaultsState>);
  } catch {
    return null;
  }
}

function sanitizeOverlayDefaults(value: Partial<OverlayDefaultsState>): OverlayDefaultsState {
  const animationKind = value.animationKind === 'none'
    || value.animationKind === 'dissolve'
    || value.animationKind === 'fade'
    || value.animationKind === 'pulse'
    ? value.animationKind
    : DEFAULT_OVERLAY_DEFAULTS.animationKind;
  const durationMs = sanitizeDuration(value.durationMs, DEFAULT_OVERLAY_DEFAULTS.durationMs);
  const autoClearDurationMs = value.autoClearDurationMs == null
    ? null
    : sanitizeDuration(value.autoClearDurationMs, DEFAULT_OVERLAY_DEFAULTS.durationMs);

  return {
    animationKind,
    durationMs,
    autoClearDurationMs,
  };
}

function sanitizeDuration(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.round(value));
}

function parseProgramMode(raw: string): ProgramMode | null {
  return raw === 'single' || raw === 'all' ? raw : null;
}

function parseProgramSurfaceKind(raw: string): ProgramSurfaceKind | null {
  if (raw === 'preview') return 'program';
  return raw === 'program' || raw === 'monitor' || raw === 'stage' ? raw : null;
}

function parseProgramGridDensity(raw: string): ProgramGridDensity | null {
  const parsed = Number(raw);
  return parsed === 1 || parsed === 2 ? (parsed as ProgramGridDensity) : null;
}
