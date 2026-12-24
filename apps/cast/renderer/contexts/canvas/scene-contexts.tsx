import { createContext, useContext, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { BindingValue, RenderScene, SceneSurface } from '@lumacast/composition';

export type SlideBindingValue = Omit<BindingValue, 'timerReadings' | 'stageMessage'>;

export interface RenderSceneValue {
  editScene: RenderScene;
  showScene: RenderScene;
  liveScene: RenderScene;
  programScene: RenderScene;
  programSlideBinding: SlideBindingValue;
  getThumbnailScene: (slideId: Id, surface: SceneSurface) => RenderScene | null;
  commitProgramScene: () => void;
}

// Show, program and thumbnail scenes each get their own context so their consumers skip
// unrelated scene ticks; `CanvasScenesContext` keeps the merged value for `useRenderScenes`.
const CanvasScenesContext = createContext<RenderSceneValue | null>(null);
const CanvasShowSceneContext = createContext<RenderScene | null>(null);
const CanvasProgramSceneContext = createContext<RenderScene | null>(null);
const CanvasProgramSlideBindingContext = createContext<SlideBindingValue | null>(null);
const CanvasThumbnailSceneContext = createContext<RenderSceneValue['getThumbnailScene'] | null>(null);

export function SceneContextsProvider({ value, children }: { value: RenderSceneValue; children: ReactNode }) {
  return (
    <CanvasShowSceneContext.Provider value={value.showScene}>
      <CanvasProgramSceneContext.Provider value={value.programScene}>
        <CanvasProgramSlideBindingContext.Provider value={value.programSlideBinding}>
          <CanvasThumbnailSceneContext.Provider value={value.getThumbnailScene}>
            <CanvasScenesContext.Provider value={value}>
              {children}
            </CanvasScenesContext.Provider>
          </CanvasThumbnailSceneContext.Provider>
        </CanvasProgramSlideBindingContext.Provider>
      </CanvasProgramSceneContext.Provider>
    </CanvasShowSceneContext.Provider>
  );
}

function useRequired<T>(ctx: T | null, name: string): T {
  if (!ctx) throw new Error(`${name} must be used within CanvasProvider`);
  return ctx;
}

export function useRenderScenes(): RenderSceneValue {
  return useRequired(useContext(CanvasScenesContext), 'useRenderScenes');
}
export function useShowScene(): RenderScene {
  return useRequired(useContext(CanvasShowSceneContext), 'useShowScene');
}
export function useProgramScene(): RenderScene {
  return useRequired(useContext(CanvasProgramSceneContext), 'useProgramScene');
}
export function useProgramSlideBinding(): SlideBindingValue {
  return useRequired(useContext(CanvasProgramSlideBindingContext), 'useProgramSlideBinding');
}
export function useThumbnailScene(): RenderSceneValue['getThumbnailScene'] {
  return useRequired(useContext(CanvasThumbnailSceneContext), 'useThumbnailScene');
}
