import { createContext, useContext, useRef, type ReactNode } from 'react';
import { ThemeDraftProjectionContext, useProjectContent } from '../use-project-content';
import { useCast } from '../app-context';
import { useWorkbench } from '../workbench-context';
import type { AssetEditorContextValue, DeckEditorValue, OverlayEditorValue, StageEditorValue, ThemeEditorValue } from './asset-editor-types';
import { useOverlayEditorValue } from './use-overlay-editor';
import { useStageEditorValue } from './use-stage-editor';
import { useDeckEditorValue } from './use-deck-editor';
import { useThemeEditorValue } from './use-theme-editor';

export type { ThemeApplyTarget, ThemeEditorValue } from './asset-editor-types';

// Each editor lives in its own hook (use-*-editor.ts) and publishes through
// its own context, so a consumer re-renders only for the editor it reads.

// ─── Context ────────────────────────────────────────────────────────

const OverlayEditorContext = createContext<OverlayEditorValue | null>(null);
const ThemeEditorContext = createContext<ThemeEditorValue | null>(null);
const DeckEditorContext = createContext<DeckEditorValue | null>(null);
const StageEditorContext = createContext<StageEditorValue | null>(null);

// ─── Provider ───────────────────────────────────────────────────────

export function AssetEditorProvider({ children }: { children: ReactNode }) {
  const { mutatePatch, setStatusText } = useCast();
  const { state: { workbenchMode, overlayDefaults } } = useWorkbench();
  const {
    overlays: persistedOverlays,
    presentationThemes: persistedPresentationThemes,
    lyricThemes: persistedLyricThemes,
    overlayThemes: persistedOverlayThemes,
    stages: persistedStages,
    slideElementsBySlideId,
    slides: projectSlides,
    presentationsById,
    lyricsById,
  } = useProjectContent();

  const pushDeckChangesRef = useRef<() => Promise<void>>(async () => {});

  const overlayValue = useOverlayEditorValue({ persistedOverlays, workbenchMode, overlayDefaults, mutatePatch, setStatusText });
  const { themeValue, themeForItem, themeDraftProjection } = useThemeEditorValue({
    persistedPresentationThemes, persistedLyricThemes, persistedOverlayThemes, workbenchMode,
    presentationsById, lyricsById, pushDeckChangesRef, mutatePatch, setStatusText,
  });
  const stageValue = useStageEditorValue({ persistedStages, workbenchMode, mutatePatch, setStatusText });
  const deckValue = useDeckEditorValue({
    workbenchMode, slideElementsBySlideId, projectSlides, presentationsById, lyricsById,
    themeForItem, pushDeckChangesRef, mutatePatch, setStatusText,
  });

  // ── Combined value ──

  return (
    <OverlayEditorContext.Provider value={overlayValue}>
      <ThemeEditorContext.Provider value={themeValue}>
        <DeckEditorContext.Provider value={deckValue}>
          <StageEditorContext.Provider value={stageValue}>
            <ThemeDraftProjectionContext.Provider value={themeDraftProjection}>
              {children}
            </ThemeDraftProjectionContext.Provider>
          </StageEditorContext.Provider>
        </DeckEditorContext.Provider>
      </ThemeEditorContext.Provider>
    </OverlayEditorContext.Provider>
  );
}

// ─── Hooks ──────────────────────────────────────────────────────────

export function useAssetEditor(): AssetEditorContextValue {
  const overlay = useOverlayEditor();
  const theme = useThemeEditor();
  const deck = useDeckEditor();
  const stage = useStageEditor();
  return { overlay, theme, deck, stage };
}

export function useOverlayEditor(): OverlayEditorValue {
  const ctx = useContext(OverlayEditorContext);
  if (!ctx) throw new Error('useOverlayEditor must be used within AssetEditorProvider');
  return ctx;
}

export function useThemeEditor(): ThemeEditorValue {
  const ctx = useContext(ThemeEditorContext);
  if (!ctx) throw new Error('useThemeEditor must be used within AssetEditorProvider');
  return ctx;
}

export function useDeckEditor(): DeckEditorValue {
  const ctx = useContext(DeckEditorContext);
  if (!ctx) throw new Error('useDeckEditor must be used within AssetEditorProvider');
  return ctx;
}

export function useStageEditor(): StageEditorValue {
  const ctx = useContext(StageEditorContext);
  if (!ctx) throw new Error('useStageEditor must be used within AssetEditorProvider');
  return ctx;
}

