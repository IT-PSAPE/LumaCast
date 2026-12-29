import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { useCast } from '../app-context';
import { useNavigation, useOutputArmVersion } from '../navigation-context';
import { useProjectContent } from '../use-project-content';
import { useObservabilityPort } from '../observability-port';
import { useAudioPlayback } from './use-audio-playback';
import { useLayerPlayback } from './use-layer-playback';
import { useVideoPlayback } from './use-video-playback';
import { useGatedAudio, useGatedLayerCommands, useGatedStage, useGatedVideo } from './gated-playback';
import { usePlaybackLivePort } from './use-playback-live-port';
import { useStageMessage } from './use-stage-message';
import type {
  AudioValue, LayersValue, PlaybackCommandPort, PlaybackContextValue, PresentationLayerActionsValue,
  PresentationMediaLayerValue, PresentationOverlayLayerValue, PresentationRenderLayerValue,
  ProgramOverlayPlaybackValue, StageValue, VideoValue,
} from './playback-types';

export type {
  ActiveOverlayLayer, ActiveOverlayPlayback, PlaybackCommandPort, PresentationLayerKey,
} from './playback-types';

// The provider composes three feature hooks (layers, audio, video) and
// publishes each through its own narrow, memoised context, so a transport tick
// (audio/video currentTime) re-renders only audio/video consumers.

// ─── Constants ──────────────────────────────────────────────────────

const PlaybackContext = createContext<PlaybackContextValue | null>(null);
const PlaybackCommandsContext = createContext<PlaybackCommandPort | null>(null);
const PresentationLayersContext = createContext<LayersValue | null>(null);
const PresentationMediaLayerContext = createContext<PresentationMediaLayerValue | null>(null);
const PresentationOverlayLayerContext = createContext<PresentationOverlayLayerValue | null>(null);
const PresentationRenderLayerContext = createContext<PresentationRenderLayerValue | null>(null);
const ProgramOverlayPlaybackContext = createContext<ProgramOverlayPlaybackValue | null>(null);
const PresentationLayerActionsContext = createContext<PresentationLayerActionsValue | null>(null);
const AudioPlaybackContext = createContext<AudioValue | null>(null);
const VideoPlaybackContext = createContext<VideoValue | null>(null);
const StagePlaybackContext = createContext<StageValue | null>(null);

// ─── Provider ───────────────────────────────────────────────────────

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const { setStatusText } = useCast();
  const { record } = useObservabilityPort();
  const { currentOutputItemRef, clearOutputItem } = useNavigation();
  const outputArmVersion = useOutputArmVersion();
  const { mediaAssets, mediaAssetsById, overlaysById } = useProjectContent();

  // `raw*` pass no session gate. Automations, the host's own runtimes and the session bridge use them.
  const {
    layers: rawLayers, mediaLayer: rawMediaLayer, overlayLayer: rawOverlayLayer,
    contentLayerVisible, mediaLayerAsset, videoLayerAsset, activeOverlays, activeOverlayPlayback,
    setVideoLayerAssetId, readLive, applyLive,
  } = useLayerPlayback({ setStatusText, record, currentOutputItemRef, outputArmVersion, clearOutputItem, mediaAssetsById, overlaysById });

  const rawAudio = useAudioPlayback({ mediaAssets, setStatusText });
  const { video: rawVideo, videoLayerPlayback, host: videoHost } = useVideoPlayback({
    mediaAssets, videoLayerAsset, videoLayerAssetId: rawLayers.videoLayerAssetId, setVideoLayerAssetId, setStatusText,
  });

  // ── Stage selection ──

  const [currentStageId, setCurrentStageId] = useState<Id | null>(null);

  const stageMessage = useStageMessage();
  const rawStage = useMemo(() => ({ currentStageId, setCurrentStageId, ...stageMessage }), [currentStageId, stageMessage]);

  // ── What operators use ──

  const layerCommands = useGatedLayerCommands(rawLayers);
  const layers = useMemo<LayersValue>(() => ({ ...rawLayers, ...layerCommands }), [layerCommands, rawLayers]);
  const mediaLayer = useMemo<PresentationMediaLayerValue>(() => ({
    ...rawMediaLayer, setMediaLayerAsset: layerCommands.setMediaLayerAsset,
  }), [layerCommands, rawMediaLayer]);
  const overlayLayer = useMemo<PresentationOverlayLayerValue>(() => ({
    ...rawOverlayLayer,
    activateOverlay: layerCommands.activateOverlay,
    clearOverlay: layerCommands.clearOverlay,
    setOverlayMode: layerCommands.setOverlayMode,
    clearAllOverlays: layerCommands.clearAllOverlays,
  }), [layerCommands, rawOverlayLayer]);
  const layerActions = useMemo<PresentationLayerActionsValue>(() => ({
    showContentLayer: layerCommands.showContentLayer,
    clearLayer: layerCommands.clearLayer,
    clearAllLayers: layerCommands.clearAllLayers,
  }), [layerCommands]);
  const audio = useGatedAudio(rawAudio);
  const video = useGatedVideo(rawVideo, rawLayers.videoLayerAssetId);
  const stage = useGatedStage(rawStage);

  usePlaybackLivePort({
    layers: rawLayers, audio: rawAudio, video: rawVideo, audioHost: rawAudio.host, videoHost, stage: rawStage,
    readLayers: readLive, applyLayers: applyLive, mediaAssetsById, overlaysById,
  });

  const renderLayer = useMemo<PresentationRenderLayerValue>(() => ({
    contentLayerVisible,
    mediaLayerAsset,
    videoLayerAsset,
    videoLayerPlayback,
    activeOverlays,
  }), [activeOverlays, contentLayerVisible, mediaLayerAsset, videoLayerAsset, videoLayerPlayback]);
  const programOverlayPlayback = useMemo<ProgramOverlayPlaybackValue>(() => ({
    activeOverlays: activeOverlayPlayback,
  }), [activeOverlayPlayback]);

  // ── Authoritative command port ──

  const { activateOverlay, clearOverlay, clearAllOverlays, setMediaLayerAsset, clearLayer, clearAllLayers } = rawLayers;
  const { armAudio, clearAudio } = rawAudio;
  const { armVideo, clearVideo } = rawVideo;
  const playbackCommands = useMemo<PlaybackCommandPort>(() => ({
    activateOverlay, clearOverlay, clearAllOverlays, setMediaLayerAsset, armVideo, clearVideo, armAudio, clearAudio,
    setCurrentStageId, clearLayer, clearAllLayers,
  }), [
    activateOverlay, armAudio, armVideo, clearAllLayers, clearAllOverlays, clearAudio, clearLayer, clearOverlay, clearVideo,
    setMediaLayerAsset,
  ]);

  // ── Combined value ──

  const value = useMemo<PlaybackContextValue>(() => ({ layers, audio, video, stage }), [layers, audio, video, stage]);

  return (
    <PresentationLayersContext.Provider value={layers}>
      <PresentationMediaLayerContext.Provider value={mediaLayer}>
        <PresentationOverlayLayerContext.Provider value={overlayLayer}>
          <PresentationRenderLayerContext.Provider value={renderLayer}>
            <ProgramOverlayPlaybackContext.Provider value={programOverlayPlayback}>
              <PresentationLayerActionsContext.Provider value={layerActions}>
                <AudioPlaybackContext.Provider value={audio}>
                  <VideoPlaybackContext.Provider value={video}>
                    <StagePlaybackContext.Provider value={stage}>
                      <PlaybackCommandsContext.Provider value={playbackCommands}>
                        <PlaybackContext.Provider value={value}>{children}</PlaybackContext.Provider>
                      </PlaybackCommandsContext.Provider>
                    </StagePlaybackContext.Provider>
                  </VideoPlaybackContext.Provider>
                </AudioPlaybackContext.Provider>
              </PresentationLayerActionsContext.Provider>
            </ProgramOverlayPlaybackContext.Provider>
          </PresentationRenderLayerContext.Provider>
        </PresentationOverlayLayerContext.Provider>
      </PresentationMediaLayerContext.Provider>
    </PresentationLayersContext.Provider>
  );
}

// ─── Hooks ──────────────────────────────────────────────────────────

export function usePlayback(): PlaybackContextValue {
  const ctx = useContext(PlaybackContext);
  if (!ctx) throw new Error('usePlayback must be used within PlaybackProvider');
  return ctx;
}

export function usePlaybackCommands(): PlaybackCommandPort {
  const ctx = useContext(PlaybackCommandsContext);
  if (!ctx) throw new Error('usePlaybackCommands must be used within PlaybackProvider');
  return ctx;
}

export function usePresentationLayers(): LayersValue {
  const ctx = useContext(PresentationLayersContext);
  if (!ctx) throw new Error('usePresentationLayers must be used within PlaybackProvider');
  return ctx;
}

export function usePresentationMediaLayer(): PresentationMediaLayerValue {
  const ctx = useContext(PresentationMediaLayerContext);
  if (!ctx) throw new Error('usePresentationMediaLayer must be used within PlaybackProvider');
  return ctx;
}

export function usePresentationOverlayLayer(): PresentationOverlayLayerValue {
  const ctx = useContext(PresentationOverlayLayerContext);
  if (!ctx) throw new Error('usePresentationOverlayLayer must be used within PlaybackProvider');
  return ctx;
}

export function usePresentationRenderLayer(): PresentationRenderLayerValue {
  const ctx = useContext(PresentationRenderLayerContext);
  if (!ctx) throw new Error('usePresentationRenderLayer must be used within PlaybackProvider');
  return ctx;
}

export function useProgramOverlayPlayback(): ProgramOverlayPlaybackValue {
  const ctx = useContext(ProgramOverlayPlaybackContext);
  if (!ctx) throw new Error('useProgramOverlayPlayback must be used within PlaybackProvider');
  return ctx;
}

export function usePresentationLayerActions(): PresentationLayerActionsValue {
  const ctx = useContext(PresentationLayerActionsContext);
  if (!ctx) throw new Error('usePresentationLayerActions must be used within PlaybackProvider');
  return ctx;
}

export function useAudio(): AudioValue {
  const ctx = useContext(AudioPlaybackContext);
  if (!ctx) throw new Error('useAudio must be used within PlaybackProvider');
  return ctx;
}

export function useVideo(): VideoValue {
  const ctx = useContext(VideoPlaybackContext);
  if (!ctx) throw new Error('useVideo must be used within PlaybackProvider');
  return ctx;
}

export function useStagePlayback(): StageValue {
  const ctx = useContext(StagePlaybackContext);
  if (!ctx) throw new Error('useStagePlayback must be used within PlaybackProvider');
  return ctx;
}
