// Domain primitives (#153, split from app/core/types.ts; #219 item-model
// refactor decision D1): the two independent item entities — Presentation,
// Lyric — plus the discriminant types code uses to describe "one of
// the two" without resurrecting a union. There is no shared exported base
// interface and no union entity: the two are separate tables in practice
// and separate, independent interfaces here.
import type { Id } from '@lumacast/kernel';

export type ItemType = 'presentation' | 'lyric';

export type LyricBlankSlideMode = 'none' | 'start' | 'end' | 'both';

// #219 decision D2: the set of owner types a theme can belong to. Items
// (presentation/lyric) plus overlays, which own a theme outside the
// item model. This lives here (not in ./theme.ts) because it exists purely
// to answer a project rule — which owner type each theme family belongs to
// — not a composition concern.
export type ThemeOwnerType = ItemType | 'overlay';

/**
 * A typed pointer to one of the two items: `type` says which table/map to
 * resolve `id` against. Used wherever code structurally needs "one of
 * presentation | lyric" — selection, playback arming, automation scope
 * contexts, drag payloads — without merging the two id spaces into one.
 */
export interface ItemRef {
  type: ItemType;
  id: Id;
}

export interface Presentation {
  id: Id;
  title: string;
  themeId?: Id | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface Lyric {
  id: Id;
  title: string;
  themeId?: Id | null;
  blankSlideMode?: LyricBlankSlideMode;
  order: number;
  createdAt: string;
  updatedAt: string;
}
