import { useMemo } from 'react';
import { flattenSourceLeaves, type StreamProject, type StreamScene } from '@lumacast/stream-model';
import { getOriginSourceId } from '../source/source-runtime';
import { SceneThumbnail } from '../docks/scene-thumbnail';

export interface SourceThumbnailProps {
  /** The runtime project the scene thumbnails draw from. */
  project: StreamProject;
  /** A scene that holds the source. */
  sceneId: string;
  sourceId: string;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onVisibilityChange?: (sceneId: string, visible: boolean) => void;
}

/** A source alone, drawn as it sits in its scene. Shares the scene thumbnail's lazy capture and rendering. */
export function SourceThumbnail({ project, sceneId, sourceId, videoElements, imageElements, onVisibilityChange }: SourceThumbnailProps) {
  const scene = useMemo<StreamScene | null>(() => {
    const owner = project.scenes.find((candidate) => candidate.id === sceneId);
    const leaf = owner && flattenSourceLeaves(owner.sources).find((source) => source.id === sourceId || getOriginSourceId(source) === sourceId);
    return owner && leaf ? { ...owner, sources: [leaf] } : null;
  }, [project.scenes, sceneId, sourceId]);
  if (!scene) return <span className="block size-full bg-black" aria-hidden="true" />;
  return <SceneThumbnail project={project} scene={scene} videoElements={videoElements} imageElements={imageElements} onVisibilityChange={onVisibilityChange} />;
}
