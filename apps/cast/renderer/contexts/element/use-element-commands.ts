import { useCallback } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, MediaAsset, SlideElement } from '@lumacast/composition';
import type { SnapshotPatch } from '@lumacast/protocol';
import type { MediaImportOptions } from '../../types/element-context.types';
import { castMediaSrc, detectMediaFileType, getOverlayDefaults, isMediaFileCandidate } from '../../utils/slides';
import type { HistoryOptions } from '../app-store';
import { commitPatch } from '../committed-patch';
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
import { readableError, wasErrorShown } from '@renderer/runtime/readable-error';

interface CommandsParams {
  activeEditorSource: ActiveEditorSource;
  currentItemRef: ItemRef | null;
  mutatePatch: (action: () => Promise<SnapshotPatch>, history?: HistoryOptions) => Promise<unknown>;
  setStatusText: (text: string) => void;
  pushHistorySnapshot: () => void;
  /** Selects the given elements so a freshly added element shows handles and inspector values. */
  selectElements: (ids: Id[]) => void;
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

    if (activeEditorSource.mode !== 'item-editor') return;
    const currentSlideId = activeEditorSource.meta.slideId;
    if (!currentSlideId) return;
    if (isLyricItem) {
      const existingLyricsText = (slideElementsBySlideId.get(currentSlideId) ?? []).find((element) => {
        return element.slideId === currentSlideId && element.type === 'text' && 'text' in element.payload;
      });
      if (existingLyricsText) {
        setStatusText('Lyrics keep one text element per slide. Edit text in Outline view.');
        return;
      }
    }

    addToSource(placeText(currentSlideId));
    setStatusText('Added text element');
  }, [activeEditorSource, addToSource, isLyricItem, placeText, setStatusText, slideElementsBySlideId]);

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

    if (activeEditorSource.mode !== 'item-editor' || !activeEditorSource.meta.slideId) return;
    addToSource(newSlideShapeElement(activeEditorSource.meta.slideId));
    setStatusText('Added shape element');
  }, [activeEditorSource, addToSource, setStatusText]);

  const createFromMedia = useCallback(async (asset: MediaAsset, x: number, y: number) => {
    if (activeEditorSource.mode === 'overlay-editor') {
      const currentOverlay = activeEditorSource.meta.overlay;
      if (!currentOverlay) return;
      const elementType = asset.type === 'video' ? 'video' as const : 'image' as const;
      const width = asset.type === 'image' ? 640 : 960;
      const height = asset.type === 'image' ? 360 : 540;
      const payload = asset.type === 'video'
        ? { src: asset.src, mediaAssetId: asset.id, autoplay: true, loop: true, muted: false, playbackRate: 1 }
        : { src: asset.src, mediaAssetId: asset.id };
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

    if (activeEditorSource.mode !== 'item-editor' || !activeEditorSource.meta.slideId) return;
    addToSource(newSlideMediaElement(activeEditorSource.meta.slideId, asset, x, y));
    setStatusText(`Added ${asset.type} element`);
  }, [activeEditorSource, addToSource, setStatusText]);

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

  const importMedia = useCallback(async (files: FileList | readonly File[], kind?: MediaAsset['type'], options?: MediaImportOptions): Promise<Id[] | undefined> => {
    if (files.length === 0) return;
    function reportNoImports(message: string) {
      setStatusText(message);
      if (options?.rejectOnNoImports) throw new Error(message);
    }
    let importedCount = 0;
    const importedIds: Id[] = [];
    let skippedCount = 0;
    let unsupportedCount = 0;
    let failedCount = 0;
    let firstFailure: string | null = null;
    for (const file of Array.from(files)) {
      const type = kind ? (isMediaFileCandidate(file, kind) ? kind : null) : detectMediaFileType(file);
      if (!type) {
        unsupportedCount += 1;
        continue;
      }
      try {
        const src = resolvePersistentMediaSource(file);
        if (!src) {
          skippedCount += 1;
          continue;
        }
        const { upserts } = await commitPatch(mutatePatch, () => castApi.createMediaAsset({
          name: file.name,
          type,
          src,
        }), { action: 'Import media', callerShowsFailure: options?.rejectOnNoImports });
        importedCount += 1;
        importedIds.push(...(upserts.mediaAssets ?? []).map((asset) => asset.id));
      } catch (error) {
        // Import copies the file into the app's media library, so it can fail
        // on an unreadable source or a full disk. One bad file must not
        // abandon the rest of the selection.
        console.error('[importMedia] Failed to import media file:', error);
        failedCount += 1;
        if (!wasErrorShown(error)) firstFailure ??= readableError(error);
      }
    }
    if (importedCount > 0 && skippedCount === 0 && unsupportedCount === 0 && failedCount === 0) {
      setStatusText('Media imported');
      return importedIds;
    }
    if (importedCount > 0) {
      const problems = [
        failedCount > 0 ? `${failedCount} could not be imported` : null,
        skippedCount > 0 ? `skipped ${skippedCount} without file paths` : null,
        unsupportedCount > 0 ? `skipped ${unsupportedCount} unsupported file(s)` : null,
      ].filter((part): part is string => part !== null);
      setStatusText(`Imported ${importedCount} media item(s); ${problems.join('; ')}.`);
      return importedIds;
    }
    if (failedCount > 0) {
      reportNoImports(`No media imported. ${firstFailure ?? 'The selected files could not be imported.'}`);
      return;
    }
    if (unsupportedCount > 0) {
      reportNoImports('No media imported. Select supported image, video, or audio files with local paths.');
      return;
    }
    reportNoImports('No media imported. Selected files did not expose absolute file paths.');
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
      await mutatePatch(() => castApi.updateMediaAssetSrc(id, src), { action: 'Replace media' });
    } catch (error) {
      console.error('[changeMediaSrc] Failed to replace media source:', error);
      setStatusText(wasErrorShown(error) ? 'Media source not updated' : `Media source not updated. ${readableError(error)}`);
      return;
    }
    setStatusText('Media source updated');
  }, [mutatePatch, setStatusText]);

  return { createText, createShape, createFromMedia, createOverlay, toggleOverlay, importMedia, deleteMedia, changeMediaSrc };
}
