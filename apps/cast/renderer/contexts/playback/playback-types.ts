import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import type { OverlayPlaybackMode, OverlayPlaybackState, PresentationLayerKey } from '@lumacast/playback';

export type { PresentationLayerKey };

export interface ActiveOverlayLayer {
  overlayId: Id;
  overlay: Overlay;
  name: string;
  startedAt: number;
  stackOrder: number;
}

export interface ActiveOverlayPlayback {
  overlayId: Id;
  overlay: Overlay;
  opacityMultiplier: number;
  name: string;
  state: OverlayPlaybackState;
  startedAt: number;
  remainingAutoClearMs: number | null;
  stackOrder: number;
}

export interface LayersValue {
  mediaLayerAssetId: Id | null;
  videoLayerAssetId: Id | null;
  overlayMode: OverlayPlaybackMode;
  activeOverlays: ActiveOverlayLayer[];
  activeOverlayIds: Id[];
  contentLayerVisible: boolean;
  mediaLayerAsset: MediaAsset | null;
  videoLayerAsset: MediaAsset | null;
  setMediaLayerAsset: (assetId: Id) => void;
  activateOverlay: (overlayId: Id) => void;
  clearOverlay: (overlayId: Id) => void;
  setOverlayMode: (mode: OverlayPlaybackMode) => void;
  showContentLayer: () => void;
  clearLayer: (layer: PresentationLayerKey) => void;
  clearAllOverlays: () => void;
  clearAllLayers: () => void;
}

export interface PresentationMediaLayerValue {
  mediaLayerAssetId: Id | null;
  videoLayerAssetId: Id | null;
  mediaLayerAsset: MediaAsset | null;
  videoLayerAsset: MediaAsset | null;
  setMediaLayerAsset: (assetId: Id) => void;
}

export interface PresentationOverlayLayerValue {
  overlayMode: OverlayPlaybackMode;
  activeOverlays: ActiveOverlayLayer[];
  activeOverlayIds: Id[];
  activateOverlay: (overlayId: Id) => void;
  clearOverlay: (overlayId: Id) => void;
  setOverlayMode: (mode: OverlayPlaybackMode) => void;
  clearAllOverlays: () => void;
}

export interface PresentationRenderLayerValue {
  contentLayerVisible: boolean;
  mediaLayerAsset: MediaAsset | null;
  videoLayerAsset: MediaAsset | null;
  videoLayerPlayback: {
    autoplay: boolean;
    loop: boolean;
    muted: boolean;
    playbackRate: number;
  };
  activeOverlays: ActiveOverlayLayer[];
}

export interface ProgramOverlayPlaybackValue {
  activeOverlays: ActiveOverlayPlayback[];
}

export interface PresentationLayerActionsValue {
  showContentLayer: () => void;
  clearLayer: (layer: PresentationLayerKey) => void;
  clearAllLayers: () => void;
}

export interface AudioValue {
  audioAssets: MediaAsset[];
  currentAudioAsset: MediaAsset | null;
  currentAudioAssetId: Id | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  loopEnabled: boolean;
  muted: boolean;
  volume: number;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  isPlaybackRunning: () => boolean;
  armAudio: (assetId: Id) => void;
  clearAudio: () => void;
  pause: () => void;
  play: () => void;
  playNext: () => void;
  playPrevious: () => void;
  seekTo: (time: number) => void;
  selectAudio: (assetId: Id) => void;
  toggleLoop: () => void;
  toggleMuted: () => void;
  togglePlayback: () => void;
}

export interface VideoValue {
  videoAssets: MediaAsset[];
  currentVideoAsset: MediaAsset | null;
  currentVideoAssetId: Id | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  loopEnabled: boolean;
  muted: boolean;
  volume: number;
  setVolume: (volume: number) => void;
  armVideo: (assetId: Id) => void;
  clearVideo: () => void;
  pause: () => void;
  play: () => void;
  playNext: () => void;
  playPrevious: () => void;
  seekTo: (time: number) => void;
  toggleLoop: () => void;
  toggleMuted: () => void;
  togglePlayback: () => void;
}

export interface StageValue {
  currentStageId: Id | null;
  setCurrentStageId: (id: Id | null) => void;
}

export interface PlaybackCommandPort {
  activateOverlay: (overlayId: Id) => void;
  clearOverlay: (overlayId: Id) => void;
  clearAllOverlays: () => void;
  setMediaLayerAsset: (assetId: Id) => void;
  armVideo: (assetId: Id) => void;
  clearVideo: () => void;
  armAudio: (assetId: Id) => void;
  clearAudio: () => void;
  setCurrentStageId: (id: Id | null) => void;
  clearLayer: (layer: PresentationLayerKey) => void;
  clearAllLayers: () => void;
}

export interface PlaybackContextValue {
  layers: LayersValue;
  audio: AudioValue;
  video: VideoValue;
  stage: StageValue;
}
