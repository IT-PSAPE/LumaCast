import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import type { SessionTransportState, StageMessage } from '@lumacast/protocol';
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

export interface MediaTransportValue {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  loopEnabled: boolean;
  muted: boolean;
  volume: number;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  isPlaybackRunning: () => boolean;
  pause: () => void;
  play: () => void;
  playNext: () => void;
  playPrevious: () => void;
  seekTo: (time: number) => void;
  toggleLoop: () => void;
  toggleMuted: () => void;
  togglePlayback: () => void;
}

/** The ungated half of a transport that a session needs: exact values in, a clock sample out. */
export interface HostTransportControls {
  setLoop: (loop: boolean) => void;
  setMuted: (muted: boolean) => void;
  read: () => SessionTransportState;
  /** Mirrors the host's transport. `sampledAtMs` is already on this machine's clock. */
  apply: (state: SessionTransportState) => void;
}

export interface AudioValue extends MediaTransportValue {
  audioAssets: MediaAsset[];
  currentAudioAsset: MediaAsset | null;
  currentAudioAssetId: Id | null;
  armAudio: (assetId: Id) => void;
  clearAudio: () => void;
  selectAudio: (assetId: Id) => void;
}

export interface VideoValue extends MediaTransportValue {
  /** The file cannot be played. Playing it again reads it again. */
  failed: boolean;
  /** Play intent stays set while the decoder is buffering or catching up with the host. */
  requestedPlay: boolean;
  videoAssets: MediaAsset[];
  currentVideoAsset: MediaAsset | null;
  currentVideoAssetId: Id | null;
  armVideo: (assetId: Id) => void;
  clearVideo: () => void;
}

export interface StageValue {
  currentStageId: Id | null;
  setCurrentStageId: (id: Id | null) => void;
  message: StageMessage | null;
  /** Replaces whatever message is up. `seconds` is how long it stays, null until it is replaced or cleared. */
  sendMessage: (text: string, seconds: number | null) => void;
  clearMessage: () => void;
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
