import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { currentSourceSlideIndex } from '../../source/slideshow';
import { canReferenceScene, flattenSourceNodes, resolveOnlineVideo, type ImportedPresentation, type MediaKind, type MediaAsset, type PresentationProgress, type SlideshowImage, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { createSource } from '../../shared/source-factory';
import { createMediaSource, createPresentationSource, createSlideshowSource } from '../../shared/source-import-factory';
import type { FileDropTarget } from './file-drop-target';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

function toSlideshowImage(asset: MediaAsset): SlideshowImage {
  return { assetId: asset.id, assetExtension: asset.extension, name: asset.name.slice(0, 120) };
}

/** Adding sources to the active scene: text, colour, browser, media, slideshow, presentation, scene references. */
export function useSourceCreation(
  params: UseSourcesParams,
  selection: Pick<SourceSelection, 'selectSource'>,
  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void,
  setSourceMenuOpen: Dispatch<SetStateAction<boolean>>,
) {
  const { api, project, projectRef, allSources, activeScene, setProjectValue, setActionError, working, setWorking } = params;
  const { selectSource } = selection;
  const workspaceKeyRef = useRef(params.workspaceKey);
  workspaceKeyRef.current = params.workspaceKey;
  const [presentationProgress, setPresentationProgress] = useState<PresentationProgress | null>(null);

  /** Runs an import that can convert presentations, following how far they are. */
  const withPresentationProgress = async <T,>(run: () => Promise<T>): Promise<T> => {
    const stop = api.onPresentationProgress(setPresentationProgress);
    try { return await run(); } finally {
      stop();
      setPresentationProgress(null);
    }
  };

  const reportIncompleteSlides = (presentations: ImportedPresentation[]) => {
    const slides = presentations.flatMap(({ incompleteSlides }) => incompleteSlides ?? []);
    if (slides.length === 0) return;
    const list = slides.length === 1 ? `slide ${slides[0]}` : `slides ${slides.slice(0, 5).join(', ')}${slides.length > 5 ? ` and ${slides.length - 5} more` : ''}`;
    setActionError(`Some visuals are unavailable on ${list}. Export the presentation as a PDF and import that file to keep them.`);
  };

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

  const importTarget = activeScene ? { sceneId: activeScene.id, workspaceKey: params.workspaceKey } : null;
  const addImportedSource = (source: StreamSource, target: { sceneId: string; workspaceKey: string }) => {
    const currentProject = projectRef.current;
    if (workspaceKeyRef.current !== target.workspaceKey || !currentProject?.scenes.some((scene) => scene.id === target.sceneId)) {
      setActionError('Imported files were not added because the workspace or target scene changed.');
      return;
    }
    setProjectValue((current) => {
      if (workspaceKeyRef.current !== target.workspaceKey || !current.scenes.some((scene) => scene.id === target.sceneId)) return current;
      return {
        ...current,
        scenes: current.scenes.map((scene) => scene.id === target.sceneId ? { ...scene, sources: [...scene.sources, source] } : scene),
      };
    });
    if (projectRef.current?.activeSceneId === target.sceneId) selectSource(source.id);
    setSourceMenuOpen(false);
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

  const addBrowserSource = (address: string) => {
    if (!project) return;
    let url: URL;
    try { url = new URL(address.trim()); } catch { setActionError('Enter a valid browser source URL.'); return; }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
      setActionError('Browser sources support HTTP and HTTPS URLs.');
      return;
    }
    addToActiveScene(createSource('browser', project.output, url.hostname, { url: url.toString() }));
  };

  const addOnlineVideo = (link: string) => {
    if (!project) return;
    const video = resolveOnlineVideo(link);
    if (!video) { setActionError('Enter a valid video link.'); return; }
    addToActiveScene(createSource('online-video', project.output, `${video.site} video`, { url: video.url }));
  };

  const addMedia = async (kind: MediaKind) => {
    if (!project || !importTarget || working) return;
    setWorking(true);
    setActionError('');
    try {
      const asset = await api.importMedia(kind);
      if (!asset) return;
      addImportedSource(createMediaSource(asset, project.output), importTarget);
    } catch (error) {
      setActionError(`Could not import ${kind}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addSlideshow = async () => {
    if (!project || !importTarget || working) return;
    setWorking(true);
    setActionError('');
    try {
      const assets = await api.importSlideshowImages(100);
      if (assets.length === 0) return;
      addImportedSource(createSlideshowSource(assets.map(toSlideshowImage), project.output), importTarget);
    } catch (error) {
      setActionError(`Could not import slideshow images: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addPresentation = async () => {
    if (!project || !importTarget || working) return;
    setWorking(true);
    setActionError('');
    try {
      const presentation = await withPresentationProgress(() => api.importPresentation());
      if (!presentation) return;
      addImportedSource(createPresentationSource(presentation, project.output), importTarget);
      reportIncompleteSlides([presentation]);
    } catch (error) {
      setActionError(`Could not import presentation: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addDroppedFiles = async (files: File[], target: FileDropTarget) => {
    const projectAtDrop = projectRef.current;
    if (!projectAtDrop || working) return;
    if (target.workspaceKey !== workspaceKeyRef.current) return;
    if (!projectAtDrop.scenes.some((scene) => scene.id === target.sceneId)) {
      setActionError('Could not add dropped files because the target scene is no longer available.');
      return;
    }

    setWorking(true);
    setSourceMenuOpen(false);
    setActionError('');
    try {
      const results = await withPresentationProgress(() => api.importDroppedFiles(files));
      const currentProject = projectRef.current;
      if (target.workspaceKey !== workspaceKeyRef.current || !currentProject?.scenes.some((scene) => scene.id === target.sceneId)) {
        setActionError('Dropped files were imported but not added because the workspace or target scene changed.');
        return;
      }

      const imageAssets: MediaAsset[] = [];
      const newSources: StreamSource[] = [];
      const errors: string[] = [];
      let imageInserted = false;
      for (const result of results) {
        if (result.kind === 'error') {
          errors.push(`${result.fileName}: ${result.message}`);
          continue;
        }
        if (result.kind === 'media' && result.asset.kind === 'image') {
          imageAssets.push(result.asset);
          if (!imageInserted) {
            imageInserted = true;
            // A single image stays a normal image source; multiple images share one slideshow source.
            newSources.push(createMediaSource(result.asset, projectAtDrop.output));
          }
          continue;
        }
        if (result.kind === 'media') {
          newSources.push(createMediaSource(result.asset, projectAtDrop.output));
        } else {
          newSources.push(createPresentationSource(result.presentation, projectAtDrop.output));
        }
      }
      if (imageAssets.length > 1) {
        const imageSourceIndex = newSources.findIndex((source) => source.kind === 'image');
        newSources[imageSourceIndex] = createSlideshowSource(imageAssets.map(toSlideshowImage), projectAtDrop.output);
      }

      if (newSources.length > 0) {
        setProjectValue((current) => {
          if (workspaceKeyRef.current !== target.workspaceKey) return current;
          return {
            ...current,
            scenes: current.scenes.map((scene) => scene.id === target.sceneId
              ? { ...scene, sources: [...scene.sources, ...newSources] }
              : scene),
          };
        });
        if (projectRef.current?.activeSceneId === target.sceneId && workspaceKeyRef.current === target.workspaceKey) {
          selectSource(newSources[newSources.length - 1]!.id);
        }
      }
      if (errors.length > 0) {
        const details = errors.slice(0, 3).join('; ');
        const remaining = errors.length - 3;
        setActionError(`Some dropped files could not be imported: ${details}${remaining > 0 ? `; ${remaining} more failed` : ''}`);
      } else reportIncompleteSlides(results.flatMap((result) => result.kind === 'presentation' ? [result.presentation] : []));
    } catch (error) {
      setActionError(`Could not import dropped files: ${friendlyError(error)}`);
    } finally {
      setWorking(false);
    }
  };

  const addSlideshowImage = async (sourceId: string) => {
    if (working) return;
    const source = allSources.find((item) => item.id === sourceId);
    if (source?.kind !== 'slideshow') return;
    const scene = projectRef.current?.scenes.find((item) => flattenSourceNodes(item.sources).some((candidate) => candidate.id === sourceId));
    if (!scene) return;
    const workspaceKey = params.workspaceKey;
    const remaining = 100 - (source.slideshowImages?.length ?? 0);
    if (remaining < 1) return;
    setWorking(true);
    setActionError('');
    try {
      const assets = await api.importSlideshowImages(remaining);
      if (assets.length === 0) return;
      const currentScene = projectRef.current?.scenes.find((item) => item.id === scene.id);
      const currentSource = currentScene && flattenSourceNodes(currentScene.sources).find((item) => item.id === sourceId && item.kind === 'slideshow');
      if (workspaceKeyRef.current !== workspaceKey || !currentSource) {
        setActionError('Imported images were not added because the workspace or target slideshow changed.');
        return;
      }
      const available = Math.max(0, 100 - (currentSource.slideshowImages?.length ?? 0));
      if (assets.length > available) setActionError('Some images were not added because the slideshow can contain at most 100 images.');
      if (available === 0) return;
      updateSource(sourceId, (source) => {
        if (source.kind !== 'slideshow') return source;
        const images = source.slideshowImages ?? [];
        const slots = Math.max(0, 100 - images.length);
        return slots > 0 ? { ...source, slideshowImages: [...images, ...assets.slice(0, slots).map(toSlideshowImage)] } : source;
      });
    } catch (error) {
      setActionError(`Could not import slideshow images: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const moveSlideshowImage = (sourceId: string, index: number, target: number) => updateSource(sourceId, (source) => {
    const images = source.slideshowImages;
    if (source.kind !== 'slideshow' || !images) return source;
    const inRange = (position: number) => Number.isInteger(position) && position >= 0 && position < images.length;
    if (!inRange(index) || !inRange(target) || index === target) return source;
    const slideshowImages = [...images];
    slideshowImages.splice(target, 0, ...slideshowImages.splice(index, 1));
    // The images between the two places shift by one; the slide on screen stays the same image.
    const current = currentSourceSlideIndex(source);
    const slideIndex = current === index ? target
      : index < target && current > index && current <= target ? current - 1
        : target < index && current >= target && current < index ? current + 1
          : current;
    return { ...source, slideshowImages, slideIndex };
  });

  const removeSlideshowImage = (sourceId: string, index: number) => updateSource(sourceId, (source) => {
    if (source.kind !== 'slideshow' || !source.slideshowImages || source.slideshowImages.length <= 1) return source;
    const currentIndex = currentSourceSlideIndex(source);
    const slideshowImages = source.slideshowImages.filter((_, itemIndex) => itemIndex !== index);
    return { ...source, slideshowImages, slideIndex: Math.min(slideshowImages.length - 1, currentIndex - (index < currentIndex ? 1 : 0)) };
  });

  return {
    presentationProgress, addBrowserSource, addOnlineVideo,
    addToActiveScene, addSceneReference, addText, addColor, addMedia, addSlideshow, addPresentation, addDroppedFiles, addSlideshowImage,
    moveSlideshowImage, removeSlideshowImage,
  };
}
