import type { ItemRef, MediaAsset, Overlay, PlaylistRow, Slide, SlideElement, Stage } from '@lumacast/composition';

/**
 * Context state read by MediaResidencyBoundary. A test file wires it in with
 * `vi.mock(<context module>, () => import('<this module>').then((m) => m.<name>Module))`.
 */
export const residencyState = {
  navigation: {
    currentItemRef: null as ItemRef | null,
    currentPlaylistEntryId: null as string | null,
    currentOutputItemRef: null as ItemRef | null,
    currentOutputPlaylistEntryId: null as string | null,
    currentPlaylistRows: [] as PlaylistRow[],
  },
  slides: {
    currentSlide: null as Slide | null,
    currentSlideIndex: -1,
    liveSlide: null as Slide | null,
    liveSlideIndex: -1,
    liveElements: [] as SlideElement[],
  },
  renderLayer: {
    contentLayerVisible: true,
    mediaLayerAsset: null as MediaAsset | null,
    videoLayerAsset: null as MediaAsset | null,
    activeOverlays: [] as Array<{ overlay: Overlay }>,
  },
  stagePlayback: {
    currentStageId: null as string | null,
  },
  project: {
    slidesForItemRef: (_ref: ItemRef | null | undefined) => [] as Slide[],
    slideElementsBySlideId: new Map<string, SlideElement[]>(),
    stagesById: new Map<string, Stage>(),
    mediaAssets: [] as MediaAsset[],
  },
};

export const navigationModule = { useNavigation: () => residencyState.navigation };
export const slidesModule = { useSlides: () => residencyState.slides };
export const playbackModule = {
  usePresentationRenderLayer: () => residencyState.renderLayer,
  useStagePlayback: () => residencyState.stagePlayback,
};
export const projectContentModule = { useProjectContent: () => residencyState.project };

const TIMESTAMP = '2026-08-21T00:00:00.000Z';

export function imageElement(id: string, src: string): SlideElement {
  return {
    id,
    slideId: 'slide-1',
    type: 'image',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    layer: 'content',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    payload: { src },
  };
}

export function videoElement(id: string, src: string): SlideElement {
  return { ...imageElement(id, src), type: 'video' };
}

export function slide(id: string, item: ItemRef, backgroundSrc: string | null, order: number, backgroundType: 'image' | 'video' = 'image'): Slide {
  return {
    id,
    background: backgroundSrc ? { type: backgroundType, mediaAssetId: backgroundSrc, src: backgroundSrc, fit: 'cover' } : null,
    backgroundSource: 'local',
    presentationId: item.type === 'presentation' ? item.id : null,
    lyricId: item.type === 'lyric' ? item.id : null,
    presentationThemeId: null,
    lyricThemeId: null,
    overlayThemeId: null,
    overlayId: null,
    stageId: null,
    kind: item.type,
    width: 1920,
    height: 1080,
    notes: '',
    order,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}

export function itemRow(id: string, itemRef: ItemRef, order: number): PlaylistRow {
  return {
    id,
    playlistId: 'playlist-1',
    kind: 'item',
    reference: { type: itemRef.type, itemId: itemRef.id },
    presentationId: itemRef.type === 'presentation' ? itemRef.id : null,
    lyricId: itemRef.type === 'lyric' ? itemRef.id : null,
    order,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}

export function mediaAsset(src: string, type: MediaAsset['type'] = 'image', thumbnailSrc: string | null = `${src}.thumb`): MediaAsset {
  return {
    id: src,
    name: src,
    type,
    src,
    width: 100,
    height: 100,
    duration: null,
    codec: null,
    thumbnailSrc,
    order: 0,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}
