import { createContext, useContext, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { RenderScene, SceneSurface } from '@lumacast/composition';

export interface RenderSceneValue {
  editScene: RenderScene;
  showScene: RenderScene;
  liveScene: RenderScene;
  programScene: RenderScene;
  getThumbnailScene: (slideId: Id, surface: SceneSurface) => RenderScene | null;
  commitProgramScene: () => void;
}

// One context per scene so a live-scene tick never re-renders an edit-scene
// consumer; `CanvasScenesContext` keeps the merged value for `useRenderScenes`.
const CanvasScenesContext = createContext<RenderSceneValue | null>(null);
const CanvasEditSceneContext = createContext<RenderScene | null>(null);
const CanvasShowSceneContext = createContext<RenderScene | null>(null);
const CanvasLiveSceneContext = createContext<RenderScene | null>(null);
const CanvasProgramSceneContext = createContext<RenderScene | null>(null);
const CanvasThumbnailSceneContext = createContext<RenderSceneValue['getThumbnailScene'] | null>(null);
const CanvasCommitProgramSceneContext = createContext<RenderSceneValue['commitProgramScene'] | null>(null);

export function SceneContextsProvider({ value, children }: { value: RenderSceneValue; children: ReactNode }) {
  return (
    <CanvasEditSceneContext.Provider value={value.editScene}>
      <CanvasShowSceneContext.Provider value={value.showScene}>
        <CanvasLiveSceneContext.Provider value={value.liveScene}>
          <CanvasProgramSceneContext.Provider value={value.programScene}>
            <CanvasThumbnailSceneContext.Provider value={value.getThumbnailScene}>
              <CanvasCommitProgramSceneContext.Provider value={value.commitProgramScene}>
                <CanvasScenesContext.Provider value={value}>
                  {children}
                </CanvasScenesContext.Provider>
              </CanvasCommitProgramSceneContext.Provider>
            </CanvasThumbnailSceneContext.Provider>
          </CanvasProgramSceneContext.Provider>
        </CanvasLiveSceneContext.Provider>
      </CanvasShowSceneContext.Provider>
    </CanvasEditSceneContext.Provider>
  );
}

function useRequired<T>(ctx: T | null, name: string): T {
  if (!ctx) throw new Error(`${name} must be used within CanvasProvider`);
  return ctx;
}

export function useRenderScenes(): RenderSceneValue {
  return useRequired(useContext(CanvasScenesContext), 'useRenderScenes');
}
export function useEditScene(): RenderScene {
  return useRequired(useContext(CanvasEditSceneContext), 'useEditScene');
}
export function useShowScene(): RenderScene {
  return useRequired(useContext(CanvasShowSceneContext), 'useShowScene');
}
export function useLiveScene(): RenderScene {
  return useRequired(useContext(CanvasLiveSceneContext), 'useLiveScene');
}
export function useProgramScene(): RenderScene {
  return useRequired(useContext(CanvasProgramSceneContext), 'useProgramScene');
}
export function useThumbnailScene(): RenderSceneValue['getThumbnailScene'] {
  return useRequired(useContext(CanvasThumbnailSceneContext), 'useThumbnailScene');
}
export function useCommitProgramScene(): RenderSceneValue['commitProgramScene'] {
  return useRequired(useContext(CanvasCommitProgramSceneContext), 'useCommitProgramScene');
}
