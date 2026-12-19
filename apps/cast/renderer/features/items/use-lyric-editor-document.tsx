import { useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { LyricBlankSlideMode } from '@lumacast/composition';
import type { LyricSaveInput } from '@lumacast/protocol';
import { lyricSaveRevision } from '@lumacast/protocol';
import type { Block } from '../../components/form/doc-editor';
import { useNavigation } from '../../contexts/navigation-context';
import { useProjectContent } from '../../contexts/use-project-content';
import {
  DEFAULT_LINES_PER_SLIDE,
  MAX_LINES_PER_SLIDE,
  MIN_LINES_PER_SLIDE,
  commonLinesPerSlide,
} from '../../utils/lyric-lines';
import { slideTextDetails } from '../../utils/slides';
import { normalizeLyricText } from './lyric-slide-preview';

export const LYRIC_LINES_STORAGE_KEY = 'lumacast.lyric-lines-per-slide';
export const NEW_LYRIC_TITLE = 'New Lyric';

export type LyricEditorMode = 'new' | 'edit';

function isLinesPerSlide(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_LINES_PER_SLIDE && value <= MAX_LINES_PER_SLIDE;
}

/** The lines per slide used last, else the default. */
export function readStoredLinesPerSlide(): number {
  try {
    const stored = Number(window.localStorage.getItem(LYRIC_LINES_STORAGE_KEY));
    return isLinesPerSlide(stored) ? stored : DEFAULT_LINES_PER_SLIDE;
  } catch {
    return DEFAULT_LINES_PER_SLIDE;
  }
}

export function storeLinesPerSlide(lines: number): void {
  if (!isLinesPerSlide(lines)) return;
  try {
    window.localStorage.setItem(LYRIC_LINES_STORAGE_KEY, String(lines));
  } catch {
    // Remembering the choice is best effort.
  }
}

export function blankSlideModeOf(atStart: boolean, atEnd: boolean): LyricBlankSlideMode {
  if (atStart && atEnd) return 'both';
  if (atStart) return 'start';
  if (atEnd) return 'end';
  return 'none';
}

export function blankSlideCount(mode: LyricBlankSlideMode): number {
  return mode === 'both' ? 2 : mode === 'none' ? 0 : 1;
}

/** What the editor starts from. Read once per opening, so later changes elsewhere never move it. */
export interface LyricEditorOpening {
  /** The song being edited; null for a new one. */
  lyricId: Id | null;
  title: string;
  themeId: string;
  blankSlideMode: LyricBlankSlideMode;
  blocks: Block[];
  linesPerSlide: number;
  /** Ids of the song's stored slides. A block with another id is a new slide. */
  storedSlideIds: ReadonlySet<string>;
  /** The stored lyric revision, before any edits. */
  revision: string | null;
  /** Slides whose first text element contains rich text. */
  richTextSlideIds: ReadonlySet<string>;
  /** The first resolved text element for each slide, including derived theme elements. */
  textElementIdsBySlideId: ReadonlyMap<string, string>;
}

export function useLyricEditorOpening(mode: LyricEditorMode): LyricEditorOpening {
  const { currentItem, currentItemRef } = useNavigation();
  const { slidesForItemRef, slideElementsBySlideId, liveSlideElementsBySlideId } = useProjectContent();

  const [opening] = useState<LyricEditorOpening>(() => {
    if (mode === 'new' || !currentItem || currentItemRef?.type !== 'lyric') {
      return {
        lyricId: null,
        title: '',
        themeId: '',
        blankSlideMode: 'none',
        blocks: [],
        linesPerSlide: readStoredLinesPerSlide(),
        storedSlideIds: new Set(),
        revision: null,
        richTextSlideIds: new Set(),
        textElementIdsBySlideId: new Map(),
      };
    }
    const stored = slidesForItemRef(currentItemRef).filter((slide) => !slide.runtimeBlank);
    const textElementIdsBySlideId = new Map<string, string>();
    const richTextSlideIds = new Set<string>();
    const blocks = stored.map((slide) => {
      const { text, textElement } = slideTextDetails(liveSlideElementsBySlideId.get(slide.id) ?? []);
      if (textElement) textElementIdsBySlideId.set(slide.id, textElement.id);
      if (textElement && (('format' in textElement.payload && textElement.payload.format === 'rich') || 'richBody' in textElement.payload)) {
        richTextSlideIds.add(slide.id);
      }
      return { id: slide.id, content: text };
    });
    return {
      lyricId: currentItem.id,
      title: currentItem.title,
      themeId: currentItem.themeId ?? '',
      blankSlideMode: 'blankSlideMode' in currentItem ? currentItem.blankSlideMode ?? 'none' : 'none',
      blocks,
      linesPerSlide: commonLinesPerSlide(blocks.map((block) => block.content)),
      storedSlideIds: new Set(stored.map((slide) => slide.id)),
      revision: lyricSaveRevision(currentItem, stored, slideElementsBySlideId),
      richTextSlideIds,
      textElementIdsBySlideId,
    };
  });
  return opening;
}

export interface LyricSaveFields {
  name: string;
  themeId: string;
  blankSlideMode: LyricBlankSlideMode;
  playlistId: string;
  position: string;
}

/** The whole song as `saveLyric` takes it: every slide in order, stored ones with their id. */
export function buildLyricSaveInput(opening: LyricEditorOpening, fields: LyricSaveFields, blocks: readonly Block[]): LyricSaveInput {
  const originalText = new Map(opening.blocks.map((block) => [block.id, block.content]));
  const slides = blocks.map((block) => {
    if (opening.storedSlideIds.has(block.id) && originalText.get(block.id) === block.content) return { id: block.id };
    const text = normalizeLyricText(block.content);
    if (!opening.storedSlideIds.has(block.id)) return { text };
    const textElementId = fields.themeId === opening.themeId ? opening.textElementIdsBySlideId.get(block.id) : undefined;
    return { id: block.id, text, ...(textElementId ? { textElementId } : {}) };
  });
  const title = fields.name.trim() || opening.title || NEW_LYRIC_TITLE;
  const input: LyricSaveInput = {
    title,
    themeId: fields.themeId ? (fields.themeId as Id) : null,
    blankSlideMode: fields.blankSlideMode,
    slides,
  };
  if (opening.lyricId) return { ...input, lyricId: opening.lyricId, expectedRevision: opening.revision ?? undefined };
  if (!fields.playlistId) return input;
  return {
    ...input,
    playlistId: fields.playlistId as Id,
    ...(fields.position ? { position: Number(fields.position) } : {}),
  };
}

/** Changes that delete a stored slide or replace its rich text with plain text. */
export function destructiveLyricChanges(opening: Pick<LyricEditorOpening, 'blocks' | 'richTextSlideIds'>, blocks: readonly Block[]): { removed: number; richTextReplaced: number } {
  const current = new Map(blocks.map((block) => [block.id, block.content]));
  let removed = 0;
  let richTextReplaced = 0;
  for (const block of opening.blocks) {
    if (!current.has(block.id)) removed += 1;
    else if (opening.richTextSlideIds.has(block.id) && current.get(block.id) !== block.content) richTextReplaced += 1;
  }
  return { removed, richTextReplaced };
}

/** True when the blocks differ from the ones the editor opened with, in text, order or ids. */
export function blocksChanged(opening: readonly Block[], current: readonly Block[]): boolean {
  return opening.length !== current.length
    || opening.some((block, index) => block.id !== current[index].id || block.content !== current[index].content);
}

export function hasLyricText(blocks: readonly Block[]): boolean {
  return blocks.some((block) => block.content.trim().length > 0);
}
