import { useEffect, useMemo, useRef } from 'react';
import { cueIdsInSteps, type Automation, type Cue, type TriggerBinding } from '@lumacast/automation';
import { warmVideoSource } from '@lumacast/canvas';
import type { MediaAsset } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { useExpectedMediaStore } from '../../contexts/expected-media-store';
import { useNavigation } from '../../contexts/navigation-context';
import { usePresentationRenderLayer } from '../../contexts/playback/playback-context';
import { useSlides } from '../../contexts/slide-context';
import { useProjectContent } from '../../contexts/use-project-content';

const NEXT_TRIGGERS = new Set(['slide.take', 'slide.activate', 'item.live']);

/** The first image or video that taking one of these slides or items would put on Program, nearest first. */
export function findAutomatedMedia({ sourceIds, triggerBindings, automationsById, cuesById }: {
  sourceIds: ReadonlyArray<Id | null | undefined>;
  triggerBindings: readonly TriggerBinding[];
  automationsById: ReadonlyMap<Id, Automation>;
  cuesById: ReadonlyMap<Id, Cue>;
}): Id | null {
  for (const sourceId of sourceIds) {
    if (!sourceId) continue;
    for (const binding of triggerBindings) {
      if (!binding.enabled || binding.sourceId !== sourceId || !NEXT_TRIGGERS.has(binding.triggerType)) continue;
      const cueIds = binding.targetType === 'cue' ? [binding.targetId] : cueIdsInSteps(automationsById.get(binding.targetId)?.steps ?? []);
      const media = cueIds.map((id) => cuesById.get(id)).find((cue) => cue?.kind === 'video.arm' || cue?.kind === 'mediaLayer.set');
      if (media) return (media.payload as { assetId: Id }).assetId;
    }
  }
  return null;
}

/**
 * Finds the one image or video to have ready before it is put on: the one the pointer rests on in the media bin, or else
 * what an automation of the next slide puts on. Never more than one, as a video holds tens of megabytes. Loads a video
 * itself, and returns an image for the caller to keep among the other standby pictures.
 */
export function useMediaStandby(): string | null {
  const pointedAtId = useExpectedMediaStore((state) => state.pointedAtId);
  const { currentItemRef, currentOutputItemRef } = useNavigation();
  const { currentSlide, liveSlide, nextLiveSlide } = useSlides();
  const { mediaLayerAsset, videoLayerAsset } = usePresentationRenderLayer();
  const { mediaAssetsById, triggerBindings, automationsById, cuesById } = useProjectContent();
  const selectedSlideId = currentSlide?.id === liveSlide?.id ? null : currentSlide?.id;
  const selectedItemId = currentItemRef?.id === currentOutputItemRef?.id ? null : currentItemRef?.id;
  const automatedId = useMemo(
    () => findAutomatedMedia({ sourceIds: [selectedSlideId, selectedItemId, nextLiveSlide?.id], triggerBindings, automationsById, cuesById }),
    [automationsById, cuesById, nextLiveSlide?.id, selectedItemId, selectedSlideId, triggerBindings],
  );
  const expectedId = pointedAtId ?? automatedId;
  const expected: MediaAsset | undefined = expectedId ? mediaAssetsById.get(expectedId) : undefined;

  const video = expected?.type === 'video' ? expected.src : null;
  const liveVideoRef = useRef(videoLayerAsset?.src);
  liveVideoRef.current = videoLayerAsset?.src;
  useEffect(() => {
    // Preparing a video rewinds it, so never one that is playing. One that goes live while it is held stays held.
    if (!video || video === liveVideoRef.current) return undefined;
    const handle = warmVideoSource(video);
    return () => handle.release();
  }, [video]);

  return expected?.type === 'image' && expected.id !== mediaLayerAsset?.id ? expected.src : null;
}
