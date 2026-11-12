import { useCallback, useMemo, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { LyricBlankSlideMode, SlideElement } from '@lumacast/composition';
import type { ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import type { Block } from '../../components/form/doc-editor';
import { useCast } from '../../contexts/app-context';
import { useNavigation } from '../../contexts/navigation-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { useSlides } from '../../contexts/slide-context';
import { slideTextDetails, sortSlides } from '../../utils/slides';
import { buildLyricTextElement, normalizeLyricText } from './lyric-text-utils';
import { groupBlocksForSlides } from './lyric-slide-grouping';
import { loadMeasureFont, type LyricLayoutConfig } from './lyric-layout-config';
import { castApi } from '@renderer/runtime/cast-gateway';

function findTextElement(elements: SlideElement[]): SlideElement | null {
  return elements.find((element) => element.type === 'text' && 'text' in element.payload) ?? null;
}

interface UseLyricEditorSaveArgs {
  isOpen: boolean;
  onClose: () => void;
  config: LyricLayoutConfig;
}

export function useLyricEditorSave({ isOpen, onClose, config }: UseLyricEditorSaveArgs) {
  const { currentItem, currentItemRef } = useNavigation();
  const { slides } = useSlides();
  const { slideElementsBySlideId } = useProjectContent();
  const { mutatePatch, runOperation, setStatusText } = useCast();
  const [isSaving, setIsSaving] = useState(false);
  const isLyric = currentItemRef?.type === 'lyric';
  const storedSlides = useMemo(() => slides.filter((slide) => !slide.runtimeBlank), [slides]);

  const initialBlocks = useMemo<Block[]>(() => {
    if (!isOpen || !currentItem || !isLyric) return [];
    return storedSlides.map((slide) => ({
      id: slide.id,
      content: slideTextDetails(slideElementsBySlideId.get(slide.id) ?? []).text,
    }));
  }, [isOpen, currentItem, isLyric, slideElementsBySlideId, storedSlides]);

  const saveBlocks = useCallback(async (blocks: Block[], options?: { skipGrouping?: boolean; blankSlideMode?: LyricBlankSlideMode }) => {
    if (!currentItem || !isLyric) return;

    setIsSaving(true);

    try {
      await runOperation('Saving lyrics...', async () => {
        await loadMeasureFont(config);

        const lyricId = currentItem.id;
        const knownSlideIds = new Set(storedSlides.map((slide) => slide.id));
        const currentOrderIds = storedSlides.map((slide) => slide.id);
        let workingOrderIds = [...currentOrderIds];
        const grouped = (options?.skipGrouping ? blocks : groupBlocksForSlides(blocks, { config }))
          .map((block) => ({ id: block.id, content: normalizeLyricText(block.content) }));

        const createdSlideIds: Id[] = [];
        const resolvedSlideIds: Id[] = [];
        const elementUpdates: ElementUpdateInput[] = [];
        const elementCreates: ElementCreateInput[] = [];

        const planWrites = (slideId: Id, text: string, elements: SlideElement[]) => {
          const textElement = findTextElement(elements);
          if (!textElement || !('text' in textElement.payload)) {
            if (text.length > 0) elementCreates.push(buildLyricTextElement(slideId, text, config));
            return;
          }
          const currentText = String(textElement.payload.text ?? '');
          if (currentText === text) return;
          elementUpdates.push({ id: textElement.id, payload: { ...textElement.payload, text } });
        };

        for (const block of grouped) {
          if (knownSlideIds.has(block.id)) {
            resolvedSlideIds.push(block.id);
            planWrites(block.id, block.content, slideElementsBySlideId.get(block.id) ?? []);
            continue;
          }
          const snapshot = await mutatePatch(() => castApi.createSlide({ lyricId }));
          workingOrderIds = sortSlides(snapshot.slides.filter((slide) => slide.lyricId === lyricId))
            .map((slide) => slide.id);
          const freshCandidates = sortSlides(snapshot.slides.filter((slide) =>
            slide.lyricId === lyricId
            && !knownSlideIds.has(slide.id)
            && !createdSlideIds.includes(slide.id),
          ));
          const nextSlide = freshCandidates[0]
            ?? snapshot.slides
              .filter((slide) => slide.lyricId === lyricId)
              .sort((left, right) => right.order - left.order)
              .at(0);
          if (!nextSlide) throw new Error('Unable to create lyric slide.');
          createdSlideIds.push(nextSlide.id);
          resolvedSlideIds.push(nextSlide.id);
          planWrites(
            nextSlide.id,
            block.content,
            snapshot.slideElements.filter((element) => element.slideId === nextSlide.id),
          );
        }

        const finalSlideIds = new Set(resolvedSlideIds);
        const removedSlideIds = currentOrderIds.filter((id) => !finalSlideIds.has(id));

        if (elementUpdates.length > 0) {
          await mutatePatch(() => castApi.updateElementsBatch(elementUpdates));
        }
        if (elementCreates.length > 0) {
          await mutatePatch(() => castApi.createElementsBatch(elementCreates));
        }
        for (const slideId of removedSlideIds) {
          const snapshot = await mutatePatch(() => castApi.deleteSlide(slideId));
          workingOrderIds = sortSlides(snapshot.slides.filter((slide) => slide.lyricId === lyricId))
            .map((slide) => slide.id);
        }
        for (const [index, slideId] of resolvedSlideIds.entries()) {
          if (workingOrderIds[index] === slideId) continue;
          await mutatePatch(() => castApi.setSlideOrder({ slideId, newOrder: index }));
          const currentIndex = workingOrderIds.indexOf(slideId);
          if (currentIndex >= 0) workingOrderIds.splice(currentIndex, 1);
          workingOrderIds.splice(index, 0, slideId);
        }

        const currentBlankSlideMode = 'blankSlideMode' in currentItem ? currentItem.blankSlideMode ?? 'none' : 'none';
        const nextBlankSlideMode = options?.blankSlideMode;
        if (nextBlankSlideMode !== undefined && nextBlankSlideMode !== currentBlankSlideMode) {
          await mutatePatch(() => castApi.setLyricBlankSlides({ lyricId, mode: nextBlankSlideMode }));
        }

        setStatusText('Saved lyrics');
        onClose();
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save lyrics.';
      setStatusText(message);
    } finally {
      setIsSaving(false);
    }
  }, [config, currentItem, isLyric, mutatePatch, onClose, runOperation, setStatusText, slideElementsBySlideId, storedSlides]);

  return { initialBlocks, saveBlocks, isSaving };
}
