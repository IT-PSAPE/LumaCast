// What the things in a project are called, by id. An agent's arguments and
// changes carry ids; the chat and the questions other apps put to a person
// name the real slide, song or playlist instead.
import type { Id } from '@lumacast/kernel';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import type { Slide } from '@lumacast/composition';
import type { AppSnapshot } from './rpc-results';

export type ObjectKind =
  | 'presentation' | 'lyric' | 'slide' | 'playlist' | 'separator' | 'media'
  | 'overlay' | 'theme' | 'stage' | 'automation' | 'timer' | 'tag';

export interface NamedObject {
  kind: ObjectKind;
  id: Id;
  name: string;
}

type Names = Partial<AppSnapshot> | null | undefined;

const NAMED_TABLES = [
  ['playlists', 'playlist'], ['mediaAssets', 'media'], ['overlays', 'overlay'],
  ['presentationThemes', 'theme'], ['lyricThemes', 'theme'], ['overlayThemes', 'theme'],
  ['stages', 'stage'], ['automations', 'automation'], ['timers', 'timer'], ['slideTags', 'tag'],
] as const;

/** What the slide belongs to: its song or presentation, or the theme, overlay or stage it draws. */
export function slideOwnerId(slide: Slide): Id | null {
  return slide.presentationId ?? slide.lyricId ?? slide.overlayId ?? slide.stageId
    ?? slide.presentationThemeId ?? slide.lyricThemeId ?? slide.overlayThemeId ?? null;
}

/** Ids are unique across tables, so the kind follows from where the id is found. */
export function findObject(names: Names, id: unknown): NamedObject | null {
  if (!names || typeof id !== 'string') return null;
  const presentation = names.presentations?.find((row) => row.id === id);
  if (presentation) return { kind: 'presentation', id, name: presentation.title };
  const lyric = names.lyrics?.find((row) => row.id === id);
  if (lyric) return { kind: 'lyric', id, name: lyric.title };
  const slide = names.slides?.find((row) => row.id === id);
  if (slide) {
    // An overlay, stage or theme is one slide, which nobody knows as "Slide 1".
    const item = slide.presentationId ?? slide.lyricId;
    return item ? { kind: 'slide', id, name: `Slide ${slide.order + 1}` } : findObject(names, slideOwnerId(slide));
  }
  for (const [table, kind] of NAMED_TABLES) {
    const rows: readonly { id: Id; name: string }[] | undefined = names[table];
    const row = rows?.find((candidate) => candidate.id === id);
    if (row) return { kind, id, name: row.name };
  }
  const entry = names.playlistEntries?.find((row) => row.id === id);
  if (entry) return entry.kind === 'separator' ? { kind: 'separator', id, name: entry.label } : findObject(names, getPlaylistEntryItemRef(entry).id);
  return null;
}

/** The song or presentation a slide is in. */
export function findSlideItem(names: Names, slideId: unknown): NamedObject | null {
  const slide = typeof slideId === 'string' ? names?.slides?.find((row) => row.id === slideId) : undefined;
  return slide ? findObject(names, slide.presentationId ?? slide.lyricId) : null;
}
