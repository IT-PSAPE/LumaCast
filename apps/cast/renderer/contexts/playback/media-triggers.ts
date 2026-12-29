import type { Id } from '@lumacast/kernel';
import { isMediaResuming } from '@lumacast/playback';
import { dispatchAutomationTriggerEvent } from '../../utils/automation-events';

/** Starting further in than this is carrying on, not starting. */
const START_WITHIN_SECONDS = 1;

/**
 * Says when a video or audio element starts from the top and when it plays to its end. `assetId` is read at that moment,
 * and is null when the element only shows what a host plays or has yet to go back to where it was.
 */
export function watchMediaTriggers(element: HTMLMediaElement, assetId: () => Id | null): () => void {
  // Browsers also say `playing` after a pause, a seek, a stall and each round of a loop.
  let atTop = true;
  function fire(triggerType: 'media.started' | 'media.ended') {
    const sourceId = assetId();
    if (sourceId) dispatchAutomationTriggerEvent({ triggerType, sourceId });
  }
  function handlePlaying() {
    const started = atTop && element.currentTime < START_WITHIN_SECONDS;
    atTop = false;
    if (started) fire('media.started');
  }
  function handleEnded() {
    atTop = true;
    fire('media.ended');
  }
  function handleEmptied() { if (!isMediaResuming(element)) atTop = true; }

  element.addEventListener('playing', handlePlaying);
  element.addEventListener('ended', handleEnded);
  element.addEventListener('emptied', handleEmptied);
  // It may have begun before anybody was listening.
  if (!element.paused && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) handlePlaying();
  return () => {
    element.removeEventListener('playing', handlePlaying);
    element.removeEventListener('ended', handleEnded);
    element.removeEventListener('emptied', handleEmptied);
  };
}
