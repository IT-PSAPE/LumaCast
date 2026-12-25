// What a change looks like to a person: the lines the chat shows under a step.
import type { Id } from '@lumacast/kernel';
import { getPlaylistEntryItemRef, slideElementsText } from '@lumacast/composition';
import type { PlaylistRow, SlideElement } from '@lumacast/composition';
import type { AgentChangeRow } from '@lumacast/agent-model';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { findObject, slideOwnerId } from '@lumacast/protocol';

// The rows also travel back to the model, so they stay small.
const MAX_ROWS = 12;
const MAX_TEXT_LENGTH = 80;

const NAMED_TABLES = [
  'presentations', 'lyrics', 'playlists', 'playlistEntries', 'overlays', 'stages', 'mediaAssets',
  'presentationThemes', 'lyricThemes', 'overlayThemes', 'automations', 'timers', 'slideTags',
] as const;

function clip(value: string): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > MAX_TEXT_LENGTH ? `${line.slice(0, MAX_TEXT_LENGTH - 1).trimEnd()}…` : line;
}

/** Only the lines that differ: a verse with one typo reads as that line. */
function changedLines(before: string, after: string): [string, string] {
  const old = before.split('\n');
  const next = after.split('\n');
  while (old.length > 0 && next.length > 0 && old[0] === next[0]) { old.shift(); next.shift(); }
  while (old.length > 0 && next.length > 0 && old[old.length - 1] === next[next.length - 1]) { old.pop(); next.pop(); }
  return [clip(old.join(' ')), clip(next.join(' '))];
}

/** Hiding text is not removing it. */
function elementText(element: SlideElement): string {
  return slideElementsText([{ ...element, payload: { ...element.payload, visible: true } } as SlideElement]);
}

function collectRows(before: AppSnapshot, patch: SnapshotPatch): AgentChangeRow[] {
  const rows: AgentChangeRow[] = [];
  const after: Partial<AppSnapshot> = patch.upserts;
  const newOwners = new Set<Id>();
  const goneOwners = new Set<Id>();

  // A playlist's rows, or a song's place in one, came or went along with it.
  const follows = (entry: PlaylistRow, owners: Set<Id>) =>
    owners.has(entry.playlistId) || (entry.kind === 'item' && owners.has(getPlaylistEntryItemRef(entry).id));

  for (const table of NAMED_TABLES) {
    for (const { id } of patch.upserts[table] ?? []) {
      const next = findObject(after, id) ?? findObject(before, id);
      const previous = before[table]?.some((row) => row.id === id) ? findObject(before, id) : null;
      if (!previous) newOwners.add(id);
      const entry = after.playlistEntries?.find((row) => row.id === id);
      if (!next || (entry && follows(entry, newOwners))) continue;
      if (!previous) rows.push({ label: clip(next.name) });
      else if (previous.name !== next.name) rows.push({ label: 'Name', before: clip(previous.name), after: clip(next.name) });
    }
    for (const id of patch.deletes[table] ?? []) {
      goneOwners.add(id);
      const entry = before.playlistEntries.find((row) => row.id === id);
      if (entry && follows(entry, goneOwners)) continue;
      const previous = findObject(before, id);
      if (previous) rows.push({ label: clip(previous.name) });
    }
  }

  // Slides that came or went with their song or presentation go without saying.
  const beforeSlides = new Map(before.slides.map((slide) => [slide.id, slide]));
  const slides = new Map([...beforeSlides, ...(after.slides ?? []).map((slide) => [slide.id, slide] as const)]);
  for (const slide of after.slides ?? []) {
    const owner = slideOwnerId(slide);
    if (!beforeSlides.has(slide.id) && !(owner && newOwners.has(owner))) rows.push({ label: `Slide ${slide.order + 1}` });
  }
  for (const id of patch.deletes.slides ?? []) {
    const slide = beforeSlides.get(id);
    const owner = slide && slideOwnerId(slide);
    if (slide && !(owner && goneOwners.has(owner))) rows.push({ label: `Slide ${slide.order + 1}` });
  }

  const beforeElements = new Map(before.slideElements.map((element) => [element.id, element]));
  const texts = (after.slideElements ?? []).flatMap((element) => {
    const slide = slides.get(element.slideId);
    if (!slide) return [];
    const previous = beforeElements.get(element.id);
    const [old, next] = changedLines(previous ? elementText(previous) : '', elementText(element));
    if (old === next) return [];
    const owner = slide.presentationId ?? slide.lyricId ? null : slideOwnerId(slide);
    const label = (owner && (findObject(after, owner) ?? findObject(before, owner))?.name) || `Slide ${slide.order + 1}`;
    return [{ order: slide.order, row: { label: clip(label), ...(previous && old ? { before: old } : {}), after: next } }];
  });
  texts.sort((a, b) => a.order - b.order);
  return [...rows, ...texts.map(({ row }) => row)];
}

/** Never throws: a line that can't be worked out must not fail a change that has been made. */
export function changeRows(before: AppSnapshot, patch: SnapshotPatch): AgentChangeRow[] {
  try {
    return collectRows(before, patch).slice(0, MAX_ROWS);
  } catch {
    return [];
  }
}
