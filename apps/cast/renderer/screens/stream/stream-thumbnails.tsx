import { SceneThumbnail, SourceThumbnail, useWorkbenchContext } from '@lumacast/stream-studio';

/** A scene's live picture, drawn from the studio's runtime project. */
export function StreamSceneThumbnail({ sceneId }: { sceneId: string }) {
  const { runtime } = useWorkbenchContext();
  const scene = runtime.runtimeDraftProject.scenes.find((candidate) => candidate.id === sceneId);
  if (!scene) return <span className="block size-full bg-black" aria-hidden="true" />;
  return <SceneThumbnail
    project={runtime.runtimeDraftProject}
    scene={scene}
    videoElements={runtime.videoElements}
    imageElements={runtime.imageElements}
    onVisibilityChange={runtime.onThumbnailVisibilityChange}
  />;
}

/** A source's picture, drawn as it sits in `sceneId`. */
export function StreamSourceThumbnail({ sceneId, sourceId }: { sceneId: string; sourceId: string }) {
  const { runtime } = useWorkbenchContext();
  return <SourceThumbnail
    project={runtime.runtimeDraftProject}
    sceneId={sceneId}
    sourceId={sourceId}
    videoElements={runtime.videoElements}
    imageElements={runtime.imageElements}
    onVisibilityChange={runtime.onThumbnailVisibilityChange}
  />;
}
