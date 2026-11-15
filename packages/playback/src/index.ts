export {
  activateOverlayPlayback,
  advanceOverlayPlayback,
  clearAllOverlayPlayback,
  clearOverlayPlayback,
  collapseOverlayPlaybackToSingle,
  getNextOverlayPlaybackDelay,
  getOverlayRenderLayers,
  normalizeOverlayAnimation,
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
