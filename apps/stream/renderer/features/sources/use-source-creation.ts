import { useState, type Dispatch, type SetStateAction } from 'react';
import { currentSourceSlideIndex } from '../../source/slideshow';
import { canReferenceScene } from '../../../shared/scene-reference-graph';
import { type MediaKind, type StreamScene, type StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { createSource, defaultTransform } from '../../shared/source-factory';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

/** Adding sources to the active scene: text, colour, browser, media, slideshow, presentation, scene references. */
export function useSourceCreation(
  params: UseSourcesParams,
  selection: Pick<SourceSelection, 'selectSource'>,
  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void,
  setSourceMenuOpen: Dispatch<SetStateAction<boolean>>,
) {
  const { api, project, allSources, activeScene, setProjectValue, setActionError, working, setWorking } = params;
  const { selectSource } = selection;
  const [browserDialogOpen, setBrowserDialogOpen] = useState(false);
  const [browserUrl, setBrowserUrl] = useState('');

  const addToActiveScene = (source: StreamSource) => {
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === current.activeSceneId ? { ...scene, sources: [...scene.sources, source] } : scene),
    }));
    selectSource(source.id);
    setSourceMenuOpen(false);
    setActionError('');
    return source;
  };

  const addSceneReference = (referencedScene: StreamScene) => {
    if (!activeScene || !project || !canReferenceScene(project.scenes, activeScene.id, referencedScene.id)) return;
    addToActiveScene(createSource('scene', project.output, referencedScene.name, { referencedSceneId: referencedScene.id }));
  };

  const addText = () => {
    if (!project) return;
    addToActiveScene(createSource('text', project.output));
  };

  const addColor = () => {
    if (!project) return;
    addToActiveScene(createSource('color', project.output));
  };

  const addBrowserSource = () => {
    if (!project) return;
    let url: URL;
    try { url = new URL(browserUrl.trim()); } catch { setActionError('Enter a valid browser source URL.'); return; }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
      setActionError('Browser sources support HTTP and HTTPS URLs.');
      return;
    }
    addToActiveScene(createSource('browser', project.output, url.hostname, { url: url.toString() }));
    setBrowserDialogOpen(false);
    setBrowserUrl('');
  };

  const addMedia = async (kind: MediaKind) => {
    if (!project || working) return;
    setWorking(true);
    setSourceMenuOpen(false);
    setActionError('');
    try {
      const asset = await api.importMedia(kind);
      if (!asset) return;
      const sourceKind = asset.kind === 'image' ? 'image' : 'media';
      const source = createSource(sourceKind, project.output, asset.name.slice(0, 120), {
        assetId: asset.id,
        assetExtension: asset.extension,
        mediaKind: asset.kind,
        ...(asset.kind !== 'image' ? {
          loop: false,
          restartPlaybackWhenActive: false,
          showNothingWhenPlaybackEnds: true,
        } : {}),
        ...(asset.kind === 'audio' ? { transform: defaultTransform('media', project.output, 'audio') } : {}),
      });
      addToActiveScene(source);
    } catch (error) {
      setActionError(`Could not import ${kind}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addSlideshow = async () => {
    if (!project || working) return;
    setWorking(true);
    setSourceMenuOpen(false);
    setActionError('');
    try {
      const assets = await api.importSlideshowImages(100);
      if (assets.length === 0) return;
      addToActiveScene(createSource('slideshow', project.output, 'Image Slideshow', {
        slideshowImages: assets.map((asset) => ({ assetId: asset.id, assetExtension: asset.extension, name: asset.name.slice(0, 120) })),
        slideshowIntervalSeconds: 5,
        slideshowLoop: true,
        slideshowAutoAdvance: false,
      }));
    } catch (error) {
      setActionError(`Could not import slideshow images: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addPresentation = async () => {
    if (!project || working) return;
    setWorking(true);
    setSourceMenuOpen(false);
    setActionError('');
    try {
      const presentation = await api.importPresentation();
      if (!presentation) return;
      addToActiveScene(createSource('presentation', project.output, presentation.name.slice(0, 120), {
        presentationSlides: presentation.slides,
        slideIndex: 0,
      }));
    } catch (error) {
      setActionError(`Could not import presentation: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addSlideshowImage = async (sourceId: string) => {
    if (working) return;
    const source = allSources.find((item) => item.id === sourceId);
    if (source?.kind !== 'slideshow') return;
    const remaining = 100 - (source.slideshowImages?.length ?? 0);
    if (remaining < 1) return;
    setWorking(true);
    setActionError('');
    try {
      const assets = await api.importSlideshowImages(remaining);
      if (assets.length === 0) return;
      updateSource(sourceId, (source) => source.kind === 'slideshow' && (source.slideshowImages?.length ?? 0) < 100
        ? { ...source, slideshowImages: [...(source.slideshowImages ?? []), ...assets.map((asset) => ({ assetId: asset.id, assetExtension: asset.extension, name: asset.name.slice(0, 120) }))] }
        : source);
    } catch (error) {
      setActionError(`Could not import slideshow images: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const moveSlideshowImage = (sourceId: string, index: number, direction: -1 | 1) => updateSource(sourceId, (source) => {
    if (source.kind !== 'slideshow' || !source.slideshowImages) return source;
    const target = index + direction;
    if (target < 0 || target >= source.slideshowImages.length) return source;
    const slideshowImages = [...source.slideshowImages];
    const currentIndex = currentSourceSlideIndex(source);
    [slideshowImages[index], slideshowImages[target]] = [slideshowImages[target]!, slideshowImages[index]!];
    const slideIndex = currentIndex === index ? target : currentIndex === target ? index : currentIndex;
    return { ...source, slideshowImages, slideIndex };
  });

  const removeSlideshowImage = (sourceId: string, index: number) => updateSource(sourceId, (source) => {
    if (source.kind !== 'slideshow' || !source.slideshowImages || source.slideshowImages.length <= 1) return source;
    const currentIndex = currentSourceSlideIndex(source);
    const slideshowImages = source.slideshowImages.filter((_, itemIndex) => itemIndex !== index);
    return { ...source, slideshowImages, slideIndex: Math.min(slideshowImages.length - 1, currentIndex - (index < currentIndex ? 1 : 0)) };
  });

  return {
    browserDialogOpen, setBrowserDialogOpen, browserUrl, setBrowserUrl, addBrowserSource,
    addToActiveScene, addSceneReference, addText, addColor, addMedia, addSlideshow, addPresentation, addSlideshowImage,
    moveSlideshowImage, removeSlideshowImage,
  };
}
