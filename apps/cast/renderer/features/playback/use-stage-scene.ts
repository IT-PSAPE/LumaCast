import { useMemo } from 'react';
import { slideElementsText } from '@lumacast/composition';
import { useSlides } from '../../contexts/slide-context';
import { buildRenderScene } from '../../rendering/build-render-scene';
import type { BindingValue } from '@lumacast/composition';
import type { RenderScene } from '@lumacast/composition';
import { useStagePlayback } from '../../contexts/playback/playback-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { useShownTimerReadings } from '../../contexts/timers/use-shown-timer-readings';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { useProgramSlideBinding } from '../../contexts/canvas/scene-contexts';

// Resolves the RenderScene for the operator-selected stage layout. Returns an
// empty scene when no stage is active so consumers can always render without
// conditional logic.
export function useStageScene(): RenderScene {
  const { currentStageId } = useStagePlayback();
  const { stagesById } = useProjectContent();
  const mediaProxyBySource = useMediaProxyMap();

  return useMemo(() => {
    const stage = currentStageId ? stagesById.get(currentStageId) ?? null : null;
    return buildRenderScene(
      stage ? { id: stage.id, width: stage.width, height: stage.height, background: stage.background ?? null } : null,
      stage?.elements ?? [],
      { proxyMediaBySource: mediaProxyBySource },
    );
  }, [currentStageId, mediaProxyBySource, stagesById]);
}

export function useStageBindingValue(scene: RenderScene): BindingValue {
  const live = useLiveBindingValue(scene);
  const { message } = useStagePlayback();
  const stageMessage = message?.text ?? '';
  return useMemo(() => ({ ...live, stageMessage }), [live, stageMessage]);
}

function useSceneTimerReadings(scene: RenderScene) {
  return useShownTimerReadings(useMemo(() => scene.nodes.map((node) => node.element), [scene]));
}

/** What the text in `scene` is bound to. A stage message is for the stage only, so it is never up here. Preview and Stage continue to follow the live, draft-projected slides. */
export function useLiveBindingValue(scene: RenderScene): BindingValue {
  const { liveSlide, liveElements, nextLiveSlide, nextLiveElements } = useSlides();
  const readings = useSceneTimerReadings(scene);

  return useMemo(() => ({
    currentSlideText: liveSlide ? slideElementsText(liveElements) : null,
    nextSlideText: nextLiveSlide ? slideElementsText(nextLiveElements) : null,
    slideNotes: liveSlide ? liveSlide.notes : null,
    stageMessage: '',
    timerReadings: readings,
  }), [liveElements, liveSlide, nextLiveElements, nextLiveSlide, readings]);
}

export function useProgramBindingValue(scene: RenderScene): BindingValue {
  const slideBinding = useProgramSlideBinding();
  const readings = useSceneTimerReadings(scene);

  return useMemo(() => ({
    ...slideBinding,
    stageMessage: '',
    timerReadings: readings,
  }), [slideBinding, readings]);
}
