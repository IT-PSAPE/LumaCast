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
} from './overlay-playback';

export {
  resolveAdjacentAssetAllowingUnset,
  resolveAdjacentAssetRequiringCurrent,
} from './playlist-navigation';

export {
  resolveLayerClearPlan,
  resolveMediaLayerTarget,
  type LayerClearPlan,
  type MediaLayerTarget,
  type PresentationLayerKey,
} from './layer-transitions';

export {
  resolveMediaResidencyPlan,
  type MediaResidencyPlan,
  type MediaResidencyPlanEntry,
  type MediaResidencyPredictionInput,
  type MediaResidencySlide,
  type MediaResidencyStage,
  type MediaResidencyTier,
} from './media-residency';

export {
  decideMediaActivation,
  type MediaActivationDecision,
  type MediaActivationInput,
} from './media-activation';
