import { useCallback } from 'react';
import { useAudio, usePresentationLayers } from '../contexts/playback/playback-context';
import { admitLive } from '../contexts/session/session-store';
import { dispatchAutomationTriggerEvent } from '../utils/automation-events';

/**
 * The operator "clear all" action: stops audio, clears every layer (black
 * output) and signals "no slide live" so slide-scoped automation runs are swept.
 * Shared by the program panel button, the Clear All Layers shortcut and the
 * Playback menu item so all three behave identically. (The layer.clearAll
 * *cue* calls clearAllLayers directly and must not sweep.)
 * One intent for the whole action, so a session host runs all of it or none.
 */
export function useClearAllOutput(): () => void {
  const audio = useAudio();
  const { clearAllLayers } = usePresentationLayers();
  const { clearAudio } = audio;

  return useCallback(() => {
    if (!admitLive({ type: 'layer.clearAll' })) return;
    clearAudio();
    clearAllLayers();
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null });
  }, [clearAudio, clearAllLayers]);
}
