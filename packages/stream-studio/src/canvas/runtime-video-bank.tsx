import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { mediaAssetUrl, type StreamSource } from '@lumacast/stream-model';
import type { SourceStatus } from '../source/source-availability';
import { toRuntimeSource, type RuntimeSource } from '../source/source-runtime';
import { pruneMediaPlaybackPositions, type MediaPlaybackPositionCache, type PreviewMediaPlaybackState } from '../source/media-playback';
import { forgetUnusedSlidePlaybacks, isSlideSource, releaseSlidePlaybackConfig, seedSlidePlaybackFromProgram, setSlidePlaybackActive, sourceSlideImages, syncSlidePlaybackConfig } from '../source/slideshow';
import { StageAudio, StagePreviewMedia, StageVideo } from './stage-media';

export function RuntimeVideoBank({ sources, runtimes, elements, mediaElements, previewElements, previewSourceIds, previewAuditionSourceIds, images, activeSourceIds, programSourceIds, playbackSourceIds, slideshowPlaybackSources, referencedSourceIds, onMediaElement, onMediaPlaybackState, onPreviewMediaElement, onPreviewMediaPlaybackState, onBrowserElement, onSourceStatus }: {
  sources: Array<StreamSource | RuntimeSource>;
  runtimes: Map<string, MediaStream>;
  elements: Map<string, HTMLVideoElement>;
  mediaElements: Map<string, HTMLMediaElement>;
  /** Isolated, muted decoders used by explicit Studio Preview auditions. */
  previewElements?: Map<string, HTMLMediaElement>;
  /** Runtime IDs visible in the active Studio Preview scene. */
  previewSourceIds?: ReadonlySet<string>;
  /** Runtime IDs the operator has explicitly auditioned in Preview. */
  previewAuditionSourceIds?: ReadonlySet<string>;
  images: Map<string, HTMLImageElement>;
  activeSourceIds: Set<string>;
  /** Runtime IDs currently committed to Program for audio routing. */
  programSourceIds: Set<string>;
  /** Media and slideshow IDs allowed to advance (Program plus outgoing fade). */
  playbackSourceIds: Set<string>;
  /** Visible committed Program and outgoing slideshow configurations, before resource deduplication. */
  slideshowPlaybackSources?: Array<StreamSource | RuntimeSource>;
  /** Runtime IDs referenced by any draft, Program, or outgoing graph, including hidden aliases. */
  referencedSourceIds?: ReadonlySet<string>;
  onMediaElement: (source: RuntimeSource, element: HTMLMediaElement, programActive: boolean) => Promise<void>;
  onMediaPlaybackState: (sourceId: string, element: HTMLMediaElement | null) => void;
  onPreviewMediaElement?: (sourceId: string, element: HTMLMediaElement | null) => void;
  onPreviewMediaPlaybackState?: (sourceId: string, state: PreviewMediaPlaybackState) => void;
  onBrowserElement: (sourceId: string, element: HTMLImageElement) => void;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const runtimeSources = new Map<string, RuntimeSource>();
  for (const source of sources) {
    const runtimeSource = 'originSourceId' in source ? source as RuntimeSource : toRuntimeSource(source);
    // Program config takes priority when more than one view has the same
    // runtime identity. Distinct resources retain distinct runtime IDs.
    // The source list is ordered draft, outgoing, Program by mergeRuntimeSources;
    // overwriting preserves the committed config when the same resource exists
    // in more than one project snapshot.
    runtimeSources.set(runtimeSource.id, runtimeSource);
  }
  const sourceList = [...runtimeSources.values()];
  const previewVisibleSourceIds = previewSourceIds ?? new Set<string>();
  const previewAuditionIds = previewAuditionSourceIds ?? new Set<string>();
  const mediaPlaybackPositions = useRef<MediaPlaybackPositionCache>(new Map());
  const graphSourceIds = referencedSourceIds ?? new Set(sourceList.map((source) => source.id));
  const includes = (ids: Set<string>, source: RuntimeSource) => ids.has(source.id);
  const slideshowPlaybackVariants = new Map<string, RuntimeSource>();
  for (const source of slideshowPlaybackSources ?? sourceList.filter((source) => includes(playbackSourceIds, source))) {
    if (!isSlideSource(source)) continue;
    const runtimeSource = 'originSourceId' in source ? source as RuntimeSource : toRuntimeSource(source);
    slideshowPlaybackVariants.set(runtimeSource.id, runtimeSource);
  }
  useEffect(() => {
    pruneMediaPlaybackPositions(mediaPlaybackPositions.current, graphSourceIds);
    forgetUnusedSlidePlaybacks(graphSourceIds);
  });
  return <div className="video-staging" aria-hidden="true">
    {sourceList.filter((source) => source.kind === 'image').map((source) => <StageImage key={source.id} sourceId={source.id} assetId={source.assetId} assetExtension={source.assetExtension} elements={images} onSourceStatus={onSourceStatus} />)}
    {sourceList.filter(isSlideSource).map((source) => <StageSlideshow key={source.id} source={source} elements={images} playbackSource={slideshowPlaybackVariants.get(source.id)} onSourceStatus={onSourceStatus} />)}
    {sourceList.filter((source) => source.kind === 'browser').map((source) => <StageBrowser key={source.id} source={source} elements={images} onBrowserElement={onBrowserElement} onSourceStatus={onSourceStatus} />)}
    {previewElements && onPreviewMediaElement && onPreviewMediaPlaybackState && sourceList
      .filter((source) => source.kind === 'media' && (source.mediaKind === 'video' || source.mediaKind === 'audio')
        && previewVisibleSourceIds.has(source.id) && previewAuditionIds.has(source.id))
      .map((source) => <StagePreviewMedia key={source.id} source={source} elements={previewElements}
        onElement={onPreviewMediaElement} onPlaybackState={onPreviewMediaPlaybackState} />)}
    {sourceList.filter((source) => ['display', 'window', 'camera', 'ndi', 'host-feed'].includes(source.kind) || (source.kind === 'media' && source.mediaKind === 'video')).map((source) => (
      <StageVideo key={source.id} source={source} stream={runtimes.get(source.id)} elements={elements} mediaElements={mediaElements} mediaPlaybackPositions={mediaPlaybackPositions.current} isActive={includes(activeSourceIds, source)} isPlaybackActive={includes(playbackSourceIds, source)} programActive={includes(programSourceIds, source)} onMediaElement={onMediaElement} onMediaPlaybackState={onMediaPlaybackState} onSourceStatus={onSourceStatus} />
    ))}
    {sourceList.filter((source) => source.kind === 'media' && source.mediaKind === 'audio').map((source) => (
      <StageAudio key={source.id} source={source} mediaElements={mediaElements} mediaPlaybackPositions={mediaPlaybackPositions.current} isPlaybackActive={includes(playbackSourceIds, source)} programActive={includes(programSourceIds, source)} onMediaElement={onMediaElement} onMediaPlaybackState={onMediaPlaybackState} onSourceStatus={onSourceStatus} />
    ))}
  </div>;
}

function StageBrowser({ source, elements, onBrowserElement, onSourceStatus }: {
  source: RuntimeSource;
  elements: Map<string, HTMLImageElement>;
  onBrowserElement: (sourceId: string, element: HTMLImageElement) => void;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const onBrowserElementRef = useRef(onBrowserElement);
  const onSourceStatusRef = useRef(onSourceStatus);
  onBrowserElementRef.current = onBrowserElement;
  onSourceStatusRef.current = onSourceStatus;
  useEffect(() => {
    const image = new Image();
    elements.set(source.id, image);
    image.dataset.sourceUnavailable = 'true';
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        image.dataset.browserFrameWidth = String(image.naturalWidth);
        image.dataset.browserFrameHeight = String(image.naturalHeight);
      }
      image.dataset.sourceUnavailable = 'false';
      onSourceStatusRef.current?.(source.id, { state: 'ready' });
    };
    image.onerror = () => {
      image.dataset.sourceUnavailable = 'true';
      onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'The browser source could not provide a frame.' });
    };
    onSourceStatusRef.current?.(source.id, { state: 'starting' });
    onBrowserElementRef.current(source.id, image);
    return () => {
      if (elements.get(source.id) === image) elements.delete(source.id);
      const frameUrl = image.dataset.browserFrameUrl;
      if (frameUrl) URL.revokeObjectURL(frameUrl);
      image.onload = null;
      image.onerror = null;
      image.src = '';
    };
  }, [source.id, elements]);
  return null;
}

function StageImage({ sourceId, assetId, assetExtension, elements, onSourceStatus }: {
  sourceId: string;
  assetId?: string;
  assetExtension?: string;
  elements: Map<string, HTMLImageElement>;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const onSourceStatusRef = useRef(onSourceStatus);
  onSourceStatusRef.current = onSourceStatus;
  useEffect(() => {
    if (!assetId) {
      onSourceStatusRef.current?.(sourceId, { state: 'unavailable', message: 'No image asset is selected.' });
      return;
    }
    const image = new Image();
    image.crossOrigin = 'anonymous';
    onSourceStatusRef.current?.(sourceId, { state: 'starting' });
    image.onload = () => {
      image.dataset.sourceUnavailable = 'false';
      onSourceStatusRef.current?.(sourceId, { state: 'ready' });
    };
    image.onerror = () => {
      image.dataset.sourceUnavailable = 'true';
      onSourceStatusRef.current?.(sourceId, { state: 'unavailable', message: 'The image asset could not be loaded.' });
    };
    elements.set(sourceId, image);
    image.src = mediaAssetUrl(assetId, assetExtension ?? 'png');
    if (image.complete) {
      if (image.naturalWidth > 0) {
        image.dataset.sourceUnavailable = 'false';
        onSourceStatusRef.current?.(sourceId, { state: 'ready' });
      } else {
        image.dataset.sourceUnavailable = 'true';
        onSourceStatusRef.current?.(sourceId, { state: 'unavailable', message: 'The image asset could not be loaded.' });
      }
    }
    return () => {
      if (elements.get(sourceId) === image) elements.delete(sourceId);
      image.onload = null;
      image.onerror = null;
      image.src = '';
    };
  }, [sourceId, assetId, assetExtension, elements]);
  return null;
}

function StageSlideshow({ source, elements, playbackSource, onSourceStatus }: {
  source: RuntimeSource;
  elements: Map<string, HTMLImageElement>;
  playbackSource?: RuntimeSource;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const slideshowImages = sourceSlideImages(source);
  const slideStatuses = useRef(new Map<string, SourceStatus>());
  const reportSlideStatus = useCallback((slideSourceId: string, status: SourceStatus) => {
    slideStatuses.current.set(slideSourceId, status);
    const statuses = [...slideStatuses.current.values()];
    const unavailable = statuses.find((item) => item.state === 'unavailable');
    if (unavailable) onSourceStatus?.(source.id, unavailable);
    else if (statuses.length === slideshowImages.length && statuses.every((item) => item.state === 'ready')) {
      onSourceStatus?.(source.id, { state: 'ready' });
    } else onSourceStatus?.(source.id, { state: 'starting' });
  }, [onSourceStatus, slideshowImages.length, source.id]);
  useLayoutEffect(() => {
    syncSlidePlaybackConfig(source, 'preview');
    if (playbackSource) seedSlidePlaybackFromProgram(playbackSource);
    setSlidePlaybackActive(playbackSource ?? source, playbackSource !== undefined);
  }, [source, playbackSource]);
  useEffect(() => {
    if (slideshowImages.length === 0) onSourceStatus?.(source.id, { state: 'unavailable', message: source.kind === 'presentation' ? 'No presentation slides are configured.' : 'No slideshow images are configured.' });
  }, [onSourceStatus, slideshowImages.length, source.id, source.kind]);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useEffect(() => {
    const captured = sourceRef.current;
    return () => {
      setSlidePlaybackActive(captured, false);
      releaseSlidePlaybackConfig(captured, 'preview');
    };
  }, [source.id]);
  return <>
    {slideshowImages.map((slide) => {
      const slideSourceId = `${source.id}:${slide.assetId}`;
      return <StageImage key={slide.assetId} sourceId={slideSourceId} assetId={slide.assetId} assetExtension={slide.assetExtension} elements={elements} onSourceStatus={reportSlideStatus} />;
    })}
  </>;
}
