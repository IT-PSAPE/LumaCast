import { useCallback, useEffect, useRef } from 'react';
import { createMediaRecovery, isMediaResuming } from '@lumacast/playback';
import { mediaAssetUrl } from '@lumacast/stream-model';
import { useToast } from '@lumacast/ui';
import type { SourceStatus } from '../source/source-availability';
import { getOriginSourceId, type RuntimeSource } from '../source/source-runtime';
import { rememberMediaPlaybackPosition, restoreMediaPlaybackPosition, setMediaPlaybackActive, type MediaPlaybackPositionCache, type MediaPlaybackPositionRestore, type PreviewMediaPlaybackState } from '../source/media-playback';
import { hasLiveVideoTrack } from './live-video-track';

const MEDIA_ERR_DECODE = 3;
/** Files the operator has been told about. A source is mounted again each time its scene is shown. */
const knownDamaged = new Set<string>();

/** Gets an imported file past what the browser cannot play in it. Runs before the effects that say it is unavailable. */
function useMediaRecovery(elementRef: { readonly current: HTMLMediaElement | null }, source: RuntimeSource): void {
  const { id, kind, assetId } = source;
  const { toast } = useToast();
  const notify = useRef(() => undefined as unknown);
  notify.current = () => toast({ id: `media-damaged-${assetId}`, tone: 'warning', title: `${source.name} is damaged`, description: 'The parts that can’t be played are skipped.' });
  useEffect(() => {
    const element = elementRef.current;
    if (!element || kind !== 'media' || !assetId) return undefined;
    const recovery = createMediaRecovery(element, () => {
      if (!knownDamaged.has(assetId)) notify.current();
      knownDamaged.add(assetId);
    });
    let loaded = element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    const handleLoaded = () => { loaded = true; };
    // One that is missing or of an unknown kind fails before it has loaded.
    const handleError = () => { if (loaded || element.error?.code === MEDIA_ERR_DECODE) recovery.resume(); };
    element.addEventListener('loadeddata', handleLoaded);
    element.addEventListener('error', handleError);
    return () => {
      element.removeEventListener('loadeddata', handleLoaded);
      element.removeEventListener('error', handleError);
      recovery.dispose();
    };
  }, [assetId, elementRef, id, kind]);
}

export function StageVideo({ source, stream, elements, mediaElements, mediaPlaybackPositions, isActive, isPlaybackActive, programActive, onMediaElement, onMediaPlaybackState, onSourceStatus }: {
  source: RuntimeSource;
  stream?: MediaStream;
  elements: Map<string, HTMLVideoElement>;
  mediaElements: Map<string, HTMLMediaElement>;
  mediaPlaybackPositions: MediaPlaybackPositionCache;
  isActive: boolean;
  isPlaybackActive: boolean;
  programActive: boolean;
  onMediaElement: (source: RuntimeSource, element: HTMLMediaElement, programActive: boolean) => Promise<void>;
  onMediaPlaybackState: (sourceId: string, element: HTMLMediaElement | null) => void;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const elementRef = useRef<HTMLVideoElement | null>(null);
  const onMediaElementRef = useRef(onMediaElement);
  const onMediaPlaybackStateRef = useRef(onMediaPlaybackState);
  const onSourceStatusRef = useRef(onSourceStatus);
  const mediaRouteGeneration = useRef(0);
  const mediaPlaybackGeneration = useRef(0);
  const mediaPositionRestoreRef = useRef<MediaPlaybackPositionRestore>({ ready: Promise.resolve(), cancel: () => undefined });
  const programActiveRef = useRef(programActive);
  const isPlaybackActiveRef = useRef(isPlaybackActive);
  const manuallyPausedRef = useRef(false);
  onMediaElementRef.current = onMediaElement;
  onMediaPlaybackStateRef.current = onMediaPlaybackState;
  onSourceStatusRef.current = onSourceStatus;
  programActiveRef.current = programActive;
  isPlaybackActiveRef.current = isPlaybackActive;
  const restartPlaybackWhenActive = source.restartPlaybackWhenActive === true;
  const restartPlaybackWhenActiveRef = useRef(restartPlaybackWhenActive);
  restartPlaybackWhenActiveRef.current = restartPlaybackWhenActive;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useMediaRecovery(elementRef, source);
  const ref = useCallback((element: HTMLVideoElement | null) => {
    const previous = elementRef.current;
    elementRef.current = element;
    if (element) {
      elements.set(source.id, element);
      if (source.kind === 'media') {
        mediaElements.set(source.id, element);
        element.muted = true;
      }
    } else {
      if (elements.get(source.id) === previous) elements.delete(source.id);
      if (mediaElements.get(source.id) === previous) mediaElements.delete(source.id);
    }
  }, [elements, mediaElements, source.id, source.kind]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    if (source.kind === 'media' && source.assetId) {
      element.crossOrigin = 'anonymous';
      element.srcObject = null;
      element.src = mediaAssetUrl(source.assetId, source.assetExtension ?? 'mp4');
      element.muted = true;
      const positionRestore = restoreMediaPlaybackPosition(mediaPlaybackPositions, source.id, element, !restartPlaybackWhenActiveRef.current);
      manuallyPausedRef.current = positionRestore.snapshot?.paused === true;
      if (positionRestore.snapshot?.ended && !restartPlaybackWhenActiveRef.current) {
        element.dataset.runtimeMediaRestoringEnded = 'true';
        element.dataset.runtimeMediaEnded = 'true';
      } else {
        delete element.dataset.runtimeMediaRestoringEnded;
        delete element.dataset.runtimeMediaEnded;
      }
      mediaPositionRestoreRef.current = positionRestore;
      // A video that has never played has no frame to draw until it seeks, so an off-air scene would show black.
      const showFirstFrame = () => { if (element.paused && element.currentTime === 0) element.currentTime = 0; };
      element.addEventListener('loadeddata', showFirstFrame);
      return () => {
        element.removeEventListener('loadeddata', showFirstFrame);
        rememberMediaPlaybackPosition(
          mediaPlaybackPositions,
          source.id,
          element,
          isPlaybackActiveRef.current || manuallyPausedRef.current,
          element.ended || element.dataset.runtimeMediaEnded === 'true',
        );
        positionRestore.cancel();
        element.pause(); element.muted = true; element.removeAttribute('src'); element.load();
      };
    }
    element.srcObject = stream ?? null;
    element.muted = true;
    if (stream) void element.play().catch(() => undefined);
    return () => { element.pause(); element.srcObject = null; };
  }, [source.id, source.kind, source.assetId, source.assetExtension, stream, mediaPlaybackPositions]);
  useEffect(() => {
    const element = elementRef.current;
    const current = sourceRef.current;
    if (!element || current.kind !== 'media' || !current.assetId) return;
    const generation = ++mediaRouteGeneration.current;
    // If only Program status changed, reuse the connected media element and
    // preserve currentTime. The media route is kept fail-closed while inactive.
    element.muted = true;
    void Promise.resolve(onMediaElementRef.current(current, element, programActiveRef.current)).then(() => {
      if (elementRef.current === element && mediaRouteGeneration.current === generation) element.muted = false;
    }).catch(() => {
      if (elementRef.current === element && mediaRouteGeneration.current === generation) element.muted = true;
    });
    return () => {
      if (mediaRouteGeneration.current === generation) mediaRouteGeneration.current += 1;
    };
  }, [source.id]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || source.kind !== 'media' || !source.assetId) return;
    element.loop = source.loop ?? false;
  }, [source.kind, source.assetId, source.loop]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || source.kind !== 'media' || !sourceRef.current.assetId) return;
    const generation = ++mediaPlaybackGeneration.current;
    if (!isPlaybackActive) {
      setMediaPlaybackActive(element, false, restartPlaybackWhenActiveRef.current);
    } else {
      void mediaPositionRestoreRef.current.ready.then(() => {
        if (elementRef.current === element && mediaPlaybackGeneration.current === generation && isPlaybackActiveRef.current) {
          if (restartPlaybackWhenActiveRef.current) {
            manuallyPausedRef.current = false;
            delete element.dataset.runtimeMediaEnded;
          }
          const resumePlayback = !manuallyPausedRef.current && element.dataset.runtimeMediaEnded !== 'true';
          setMediaPlaybackActive(element, true, restartPlaybackWhenActiveRef.current, resumePlayback);
        }
      });
    }
    return () => {
      if (mediaPlaybackGeneration.current === generation) mediaPlaybackGeneration.current += 1;
    };
  }, [source.id, source.kind, isPlaybackActive]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const publish = () => {
      if (source.kind === 'media') {
        if (!source.assetId) {
          element.dataset.sourceUnavailable = 'true';
          onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'No media asset is configured.' });
        } else if (element.error && !isMediaResuming(element)) {
          element.dataset.sourceUnavailable = 'true';
          onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'The media asset could not be loaded.' });
        } else if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          element.dataset.sourceUnavailable = 'false';
          onSourceStatusRef.current?.(source.id, { state: 'ready' });
        }
        else onSourceStatusRef.current?.(source.id, { state: 'starting' });
      } else if (!isActive) onSourceStatusRef.current?.(source.id, { state: 'ready', idle: true });
      else if (!stream) onSourceStatusRef.current?.(source.id, { state: 'starting' });
      else if (!hasLiveVideoTrack(element)) onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'No live video signal is available.' });
      else if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && element.videoWidth > 0) onSourceStatusRef.current?.(source.id, { state: 'ready' });
      else onSourceStatusRef.current?.(source.id, { state: 'starting' });
    };
    publish();
    for (const eventName of ['loadedmetadata', 'loadeddata', 'canplay', 'error', 'emptied'] as const) element.addEventListener(eventName, publish);
    const tracks = stream?.getVideoTracks() ?? [];
    for (const track of tracks) {
      track.addEventListener('ended', publish);
      track.addEventListener('mute', publish);
      track.addEventListener('unmute', publish);
    }
    return () => {
      for (const eventName of ['loadedmetadata', 'loadeddata', 'canplay', 'error', 'emptied'] as const) element.removeEventListener(eventName, publish);
      for (const track of tracks) {
        track.removeEventListener('ended', publish);
        track.removeEventListener('mute', publish);
        track.removeEventListener('unmute', publish);
      }
    };
  }, [source.id, source.kind, source.assetId, stream, isActive]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || source.kind !== 'media') return;
    const updateState = (event?: Event) => {
      if (event?.type === 'play') manuallyPausedRef.current = false;
      else if (event?.type === 'pause' && isPlaybackActiveRef.current && !element.ended) manuallyPausedRef.current = true;
      if (event?.type === 'play') {
        delete element.dataset.runtimeMediaRestoringEnded;
        delete element.dataset.runtimeMediaEnded;
      } else if (event?.type === 'seeking' && element.dataset.runtimeMediaRestoringEnded !== 'true') {
        delete element.dataset.runtimeMediaEnded;
      } else if (event?.type === 'seeked') {
        delete element.dataset.runtimeMediaRestoringEnded;
      } else if (event?.type === 'ended') {
        // A file with an unreadable end is still going to the last picture it has.
        if (isMediaResuming(element)) element.dataset.runtimeMediaRestoringEnded = 'true';
        else delete element.dataset.runtimeMediaRestoringEnded;
        element.dataset.runtimeMediaEnded = 'true';
      }
      onMediaPlaybackStateRef.current(source.id, element);
    };
    updateState();
    for (const eventName of ['play', 'pause', 'ended', 'seeking', 'seeked'] as const) element.addEventListener(eventName, updateState);
    return () => {
      for (const eventName of ['play', 'pause', 'ended', 'seeking', 'seeked'] as const) element.removeEventListener(eventName, updateState);
      onMediaPlaybackStateRef.current(source.id, null);
    };
  }, [source.id, source.kind]);
  return <video ref={ref} data-stage-source={getOriginSourceId(source)} data-stage-runtime-source={source.id} muted playsInline />;
}

/** A silent, isolated decoder used only after the operator starts a Preview audition. */
export function StagePreviewMedia({ source, elements, onElement, onPlaybackState }: {
  source: RuntimeSource;
  elements: Map<string, HTMLMediaElement>;
  onElement: (sourceId: string, element: HTMLMediaElement | null) => void;
  onPlaybackState: (sourceId: string, state: PreviewMediaPlaybackState) => void;
}) {
  const elementRef = useRef<HTMLMediaElement | null>(null);
  const onElementRef = useRef(onElement);
  const onPlaybackStateRef = useRef(onPlaybackState);
  onElementRef.current = onElement;
  onPlaybackStateRef.current = onPlaybackState;

  const registerElement = useCallback((element: HTMLMediaElement | null) => {
    const previous = elementRef.current;
    elementRef.current = element;
    if (element) {
      elements.set(source.id, element);
      element.muted = true;
      element.volume = 0;
      onElementRef.current(source.id, element);
    } else {
      if (elements.get(source.id) === previous) elements.delete(source.id);
      onElementRef.current(source.id, null);
    }
  }, [elements, source.id]);
  const registerVideo = useCallback((element: HTMLVideoElement | null) => registerElement(element), [registerElement]);
  const registerAudio = useCallback((element: HTMLAudioElement | null) => registerElement(element), [registerElement]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element || !source.assetId) return;
    element.crossOrigin = 'anonymous';
    if (source.mediaKind === 'video') (element as HTMLVideoElement).srcObject = null;
    element.muted = true;
    element.volume = 0;
    element.src = mediaAssetUrl(source.assetId, source.assetExtension ?? (source.mediaKind === 'video' ? 'mp4' : 'mp3'));
    return () => {
      element.pause();
      element.muted = true;
      element.volume = 0;
      element.removeAttribute('src');
      element.load();
    };
  }, [source.id, source.assetId, source.assetExtension, source.mediaKind]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    element.loop = source.loop ?? false;
  }, [source.assetId, source.loop]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const publish = (event?: Event) => {
      if (event?.type === 'play' || event?.type === 'seeking') delete element.dataset.runtimeMediaEnded;
      else if (event?.type === 'ended') element.dataset.runtimeMediaEnded = 'true';
      const video = element.tagName === 'VIDEO' ? element as HTMLVideoElement : null;
      onPlaybackStateRef.current(source.id, {
        paused: element.paused,
        ended: element.ended || element.dataset.runtimeMediaEnded === 'true',
        ready: element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && (!video || (video.videoWidth > 0 && video.videoHeight > 0)),
        currentTime: Number.isFinite(element.currentTime) ? element.currentTime : 0,
        duration: Number.isFinite(element.duration) ? element.duration : 0,
      });
    };
    publish();
    for (const eventName of ['loadedmetadata', 'loadeddata', 'durationchange', 'timeupdate', 'canplay', 'play', 'pause', 'seeking', 'seeked', 'ended', 'error', 'emptied'] as const) {
      element.addEventListener(eventName, publish);
    }
    return () => {
      for (const eventName of ['loadedmetadata', 'loadeddata', 'durationchange', 'timeupdate', 'canplay', 'play', 'pause', 'seeking', 'seeked', 'ended', 'error', 'emptied'] as const) {
        element.removeEventListener(eventName, publish);
      }
    };
  }, [source.id]);

  const attributes = {
    'data-stage-source': getOriginSourceId(source),
    'data-stage-preview-runtime-source': source.id,
    muted: true,
    playsInline: true,
  };
  if (source.mediaKind === 'video') {
    // eslint-disable-next-line jsx-a11y/media-has-caption -- hidden muted Preview decoder with no user-facing video presentation
    return <video ref={registerVideo} {...attributes} />;
  }
  // eslint-disable-next-line jsx-a11y/media-has-caption -- hidden muted Preview decoder with no user-facing audio presentation
  return <audio ref={registerAudio} {...attributes} />;
}

export function StageAudio({ source, mediaElements, mediaPlaybackPositions, isPlaybackActive, programActive, onMediaElement, onMediaPlaybackState, onSourceStatus }: {
  source: RuntimeSource;
  mediaElements: Map<string, HTMLMediaElement>;
  mediaPlaybackPositions: MediaPlaybackPositionCache;
  isPlaybackActive: boolean;
  programActive: boolean;
  onMediaElement: (source: RuntimeSource, element: HTMLMediaElement, programActive: boolean) => Promise<void>;
  onMediaPlaybackState: (sourceId: string, element: HTMLMediaElement | null) => void;
  onSourceStatus?: (sourceId: string, status: SourceStatus) => void;
}) {
  const elementRef = useRef<HTMLAudioElement | null>(null);
  const onMediaElementRef = useRef(onMediaElement);
  const onMediaPlaybackStateRef = useRef(onMediaPlaybackState);
  const onSourceStatusRef = useRef(onSourceStatus);
  const mediaRouteGeneration = useRef(0);
  const mediaPlaybackGeneration = useRef(0);
  const mediaPositionRestoreRef = useRef<MediaPlaybackPositionRestore>({ ready: Promise.resolve(), cancel: () => undefined });
  const programActiveRef = useRef(programActive);
  const isPlaybackActiveRef = useRef(isPlaybackActive);
  const manuallyPausedRef = useRef(false);
  onMediaElementRef.current = onMediaElement;
  onMediaPlaybackStateRef.current = onMediaPlaybackState;
  onSourceStatusRef.current = onSourceStatus;
  programActiveRef.current = programActive;
  isPlaybackActiveRef.current = isPlaybackActive;
  const restartPlaybackWhenActive = source.restartPlaybackWhenActive === true;
  const restartPlaybackWhenActiveRef = useRef(restartPlaybackWhenActive);
  restartPlaybackWhenActiveRef.current = restartPlaybackWhenActive;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useMediaRecovery(elementRef, source);
  const ref = useCallback((element: HTMLAudioElement | null) => {
    const previous = elementRef.current;
    elementRef.current = element;
    if (element) {
      mediaElements.set(source.id, element);
      element.muted = true;
    } else {
      if (mediaElements.get(source.id) === previous) mediaElements.delete(source.id);
    }
  }, [mediaElements, source.id]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || !source.assetId) return;
    element.crossOrigin = 'anonymous';
    element.src = mediaAssetUrl(source.assetId, source.assetExtension ?? 'mp3');
    element.muted = true;
    const positionRestore = restoreMediaPlaybackPosition(mediaPlaybackPositions, source.id, element, !restartPlaybackWhenActiveRef.current);
    manuallyPausedRef.current = positionRestore.snapshot?.paused === true;
    if (positionRestore.snapshot?.ended && !restartPlaybackWhenActiveRef.current) {
      element.dataset.runtimeMediaRestoringEnded = 'true';
      element.dataset.runtimeMediaEnded = 'true';
    } else {
      delete element.dataset.runtimeMediaRestoringEnded;
      delete element.dataset.runtimeMediaEnded;
    }
    mediaPositionRestoreRef.current = positionRestore;
    return () => {
      rememberMediaPlaybackPosition(
        mediaPlaybackPositions,
        source.id,
        element,
        isPlaybackActiveRef.current || manuallyPausedRef.current,
        element.ended || element.dataset.runtimeMediaEnded === 'true',
      );
      positionRestore.cancel();
      element.pause(); element.muted = true; element.removeAttribute('src'); element.load();
    };
  }, [source.id, source.assetId, source.assetExtension, mediaPlaybackPositions]);
  useEffect(() => {
    const element = elementRef.current;
    const current = sourceRef.current;
    if (!element || !current.assetId) return;
    const generation = ++mediaRouteGeneration.current;
    element.muted = true;
    void Promise.resolve(onMediaElementRef.current(current, element, programActiveRef.current)).then(() => {
      if (elementRef.current === element && mediaRouteGeneration.current === generation) element.muted = false;
    }).catch(() => {
      if (elementRef.current === element && mediaRouteGeneration.current === generation) element.muted = true;
    });
    return () => {
      if (mediaRouteGeneration.current === generation) mediaRouteGeneration.current += 1;
    };
  }, [source.id]);
  useEffect(() => {
    const element = elementRef.current;
    if (element) element.loop = source.loop ?? false;
  }, [source.assetId, source.loop]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || !source.assetId) return;
    const generation = ++mediaPlaybackGeneration.current;
    if (!isPlaybackActive) {
      setMediaPlaybackActive(element, false, restartPlaybackWhenActiveRef.current);
    } else {
      void mediaPositionRestoreRef.current.ready.then(() => {
        if (elementRef.current === element && mediaPlaybackGeneration.current === generation && isPlaybackActiveRef.current) {
          if (restartPlaybackWhenActiveRef.current) {
            manuallyPausedRef.current = false;
            delete element.dataset.runtimeMediaEnded;
          }
          const resumePlayback = !manuallyPausedRef.current && element.dataset.runtimeMediaEnded !== 'true';
          setMediaPlaybackActive(element, true, restartPlaybackWhenActiveRef.current, resumePlayback);
        }
      });
    }
    return () => {
      if (mediaPlaybackGeneration.current === generation) mediaPlaybackGeneration.current += 1;
    };
  }, [source.id, source.assetId, isPlaybackActive]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const publish = () => {
      if (!source.assetId) onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'No media asset is configured.' });
      else if (element.error && !isMediaResuming(element)) onSourceStatusRef.current?.(source.id, { state: 'unavailable', message: 'The media asset could not be loaded.' });
      else if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onSourceStatusRef.current?.(source.id, { state: 'ready' });
      else onSourceStatusRef.current?.(source.id, { state: 'starting' });
    };
    publish();
    for (const eventName of ['loadedmetadata', 'loadeddata', 'canplay', 'error', 'emptied'] as const) element.addEventListener(eventName, publish);
    return () => {
      for (const eventName of ['loadedmetadata', 'loadeddata', 'canplay', 'error', 'emptied'] as const) element.removeEventListener(eventName, publish);
    };
  }, [source.id, source.assetId]);
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const updateState = (event?: Event) => {
      if (event?.type === 'play') manuallyPausedRef.current = false;
      else if (event?.type === 'pause' && isPlaybackActiveRef.current && !element.ended) manuallyPausedRef.current = true;
      if (event?.type === 'play') {
        delete element.dataset.runtimeMediaRestoringEnded;
        delete element.dataset.runtimeMediaEnded;
      } else if (event?.type === 'seeking' && element.dataset.runtimeMediaRestoringEnded !== 'true') {
        delete element.dataset.runtimeMediaEnded;
      } else if (event?.type === 'seeked') {
        delete element.dataset.runtimeMediaRestoringEnded;
      } else if (event?.type === 'ended') {
        // A file with an unreadable end is still going to the last picture it has.
        if (isMediaResuming(element)) element.dataset.runtimeMediaRestoringEnded = 'true';
        else delete element.dataset.runtimeMediaRestoringEnded;
        element.dataset.runtimeMediaEnded = 'true';
      }
      onMediaPlaybackStateRef.current(source.id, element);
    };
    updateState();
    for (const eventName of ['play', 'pause', 'ended', 'seeking', 'seeked'] as const) element.addEventListener(eventName, updateState);
    return () => {
      for (const eventName of ['play', 'pause', 'ended', 'seeking', 'seeked'] as const) element.removeEventListener(eventName, updateState);
      onMediaPlaybackStateRef.current(source.id, null);
    };
  }, [source.id]);
  // eslint-disable-next-line jsx-a11y/media-has-caption -- hidden element that only feeds the Web Audio mixer; it is never presented, so there is nothing to caption
  return <audio ref={ref} data-stage-source={getOriginSourceId(source)} data-stage-runtime-source={source.id} />;
}
