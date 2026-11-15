import type { ImportedPresentation, MediaAsset, SlideshowImage, StreamProject, StreamSource } from '../../shared/desktop-api';
import { createSource, defaultTransform } from './source-factory';

export function createMediaSource(asset: MediaAsset, output: StreamProject['output']): StreamSource {
  const sourceKind = asset.kind === 'image' ? 'image' : 'media';
  return createSource(sourceKind, output, asset.name.slice(0, 120), {
    assetId: asset.id,
    assetExtension: asset.extension,
    mediaKind: asset.kind,
    ...(asset.kind !== 'image' ? {
      loop: false,
      restartPlaybackWhenActive: false,
      showNothingWhenPlaybackEnds: true,
    } : {}),
    ...(asset.kind === 'audio' ? { transform: defaultTransform('media', output, 'audio') } : {}),
  });
}

export function createSlideshowSource(
  images: readonly SlideshowImage[],
  output: StreamProject['output'],
  name = 'Image Slideshow',
): StreamSource {
  return createSource('slideshow', output, name, {
    slideshowImages: images.map((image) => ({ ...image })),
    slideshowIntervalSeconds: 5,
    slideshowLoop: true,
    slideshowAutoAdvance: false,
  });
}

export function createPresentationSource(presentation: ImportedPresentation, output: StreamProject['output']): StreamSource {
  return createSource('presentation', output, presentation.name.slice(0, 120), {
    presentationSlides: presentation.slides.map((slide) => ({ ...slide })),
    slideIndex: 0,
  });
}
