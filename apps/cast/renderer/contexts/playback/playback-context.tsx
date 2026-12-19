import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { useProjectContent } from '../use-project-content';
import { useObservabilityPort } from '../observability-port';
import { useAudioPlayback } from './use-audio-playback';
import { useLayerPlayback } from './use-layer-playback';
import { useVideoPlayback } from './use-video-playback';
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
  const { currentOutputItemRef, outputArmVersion, clearOutputItem } = useNavigation();
  const { mediaAssets, mediaAssetsById, overlaysById } = useProjectContent();

  const {
    layers, mediaLayer, overlayLayer, layerActions,
    contentLayerVisible, mediaLayerAsset, videoLayerAsset, activeOverlays, activeOverlayPlayback,
    setVideoLayerAssetId,
  } = useLayerPlayback({ setStatusText, record, currentOutputItemRef, outputArmVersion, clearOutputItem, mediaAssetsById, overlaysById });

  const audio = useAudioPlayback({ mediaAssets, setStatusText });
  const { video, videoLayerPlayback } = useVideoPlayback({
    mediaAssets, videoLayerAsset, videoLayerAssetId: mediaLayer.videoLayerAssetId, setVideoLayerAssetId, setStatusText,
  });

  // ── Stage selection ──

  const [currentStageId, setCurrentStageId] = useState<Id | null>(null);

  const stage = useMemo<StageValue>(() => ({
    currentStageId,
    setCurrentStageId,
  }), [currentStageId]);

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

  const playbackCommands = useMemo<PlaybackCommandPort>(() => ({
    activateOverlay: overlayLayer.activateOverlay,
    clearOverlay: overlayLayer.clearOverlay,
    clearAllOverlays: overlayLayer.clearAllOverlays,
    setMediaLayerAsset: mediaLayer.setMediaLayerAsset,
    armVideo: video.armVideo,
    clearVideo: video.clearVideo,
    armAudio: audio.armAudio,
    clearAudio: audio.clearAudio,
    setCurrentStageId: stage.setCurrentStageId,
    clearLayer: layerActions.clearLayer,
    clearAllLayers: layerActions.clearAllLayers,
  }), [
    audio.armAudio,
    audio.clearAudio,
    layerActions.clearAllLayers,
    layerActions.clearLayer,
    mediaLayer.setMediaLayerAsset,
    overlayLayer.activateOverlay,
    overlayLayer.clearAllOverlays,
    overlayLayer.clearOverlay,
    stage.setCurrentStageId,
    video.armVideo,
    video.clearVideo,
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
