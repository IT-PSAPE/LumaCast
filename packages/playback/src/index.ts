export {
  activateOverlayPlayback,
  advanceOverlayPlayback,
  clearAllOverlayPlayback,
  clearOverlayPlayback,
  collapseOverlayPlaybackToSingle,
  getNextOverlayPlaybackDelay,
  getOverlayRenderLayers,
  isWaitingToStart,
  MAX_OVERLAY_WAIT_MS,
  normalizeOverlayAnimation,
  startWaitingOverlay,
  type ActiveOverlayEntry,
  type OverlayPlaybackMode,
  type OverlayPlaybackState,
  type OverlayRenderLayer,
  type OverlayAnimationInput,
  type OverlayPlaybackInput,
} from './overlay-playback.js';

export {
  resolveAdjacentAssetAllowingUnset,
  resolveAdjacentAssetRequiringCurrent,
} from './playlist-navigation.js';

export {
  resolveLayerClearPlan,
  resolveMediaLayerTarget,
  type LayerClearPlan,
  type MediaLayerTarget,
  type PresentationLayerKey,
} from './layer-transitions.js';

export {
  planStandbyMedia,
  resolveMediaResidencyPlan,
  type MediaResidencyPlan,
  type MediaResidencyPlanEntry,
  type MediaResidencyPredictionInput,
  type MediaResidencySlide,
  type MediaResidencyStage,
  type MediaResidencyTier,
} from './media-residency.js';

export {
  decideMediaActivation,
  type MediaActivationDecision,
  type MediaActivationInput,
} from './media-activation.js';

export {
  projectMediaClockTime,
  shouldSeekMediaClock,
  type MediaClockProjectionInput,
} from './media-clock.js';

export { createMediaRecovery, findVideoLength, isMediaResuming, type MediaRecovery } from './media-recovery.js';
