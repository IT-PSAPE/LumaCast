import { createContext, useContext } from 'react';
import type { ResolvedMediaState, SceneSurface } from '@lumacast/composition';

interface SceneVideoResources {
  surface: SceneSurface;
  getVideo: (location: string | null, src: string) => ResolvedMediaState | undefined;
}

/** Supplies videos owned outside the drawing tree. Null addresses the slide background. */
export const SceneVideoResourcesContext = createContext<SceneVideoResources | null>(null);

export function useSceneVideoResource(surface: SceneSurface, location: string | null, src: string | null) {
  const resources = useContext(SceneVideoResourcesContext);
  if (!src || resources?.surface !== surface) return undefined;
  return resources.getVideo(location, src);
}

/** Whether an app wants every video painted below it silent, whatever its author chose. */
export const SceneVideoSilenceContext = createContext(false);

export const useSceneVideoSilenced = (): boolean => useContext(SceneVideoSilenceContext);
