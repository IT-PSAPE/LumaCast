import { useCallback, useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SessionLiveIntent, SessionTransport } from '@lumacast/protocol';
import { resolveAdjacentAssetAllowingUnset, resolveAdjacentAssetRequiringCurrent } from '@lumacast/playback';
import { useLatest } from '../../hooks/use-latest';
import { admitLive } from '../session/session-store';
import type { AudioValue, LayersValue, MediaTransportValue, StageValue, VideoValue } from './playback-types';

// What operators call. Each action asks `admitLive` with the exact outcome it
// wants, never "toggle" or "next": the host may already be somewhere else.
// Automations use the ungated originals through `PlaybackCommandPort`.

type LayerCommands = Pick<LayersValue,
  'setMediaLayerAsset' | 'activateOverlay' | 'clearOverlay' | 'setOverlayMode' | 'showContentLayer'
  | 'clearLayer' | 'clearAllOverlays' | 'clearAllLayers'>;

/**
 * Changes identity only with `run`, so a media clock tick never rebuilds what depends on an action.
 * `toIntent` may read anything current. Null means there is nothing to do.
 */
function useGate<Args extends unknown[]>(toIntent: (...args: Args) => SessionLiveIntent | null, run: (...args: Args) => void) {
  const latest = useLatest(toIntent);
  return useCallback((...args: Args) => {
    const intent = latest.current(...args);
    if (intent && admitLive(intent)) run(...args);
  }, [latest, run]);
}

export function useGatedLayerCommands(raw: LayerCommands): LayerCommands {
  const setMediaLayerAsset = useGate((assetId: Id) => ({ type: 'media.set', assetId }), raw.setMediaLayerAsset);
  const activateOverlay = useGate((overlayId: Id) => ({ type: 'overlay.activate', overlayId }), raw.activateOverlay);
  const clearOverlay = useGate((overlayId: Id) => ({ type: 'overlay.clear', overlayId }), raw.clearOverlay);
  const setOverlayMode = useGate((mode) => ({ type: 'overlay.setMode', mode }), raw.setOverlayMode);
  const showContentLayer = useGate(() => ({ type: 'layer.showContent' }), raw.showContentLayer);
  const clearLayer = useGate((layer) => ({ type: 'layer.clear', layer }), raw.clearLayer);
  const clearAllOverlays = useGate(() => ({ type: 'overlay.clearAll' }), raw.clearAllOverlays);
  const clearAllLayers = useGate(() => ({ type: 'layer.clearAll' }), raw.clearAllLayers);
  return useMemo(() => ({
    setMediaLayerAsset, activateOverlay, clearOverlay, setOverlayMode, showContentLayer, clearLayer, clearAllOverlays, clearAllLayers,
  }), [activateOverlay, clearAllLayers, clearAllOverlays, clearLayer, clearOverlay, setMediaLayerAsset, setOverlayMode, showContentLayer]);
}

type TransportCommands = Pick<MediaTransportValue,
  'play' | 'pause' | 'togglePlayback' | 'playNext' | 'playPrevious' | 'seekTo' | 'toggleLoop' | 'toggleMuted' | 'setVolume'>;

interface TransportTarget {
  /** What Play/Pause would flip. A video that is still loading is already "requested". */
  requestedPlay: boolean;
  adjacentId: (direction: 1 | -1) => Id | null;
}

function useGatedTransport(transport: SessionTransport, value: MediaTransportValue, target: TransportTarget): TransportCommands {
  const setPlaying = (playing: boolean): SessionLiveIntent => ({ type: 'transport.setPlaying', transport, playing });
  const step = (direction: 1 | -1): SessionLiveIntent | null => {
    const assetId = target.adjacentId(direction);
    return assetId ? { type: 'transport.arm', transport, assetId } : null;
  };
  const play = useGate(() => setPlaying(true), value.play);
  const pause = useGate(() => setPlaying(false), value.pause);
  const togglePlayback = useGate(() => setPlaying(!target.requestedPlay), value.togglePlayback);
  const playNext = useGate(() => step(1), value.playNext);
  const playPrevious = useGate(() => step(-1), value.playPrevious);
  const seekTo = useGate((time: number) => ({ type: 'transport.seek', transport, seconds: Number.isFinite(time) ? Math.max(0, time) : 0 }), value.seekTo);
  const toggleLoop = useGate(() => ({ type: 'transport.setLoop', transport, loop: !value.loopEnabled }), value.toggleLoop);
  const toggleMuted = useGate(() => ({ type: 'transport.setMuted', transport, muted: !value.muted }), value.toggleMuted);
  const setVolume = useGate((volume: number) => (
    Number.isFinite(volume) ? { type: 'transport.setVolume', transport, volume: Math.max(0, Math.min(1, volume)) } : null
  ), value.setVolume);
  return useMemo(() => ({
    play, pause, togglePlayback, playNext, playPrevious, seekTo, toggleLoop, toggleMuted, setVolume,
  }), [pause, play, playNext, playPrevious, seekTo, setVolume, toggleLoop, toggleMuted, togglePlayback]);
}

export function useGatedAudio(audio: AudioValue): AudioValue {
  const transport = useGatedTransport('audio', audio, {
    requestedPlay: audio.isPlaying,
    adjacentId: (direction) => resolveAdjacentAssetRequiringCurrent(audio.audioAssets, audio.currentAudioAssetId, direction)?.id ?? null,
  });
  const arm = (assetId: Id): SessionLiveIntent => ({ type: 'transport.arm', transport: 'audio', assetId });
  const armAudio = useGate(arm, audio.armAudio);
  const selectAudio = useGate(arm, audio.selectAudio);
  const clearAudio = useGate(() => ({ type: 'transport.clear', transport: 'audio' }), audio.clearAudio);
  return useMemo(() => ({ ...audio, ...transport, armAudio, selectAudio, clearAudio }), [armAudio, audio, clearAudio, selectAudio, transport]);
}

export function useGatedVideo(video: VideoValue, videoLayerAssetId: Id | null): VideoValue {
  const transport = useGatedTransport('video', video, {
    requestedPlay: video.requestedPlay,
    adjacentId: (direction) => resolveAdjacentAssetAllowingUnset(video.videoAssets, videoLayerAssetId, direction)?.id ?? null,
  });
  const armVideo = useGate((assetId: Id) => ({ type: 'transport.arm', transport: 'video', assetId }), video.armVideo);
  const clearVideo = useGate(() => ({ type: 'transport.clear', transport: 'video' }), video.clearVideo);
  return useMemo(() => ({ ...video, ...transport, armVideo, clearVideo }), [armVideo, clearVideo, transport, video]);
}

export function useGatedStage(stage: StageValue): StageValue {
  const { currentStageId, message } = stage;
  const setCurrentStageId = useGate((stageId) => ({ type: 'stage.set', stageId }), stage.setCurrentStageId);
  const sendMessage = useGate((text, seconds) => ({ type: 'stage.message', text, seconds }), stage.sendMessage);
  const clearMessage = useGate(() => ({ type: 'stage.clearMessage' }), stage.clearMessage);
  return useMemo(() => ({ currentStageId, setCurrentStageId, message, sendMessage, clearMessage }), [clearMessage, currentStageId, message, sendMessage, setCurrentStageId]);
}
