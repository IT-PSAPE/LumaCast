import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StackSimple } from '@phosphor-icons/react';
import { AudioMeter, type MeterZone } from '@lumacast/ui';
import { loudestSide, type StereoLevel } from '../audio/audio-meter-model';
import type { MeterLevels } from '../audio/meter-levels';
import type { StreamProject, StreamScene } from '@lumacast/stream-model';
import { getVisibleSourceIdsForScenes } from '@lumacast/stream-model';
import { CanvasComposition } from '../canvas/canvas-composition';
import './scene-thumbnail.css';

const SCENE_AUDIO_ZONES: MeterZone[] = [
  { from: 0, tone: 'success' },
  { from: 0.65, tone: 'warning' },
  { from: 0.9, tone: 'error' },
];

export interface SceneThumbnailProps {
  project: StreamProject;
  /** The runtime scene used to draw this logical scene's current composition. */
  scene: StreamScene;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  /** Optional audio activity overlay, keyed by stable source ID. */
  meterLevels?: MeterLevels;
  /** Reports when this scene's thumbnail needs live capture resources. */
  onVisibilityChange?: (sceneId: string, visible: boolean) => void;
}

/** Root-sum-square gives one scene-level activity indication from each source's louder side. */
export function aggregateSceneAudioLevel(project: StreamProject, scene: StreamScene, meterLevels: Record<string, StereoLevel>): number {
  return aggregateVisibleSourceLevels(getVisibleSourceIdsForScenes(project.scenes, [scene.id]), meterLevels);
}

function aggregateVisibleSourceLevels(visibleSourceIds: ReadonlySet<string>, meterLevels: Record<string, StereoLevel>): number {
  let power = 0;
  for (const sourceId of visibleSourceIds) {
    power += loudestSide(meterLevels[sourceId]) ** 2;
  }
  return Math.min(1, Math.sqrt(power));
}

function SceneAudioMeter({ project, scene, meterLevels }: { project: StreamProject; scene: StreamScene; meterLevels: MeterLevels }) {
  const visibleSourceIds = useMemo(() => getVisibleSourceIdsForScenes(project.scenes, [scene.id]), [project.scenes, scene.id]);
  const level = useSyncExternalStore(meterLevels.subscribe, () => aggregateVisibleSourceLevels(visibleSourceIds, meterLevels.get()));
  return (
    <div className="scene-thumbnail-meter">
      <AudioMeter
        value={level}
        min={0}
        max={1}
        zones={SCENE_AUDIO_ZONES}
        fill="banded"
        orientation="vertical"
        size="sm"
        label={`${scene.name} audio activity`}
      />
    </div>
  );
}

export function SceneThumbnail({ project, scene, videoElements, imageElements, meterLevels, onVisibilityChange }: SceneThumbnailProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const visibilityCallbackRef = useRef(onVisibilityChange);
  visibilityCallbackRef.current = onVisibilityChange;
  const [renderEnabled, setRenderEnabled] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Reports only changes, so each thumbnail adds one and takes one away however many show the same scene.
    let lastVisible = false;
    const reportVisibility = (visible: boolean) => {
      setRenderEnabled(visible);
      if (lastVisible === visible) return;
      lastVisible = visible;
      visibilityCallbackRef.current?.(scene.id, visible);
    };
    if (typeof IntersectionObserver === 'undefined') {
      reportVisibility(true);
      return () => reportVisibility(false);
    }
    const observer = new IntersectionObserver(([entry]) => {
      reportVisibility(entry?.isIntersecting ?? false);
    }, { rootMargin: '96px 0px' });
    observer.observe(container);
    return () => {
      observer.disconnect();
      reportVisibility(false);
    };
  }, [scene.id]);

  return (
    <div ref={containerRef} className="scene-thumbnail">
      <div className="scene-thumbnail-visual" aria-hidden="true">
        {renderEnabled ? (
          <div className="scene-thumbnail-canvas">
            <CanvasComposition
              project={project}
              scene={scene}
              videoElements={videoElements}
              imageElements={imageElements}
              renderScale={0.2}
              maxFrameRate={10}
              renderEnabled
            />
          </div>
        ) : scene.sources.length === 0 ? (
          <span className="scene-thumbnail-empty">Empty</span>
        ) : (
          <span className="scene-thumbnail-pending"><StackSimple className="size-icon-md" /><span>Preview</span></span>
        )}
        {renderEnabled && scene.sources.length === 0 && <span className="scene-thumbnail-empty">Empty</span>}
      </div>
      {meterLevels && <SceneAudioMeter project={project} scene={scene} meterLevels={meterLevels} />}
    </div>
  );
}
