import { isCaptureResource } from '@lumacast/stream-model';
import type { StreamProject, StreamSource } from '@lumacast/stream-model';
import { createSource } from '../../shared/source-factory';
import { createMediaSource, createPresentationSource, createSlideshowSource } from '../../shared/source-import-factory';

/** Adds an independent placement of an existing input, media asset, or graphic. */
export function createSourceOccurrence(source: StreamSource, output: StreamProject['output']): StreamSource | null {
  const { kind, name } = source;
  if (kind === 'group' || kind === 'scene') return null;

  if (kind === 'media' || kind === 'image') {
    if (!source.assetId || !source.assetExtension || !source.mediaKind) return null;
    return createMediaSource({ id: source.assetId, extension: source.assetExtension, kind: source.mediaKind, name }, output);
  }
  if (kind === 'slideshow') {
    return source.slideshowImages ? createSlideshowSource(source.slideshowImages, output, name) : null;
  }
  if (kind === 'presentation') {
    return source.presentationSlides ? createPresentationSource({ name, slides: source.presentationSlides }, output) : null;
  }
  if (kind === 'browser' || kind === 'online-video') return createSource(kind, output, name, { url: source.url });
  if (kind === 'text') return createSource(kind, output, name, {
    ...(source.text !== undefined ? { text: source.text } : {}),
    ...(source.color !== undefined ? { color: source.color } : {}),
    ...(source.textStyle ? { textStyle: structuredClone(source.textStyle) } : {}),
  });
  if (kind === 'color') return createSource(kind, output, name, source.color !== undefined ? { color: source.color } : {});
  if (!isCaptureResource(kind)) return null;

  // Reuse the input configuration and lineage while initializing scene-local
  // visibility, placement, filters and audio mix with the ordinary defaults.
  return createSource(kind, output, name, {
    captureResourceId: source.captureResourceId ?? source.id,
    captureId: source.captureId,
    captureTarget: source.captureTarget ? { ...source.captureTarget } : undefined,
    captureBindingId: source.captureBindingId,
    cursorMode: source.cursorMode,
    deviceId: source.deviceId,
    audioDeviceId: source.audioDeviceId,
    cameraResolution: source.cameraResolution,
    cameraFrameRate: source.cameraFrameRate,
    captureAudioEnabled: source.captureAudioEnabled,
    captureAudioMode: source.captureAudioMode,
    captureAudioApplicationPath: source.captureAudioApplicationPath,
    applicationPath: source.applicationPath,
    ndiSourceName: source.ndiSourceName,
    ndiUrlAddress: source.ndiUrlAddress,
    hostFeedId: source.hostFeedId,
  });
}
