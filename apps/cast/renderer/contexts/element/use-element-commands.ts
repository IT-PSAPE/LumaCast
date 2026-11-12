import { useCallback } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, MediaAsset, SlideElement } from '@lumacast/composition';
import type { ElementCreateInput } from '@lumacast/protocol';
import type { SnapshotPatch } from '@lumacast/protocol';
import { castMediaSrc, getOverlayDefaults, typeFromFile } from '../../utils/slides';
import { useProjectContent } from '../use-project-content';
import { useWorkbench } from '../workbench-context';
import type { ActiveEditorSource } from '@lumacast/canvas';
import {
  cascadePlacement,
  type TextElementOverrides,
  createTextElement,
  newOverlayElement,
  newShapePayload,
  newSlideMediaElement,
  newSlideShapeElement,
  nextOverlayZIndex,
} from './element-factory';
import { castApi } from '@renderer/runtime/cast-gateway';

interface CommandsParams {
  activeEditorSource: ActiveEditorSource;
  currentItemRef: ItemRef | null;
  mutatePatch: (action: () => Promise<SnapshotPatch>) => Promise<unknown>;
  setStatusText: (text: string) => void;
  pushHistorySnapshot: () => void;
  /** Selects the given elements so a freshly added element shows handles and inspector values. */
  selectElements: (ids: Id[]) => void;
}

function cascadeOverrides(existing: readonly { x: number; y: number }[]): TextElementOverrides {
  const base = createTextElement('', {});
  const spot = cascadePlacement(existing, base.x, base.y, base.width, base.height);
  return { x: spot.x, y: spot.y };
}

export function useElementCommands({ activeEditorSource, currentItemRef, mutatePatch, setStatusText, pushHistorySnapshot, selectElements }: CommandsParams) {
  const { state: { overlayDefaults } } = useWorkbench();
  const isLyricItem = currentItemRef?.type === 'lyric';
  const { slideElementsBySlideId } = useProjectContent();

  function resolvePersistentMediaSource(file: File): string | null {
    const filePath = castApi.getPathForFile(file);
    if (!filePath) return null;
    return castMediaSrc(filePath);
  }

  const addToSource = useCallback((element: SlideElement) => {
    pushHistorySnapshot();
    if (!activeEditorSource.editable || !activeEditorSource.hasSource) return;
    activeEditorSource.replaceElements([...activeEditorSource.elements, element]);
    selectElements([element.id]);
  }, [activeEditorSource, pushHistorySnapshot, selectElements]);

  // New text lands at the default spot unless an element already sits there.
  const placeText = useCallback((containerId: Id, overrides: TextElementOverrides = {}) => {
    const base = createTextElement(containerId, overrides);
    const spot = cascadePlacement(activeEditorSource.elements, base.x, base.y, base.width, base.height);
    return createTextElement(containerId, { ...overrides, x: spot.x, y: spot.y });
  }, [activeEditorSource.elements]);

  const resolveSlideIdForDirectCreate = useCallback((): Id | null => {
    if (activeEditorSource.mode === 'item-editor') return activeEditorSource.meta.slideId;
    return null;
  }, [activeEditorSource]);

  const createText = useCallback(async () => {
    if (activeEditorSource.mode === 'overlay-editor') {
      const currentOverlay = activeEditorSource.meta.overlay;
      if (!currentOverlay) return;
      addToSource(placeText(currentOverlay.id, {
        text: 'New Overlay Text',
        zIndex: nextOverlayZIndex(currentOverlay.elements, 20),
      }));
      setStatusText('Added overlay text');
      return;
    }

    if (activeEditorSource.mode === 'theme-editor') {
      const currentTheme = activeEditorSource.meta.theme;
      if (!currentTheme) return;
      if (activeEditorSource.meta.themeType === 'lyric' && activeEditorSource.elements.some((element) => element.type === 'text')) {
        setStatusText('Lyric themes only support the existing lyric text element.');
        return;
      }
      addToSource(placeText(currentTheme.id));
      setStatusText('Added theme text');
      return;
    }

    if (activeEditorSource.mode === 'stage-editor') {
      const currentStage = activeEditorSource.meta.stage;
      if (!currentStage) return;
      addToSource(placeText(currentStage.id));
      setStatusText('Added stage text');
      return;
    }

    const currentSlideId = resolveSlideIdForDirectCreate();
    if (!currentSlideId) return;
    if (activeEditorSource.mode === 'item-editor' && isLyricItem) {
      const existingLyricsText = (slideElementsBySlideId.get(currentSlideId) ?? []).find((element) => {
        return element.slideId === currentSlideId && element.type === 'text' && 'text' in element.payload;
      });
      if (existingLyricsText) {
        setStatusText('Lyrics keep one text element per slide. Edit text in Outline view.');
        return;
      }
    }

    if (activeEditorSource.mode === 'item-editor') {
      addToSource(placeText(currentSlideId));
      setStatusText('Added text element');
      return;
    }

    const fallbackText = createTextElement(currentSlideId, cascadeOverrides(slideElementsBySlideId.get(currentSlideId) ?? []));
    await mutatePatch(() => castApi.createElement({
      slideId: currentSlideId,
      type: 'text',
      x: fallbackText.x,
      y: fallbackText.y,
      width: fallbackText.width,
      height: fallbackText.height,
      zIndex: fallbackText.zIndex,
      layer: fallbackText.layer,
      payload: fallbackText.payload,
    }));
    setStatusText('Added text element');
  }, [activeEditorSource, addToSource, isLyricItem, mutatePatch, placeText, resolveSlideIdForDirectCreate, setStatusText, slideElementsBySlideId]);

  const createShape = useCallback(async () => {
    if (activeEditorSource.mode === 'overlay-editor') {
      const currentOverlay = activeEditorSource.meta.overlay;
      if (!currentOverlay) return;
      addToSource(newOverlayElement(currentOverlay.id, 'shape', 260, 260, 1400, 560, nextOverlayZIndex(currentOverlay.elements, 2), newShapePayload()));
      setStatusText('Added overlay shape');
      return;
    }

    if (activeEditorSource.mode === 'theme-editor') {
      const currentTheme = activeEditorSource.meta.theme;
      if (!currentTheme) return;
      addToSource(newSlideShapeElement(currentTheme.id));
      setStatusText('Added theme shape');
      return;
    }

    if (activeEditorSource.mode === 'stage-editor') {
      const currentStage = activeEditorSource.meta.stage;
      if (!currentStage) return;
      addToSource(newSlideShapeElement(currentStage.id));
      setStatusText('Added stage shape');
      return;
    }

    const currentSlideId = resolveSlideIdForDirectCreate();
    if (!currentSlideId) return;

    if (activeEditorSource.mode === 'item-editor') {
      addToSource(newSlideShapeElement(currentSlideId));
      setStatusText('Added shape element');
      return;
    }

    await mutatePatch(() => castApi.createElement({
      slideId: currentSlideId,
      type: 'shape',
      x: 260,
      y: 260,
      width: 1400,
      height: 560,
      zIndex: 2,
      layer: 'background',
      payload: newShapePayload(),
    }));
    setStatusText('Added shape element');
  }, [activeEditorSource, addToSource, mutatePatch, resolveSlideIdForDirectCreate, setStatusText]);

  const createFromMedia = useCallback(async (asset: MediaAsset, x: number, y: number) => {
    if (activeEditorSource.mode === 'overlay-editor') {
      const currentOverlay = activeEditorSource.meta.overlay;
      if (!currentOverlay) return;
      const elementType = asset.type === 'video' ? 'video' as const : 'image' as const;
      const width = asset.type === 'image' ? 640 : 960;
      const height = asset.type === 'image' ? 360 : 540;
      const payload = asset.type === 'video'
        ? { src: asset.src, autoplay: true, loop: true, muted: false, playbackRate: 1 }
        : { src: asset.src };
      addToSource(newOverlayElement(currentOverlay.id, elementType, x, y, width, height, nextOverlayZIndex(currentOverlay.elements, 10), payload));
      setStatusText(`Added ${asset.type} overlay`);
      return;
    }

    if (activeEditorSource.mode === 'theme-editor') {
      const currentTheme = activeEditorSource.meta.theme;
      if (!currentTheme) return;
      addToSource(newSlideMediaElement(currentTheme.id, asset, x, y));
      setStatusText(`Added ${asset.type} theme element`);
      return;
    }

    if (activeEditorSource.mode === 'stage-editor') {
      const currentStage = activeEditorSource.meta.stage;
      if (!currentStage) return;
      addToSource(newSlideMediaElement(currentStage.id, asset, x, y));
      setStatusText(`Added ${asset.type} stage element`);
      return;
    }

    const currentSlideId = resolveSlideIdForDirectCreate();
    if (!currentSlideId) return;

    if (activeEditorSource.mode === 'item-editor') {
      addToSource(newSlideMediaElement(currentSlideId, asset, x, y));
      setStatusText(`Added ${asset.type} element`);
      return;
    }

    let input: ElementCreateInput;
    if (asset.type === 'image') {
      input = { slideId: currentSlideId, type: 'image', x, y, width: 640, height: 360, zIndex: 10, layer: 'media', payload: { src: asset.src } };
    } else if (asset.type === 'video') {
      input = { slideId: currentSlideId, type: 'video', x, y, width: 960, height: 540, zIndex: 10, layer: 'media', payload: { src: asset.src, autoplay: true, loop: true, muted: false, playbackRate: 1 } };
    } else {
      const audioText = createTextElement(currentSlideId, {
        text: `[AUDIO] ${asset.name}`,
        x,
        y,
        width: 800,
        height: 90,
        zIndex: 12,
        fontSize: 42,
        alignment: 'left',
        weight: '600',
      });
      input = {
        slideId: currentSlideId,
        type: 'text',
        x: audioText.x,
        y: audioText.y,
        width: audioText.width,
        height: audioText.height,
        zIndex: audioText.zIndex,
        layer: audioText.layer,
        payload: audioText.payload,
      };
    }
    await mutatePatch(() => castApi.createElement(input));
    setStatusText(`Added ${asset.type} element`);
  }, [activeEditorSource, addToSource, mutatePatch, resolveSlideIdForDirectCreate, setStatusText]);

  const createOverlay = useCallback(async () => {
    await mutatePatch(() => castApi.createOverlay(getOverlayDefaults({
      animationKind: overlayDefaults.animationKind,
      durationMs: overlayDefaults.durationMs,
      autoClearDurationMs: overlayDefaults.autoClearDurationMs,
    })));
    setStatusText('Created overlay');
  }, [mutatePatch, overlayDefaults.autoClearDurationMs, overlayDefaults.animationKind, overlayDefaults.durationMs, setStatusText]);

  const toggleOverlay = useCallback(async (overlayId: Id, enabled: boolean) => {
    await mutatePatch(() => castApi.setOverlayEnabled(overlayId, enabled));
    setStatusText(enabled ? 'Overlay enabled' : 'Overlay disabled');
  }, [mutatePatch, setStatusText]);

  const importMedia = useCallback(async (files: FileList | readonly File[]) => {
    if (files.length === 0) return;
    let importedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    for (const file of Array.from(files)) {
      const src = resolvePersistentMediaSource(file);
      if (!src) {
        skippedCount += 1;
        continue;
      }
      try {
        await mutatePatch(() => castApi.createMediaAsset({
          name: file.name,
          type: typeFromFile(file),
          src,
        }));
        importedCount += 1;
      } catch (error) {
        // Import copies the file into the app's media library, so it can fail
        // on an unreadable source or a full disk. One bad file must not
        // abandon the rest of the selection.
        console.error('[importMedia] Failed to import media file:', error);
        failedCount += 1;
      }
    }
    if (importedCount > 0 && skippedCount === 0 && failedCount === 0) {
      setStatusText('Media imported');
      return;
    }
    if (importedCount > 0) {
      const problems = [
        failedCount > 0 ? `${failedCount} could not be copied` : null,
        skippedCount > 0 ? `skipped ${skippedCount} without file paths` : null,
      ].filter((part): part is string => part !== null);
      setStatusText(`Imported ${importedCount} media item(s); ${problems.join('; ')}.`);
      return;
    }
    if (failedCount > 0) {
      setStatusText('No media imported. The selected files could not be copied into the media library.');
      return;
    }
    setStatusText('No media imported. Selected files did not expose absolute file paths.');
  }, [mutatePatch, setStatusText]);

  const deleteMedia = useCallback(async (id: Id) => {
    await mutatePatch(() => castApi.deleteMediaAsset(id));
    setStatusText('Media removed');
  }, [mutatePatch, setStatusText]);

  const changeMediaSrc = useCallback(async (id: Id, file: File) => {
    const src = resolvePersistentMediaSource(file);
    if (!src) {
      setStatusText('Media source not updated. Selected file did not expose an absolute file path.');
      return;
    }
    try {
      await mutatePatch(() => castApi.updateMediaAssetSrc(id, src));
    } catch (error) {
      console.error('[changeMediaSrc] Failed to replace media source:', error);
      setStatusText('Media source not updated. The selected file could not be copied into the media library.');
      return;
    }
    setStatusText('Media source updated');
  }, [mutatePatch, setStatusText]);

  return { createText, createShape, createFromMedia, createOverlay, toggleOverlay, importMedia, deleteMedia, changeMediaSrc };
}
