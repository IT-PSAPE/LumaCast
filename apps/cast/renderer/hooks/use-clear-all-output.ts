import { useCallback } from 'react';
import { useAudio, usePresentationLayers } from '../contexts/playback/playback-context';
import { dispatchAutomationTriggerEvent } from '../utils/automation-events';

/**
 * The operator "clear all" action: stops audio, clears every layer (black
 * output) and signals "no slide live" so slide-scoped automation runs are swept.
 * Shared by the program panel button, the Clear All Layers shortcut and the
 * Playback menu item so all three behave identically. (The layer.clearAll
 * *cue* calls clearAllLayers directly and must not sweep.)
 */
export function useClearAllOutput(): () => void {
  const audio = useAudio();
  const { clearAllLayers } = usePresentationLayers();
  const { clearAudio } = audio;

  return useCallback(() => {
    clearAudio();
    clearAllLayers();
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null });
  }, [clearAudio, clearAllLayers]);
}
