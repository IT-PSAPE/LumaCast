import { useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import type { SessionLiveIntent, SessionLiveState, StageMessage } from '@lumacast/protocol';
import { dispatchAutomationTriggerEvent } from '../../utils/automation-events';
import { PERFORMED, performRefused, useLivePort, type LivePort } from '../session/live-ports';
import type { AudioValue, HostTransportControls, LayersValue, StageValue, VideoValue } from './playback-types';

interface PlaybackLivePortInput {
  /** The ungated originals. */
  layers: LayersValue;
  audio: Pick<AudioValue, 'armAudio' | 'clearAudio' | 'play' | 'pause' | 'seekTo' | 'setVolume'>;
  video: Pick<VideoValue, 'armVideo' | 'clearVideo' | 'play' | 'pause' | 'seekTo' | 'setVolume'>;
  audioHost: HostTransportControls;
  videoHost: HostTransportControls;
  stage: StageValue & { applyMessage: (message: StageMessage | null) => void };
  readLayers: () => Partial<SessionLiveState>;
  applyLayers: (state: SessionLiveState) => void;
  mediaAssetsById: ReadonlyMap<Id, MediaAsset>;
  overlaysById: ReadonlyMap<Id, Overlay>;
}

const MISSING_MEDIA = performRefused('That media is no longer in the project');
const MISSING_OVERLAY = performRefused('That overlay is no longer in the project');

/** Layers, both transports and the stage, as the session bridge sees them. */
export function usePlaybackLivePort({
  layers, audio, video, audioHost, videoHost, stage, readLayers, applyLayers, mediaAssetsById, overlaysById,
}: PlaybackLivePortInput): void {
  const { armAudio, clearAudio, play: playAudio, pause: pauseAudio, seekTo: seekAudio, setVolume: setAudioVolume } = audio;
  const { armVideo, clearVideo, play: playVideo, pause: pauseVideo, seekTo: seekVideo, setVolume: setVideoVolume } = video;
  const { currentStageId, setCurrentStageId, message, sendMessage, clearMessage, applyMessage } = stage;
  const {
    setMediaLayerAsset, activateOverlay, clearOverlay, setOverlayMode, showContentLayer, clearLayer, clearAllOverlays, clearAllLayers,
  } = layers;

  const port = useMemo<LivePort>(() => {
    const transports = {
      audio: { arm: armAudio, clear: clearAudio, play: playAudio, pause: pauseAudio, seek: seekAudio, setVolume: setAudioVolume, host: audioHost },
      video: { arm: armVideo, clear: clearVideo, play: playVideo, pause: pauseVideo, seek: seekVideo, setVolume: setVideoVolume, host: videoHost },
    };
    // What the operator's Clear buttons do: automations bound to the slide end with it.
    const signalNoSlide = () => dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null });

    function perform(intent: SessionLiveIntent) {
      switch (intent.type) {
        case 'layer.clear':
          clearLayer(intent.layer);
          if (intent.layer === 'content') signalNoSlide();
          return PERFORMED;
        case 'layer.clearAll':
          clearAudio();
          clearAllLayers();
          signalNoSlide();
          return PERFORMED;
        case 'layer.showContent': showContentLayer(); return PERFORMED;
        case 'media.set':
          if (!mediaAssetsById.has(intent.assetId)) return MISSING_MEDIA;
          setMediaLayerAsset(intent.assetId);
          return PERFORMED;
        case 'overlay.activate':
          if (!overlaysById.has(intent.overlayId)) return MISSING_OVERLAY;
          activateOverlay(intent.overlayId);
          return PERFORMED;
        case 'overlay.clear': clearOverlay(intent.overlayId); return PERFORMED;
        case 'overlay.clearAll': clearAllOverlays(); return PERFORMED;
        case 'overlay.setMode': setOverlayMode(intent.mode); return PERFORMED;
        case 'stage.set': setCurrentStageId(intent.stageId); return PERFORMED;
        case 'stage.message': sendMessage(intent.text, intent.seconds); return PERFORMED;
        case 'stage.clearMessage': clearMessage(); return PERFORMED;
        case 'transport.arm':
          if (mediaAssetsById.get(intent.assetId)?.type !== intent.transport) return MISSING_MEDIA;
          transports[intent.transport].arm(intent.assetId);
          return PERFORMED;
        case 'transport.clear': transports[intent.transport].clear(); return PERFORMED;
        case 'transport.setPlaying':
          if (intent.playing) transports[intent.transport].play();
          else transports[intent.transport].pause();
          return PERFORMED;
        case 'transport.seek': transports[intent.transport].seek(intent.seconds); return PERFORMED;
        case 'transport.setLoop': transports[intent.transport].host.setLoop(intent.loop); return PERFORMED;
        case 'transport.setMuted': transports[intent.transport].host.setMuted(intent.muted); return PERFORMED;
        case 'transport.setVolume': transports[intent.transport].setVolume(intent.volume); return PERFORMED;
        default: return undefined;
      }
    }

    return {
      read: () => ({ ...readLayers(), stageId: currentStageId, stageMessage: message, audio: audioHost.read(), video: videoHost.read() }),
      apply(state, toLocal) {
        applyLayers({
          ...state,
          overlays: state.overlays.map((entry) => ({
            ...entry,
            startedAt: toLocal(entry.startedAt),
            exitStartedAt: entry.exitStartedAt === null ? null : toLocal(entry.exitStartedAt),
            autoClearAt: entry.autoClearAt === null ? null : toLocal(entry.autoClearAt),
          })),
        });
        setCurrentStageId(state.stageId);
        applyMessage(state.stageMessage && {
          ...state.stageMessage,
          sentAtMs: toLocal(state.stageMessage.sentAtMs),
          clearAtMs: state.stageMessage.clearAtMs === null ? null : toLocal(state.stageMessage.clearAtMs),
        });
        audioHost.apply({ ...state.audio, sampledAtMs: toLocal(state.audio.sampledAtMs) });
        videoHost.apply({ ...state.video, sampledAtMs: toLocal(state.video.sampledAtMs) });
      },
      perform,
    };
  }, [
    activateOverlay, applyLayers, applyMessage, armAudio, armVideo, audioHost, clearAllLayers, clearAllOverlays, clearAudio, clearLayer,
    clearMessage, clearOverlay, clearVideo, currentStageId, mediaAssetsById, message, sendMessage, overlaysById, pauseAudio, pauseVideo, playAudio, playVideo, readLayers, seekAudio, seekVideo, setAudioVolume,
    setCurrentStageId, setMediaLayerAsset, setOverlayMode, setVideoVolume, showContentLayer, videoHost,
  ]);
  useLivePort('playback', port);
}
