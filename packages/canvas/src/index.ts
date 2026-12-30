// Public entry point for @lumacast/canvas. The architecture checker fails
// deep imports from outside this package — anything an app-shell consumer
// needs must be re-exported here.

export type {
  EditorWorkbenchMode,
  EditorSourceFrame,
  EditorCreateCapabilities,
  EditorThemeSource,
  ItemEditorSource,
  OverlayEditorSource,
  ThemeEditorSource,
  StageEditorSource,
  InactiveEditorSource,
  ActiveEditorSource,
} from './editor-source';

export type { ImageHandle, ImageCacheEntry, WarmImageHandle, WarmImageOptions, WarmImageTier } from './image-cache';
export {
  areImagesSettled, getImageCacheStats, IMAGE_CACHE_MAX_BYTES, peekImageEntry, retainImage, subscribeImageCacheStats, warmImage, whenImagesSettle,
} from './image-cache';

export type { TextElementFit } from './inline-text-editor-utils';
export { resolveInlineTextAlign, fitTextElementToBody } from './inline-text-editor-utils';

export type { MediaDrawRect } from './resolve-media-cover';
export { resolveMediaFit } from './resolve-media-cover';

export { bindFixedClientRect } from './scene-node-bounds';

export type { DragSession } from './scene-stage-drag-session';
export { createDragSession } from './scene-stage-drag-session';

export type { SelectionBox } from './scene-stage-editor-utils';
export { normalizeRect, mapSnapBoxes, collectMarqueeHits, scaleGroupChildren } from './scene-stage-editor-utils';

export type { SnapBox, TransformSnapResult } from './snap-guides';
export { resolveSnap, resolveTransformSnap } from './snap-guides';

export {
  measureTextLineStackHeight,
  measureTextLineLayoutHeight,
  textLineBleedPadding,
  textOverflowOffset,
} from './text-layout';

export { filterAllowedSelection, useElementSelection } from './use-element-selection';

export { useImageCacheStats } from './use-image-cache-stats';

export { useImageStandby } from './use-image-standby';
export { useKImage } from './use-k-image';

export type { PoolVideo, VideoLayerHandle, VideoPoolStats, WarmVideoHandle } from './use-k-video';
export { subscribeToSkippedVideos, subscribeToVideoPool, getLayerVideoElement, getVideoPoolStats, isLayerVideoBroken, listPoolVideos, retainVideoSource, retryLayerVideo, warmVideoClaim, warmVideoSource, useKVideo } from './use-k-video';
export { buildVideoBackgroundClaimKey, buildVideoNodeClaimKey } from './video-claim-keys';

export { formatTimer, formatClock, useResolvedText } from './use-resolved-text';
export { useFontAvailabilityEpoch } from './use-font-availability-epoch';

export { useSceneStageDraftBuffer } from './use-scene-stage-draft-buffer';

export type { SceneStageElementsPort } from './use-scene-stage-editor';
export { useSceneStageEditor } from './use-scene-stage-editor';

export { useSceneStageMarquee } from './use-scene-stage-marquee';

export { useSceneStageShift } from './use-scene-stage-shift';

export type { SceneViewportTransform } from './use-scene-stage-viewport';
export { mapViewportPointToScene, useSceneStageViewport } from './use-scene-stage-viewport';

export type { MediaPickerAssetKind, StagePanelElementDraft, StagePanelControllerDeps } from './use-stage-panel-controller';
export { useStagePanelController } from './use-stage-panel-controller';

export type { StageViewportControllerDeps } from './use-stage-viewport-controller';
export { useStageViewportController } from './use-stage-viewport-controller';

export type { BindingValue, BindingOverride } from './binding-context';
export { BindingProvider, useBinding } from './binding-context';

export type { SceneNodeContentOptions } from './scene-node-content';
export { renderSceneNodeContent } from './scene-node-content';

export { SceneNodeGroup } from './scene-node-group';
export { SceneNodeMedia } from './scene-node-media';
export { SceneNodeShape } from './scene-node-shape';
export { SceneNodeText } from './scene-node-text';

export { needsOpaqueBackdrop, SceneSlideBackground } from './scene-slide-background';
export { SceneOutputStage } from './scene-output-stage';
export { SceneStageRoot } from './scene-stage-root';
export { CropModeOverlay } from './crop-mode-overlay';

export {
  SELECTION_ACCENT,
  SELECTION_ACCENT_FILL,
  SELECTION_ACCENT_HIGHLIGHT,
  SELECTION_GUIDE,
  SELECTION_ANCHOR_STROKE,
  SELECTION_CROP_ANCHOR,
} from './selection-colors';
export { SceneVideoResourcesContext, SceneVideoSilenceContext } from './scene-video-resources';
export { authoredVideoOptions, BACKGROUND_VIDEO_OPTIONS } from './scene-video-options';
