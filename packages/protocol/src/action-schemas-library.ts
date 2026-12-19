// Overlay, theme, stage, playlist, item, slide and media parameter schemas.

import type { Id } from '@lumacast/kernel';
import type { ThemeOwnerType, MediaAssetType, OverlayAnimation } from '@lumacast/composition';
import { s } from './schema';
import type { Schema } from './schema';
import type { SlideCreateInput, SlideNotesUpdateInput, SlideOrderUpdateInput, ItemListInput, ItemGetInput, LyricBlankSlidesUpdateInput, MediaAssetListInput, ThemeListInput, PlaylistGetInput, SlideGetInput } from './rpc-inputs';
import { PLAYLIST_ICON_MAX_LENGTH } from './rpc-inputs';
import type { ItemCreateInput, ItemDuplicateInput } from './ipc';
import { agentSlideBackgroundSchema, agentSlideElementSchema } from './action-schemas-elements';
import type { AgentSlideBackground, AgentSlideElement } from './action-schemas-elements';
import { MOVE_DIRECTION_VALUES, idSchema, itemRefSchema, itemTypeSchema, mediaAssetTypeSchema, themeOwnerTypeSchema } from './action-schemas-common';


// ---------------------------------------------------------------------------
// Overlays / themes / stages (agent-facing: `elements`/`background` reuse
// the agent-ized element and background schemas above).
// ---------------------------------------------------------------------------

const OVERLAY_ANIMATION_KIND_VALUES = ['none', 'dissolve', 'fade', 'pulse'] as const satisfies readonly OverlayAnimation['kind'][];

const overlayAnimationSchema = s.object({
  kind: s.enum(OVERLAY_ANIMATION_KIND_VALUES),
  durationMs: s.number(),
  autoClearDurationMs: s.optional(s.nullable(s.number())),
}) satisfies Schema<OverlayAnimation>;

export interface AgentOverlayCreateInput {
  name: string;
  elements?: AgentSlideElement[];
  animation?: OverlayAnimation;
}
export interface AgentOverlayUpdateInput {
  id: Id;
  name?: string;
  elements?: AgentSlideElement[];
  animation?: OverlayAnimation;
}

export const overlayCreateSchema = s.object({
  name: s.string(),
  elements: s.optional(s.array(agentSlideElementSchema)),
  animation: s.optional(overlayAnimationSchema),
}) satisfies Schema<AgentOverlayCreateInput>;

export const overlayUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  elements: s.optional(s.array(agentSlideElementSchema)),
  animation: s.optional(overlayAnimationSchema),
}) satisfies Schema<AgentOverlayUpdateInput>;

export interface AgentThemeCreateInput {
  name: string;
  themeType: ThemeOwnerType;
  width?: number;
  height?: number;
  background?: AgentSlideBackground | null;
  elements?: AgentSlideElement[];
}
export interface AgentThemeUpdateInput {
  id: Id;
  themeType: ThemeOwnerType;
  name?: string;
  width?: number;
  height?: number;
  background?: AgentSlideBackground | null;
  elements?: AgentSlideElement[];
}

export const themeCreateSchema = s.object({
  name: s.string(),
  themeType: themeOwnerTypeSchema,
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  background: s.optional(s.nullable(agentSlideBackgroundSchema)),
  elements: s.optional(s.array(agentSlideElementSchema)),
}) satisfies Schema<AgentThemeCreateInput>;

export const themeUpdateSchema = s.object({
  id: idSchema,
  themeType: themeOwnerTypeSchema.describe('Which of the three per-owner theme tables this id lives in'),
  name: s.optional(s.string()),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  background: s.optional(s.nullable(agentSlideBackgroundSchema)),
  elements: s.optional(s.array(agentSlideElementSchema)),
}) satisfies Schema<AgentThemeUpdateInput>;

export interface AgentStageCreateInput {
  name: string;
  width?: number;
  height?: number;
  elements?: AgentSlideElement[];
}
export interface AgentStageUpdateInput {
  id: Id;
  name?: string;
  width?: number;
  height?: number;
  elements?: AgentSlideElement[];
}

export const stageCreateSchema = s.object({
  name: s.string(),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  elements: s.optional(s.array(agentSlideElementSchema)),
}) satisfies Schema<AgentStageCreateInput>;

export const stageUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  elements: s.optional(s.array(agentSlideElementSchema)),
}) satisfies Schema<AgentStageUpdateInput>;

// ---------------------------------------------------------------------------
// Playlists / separators / items
// ---------------------------------------------------------------------------

export const playlistCreateSchema = s.object({ name: s.string() });
export const playlistRenameSchema = s.object({ id: idSchema, name: s.string() });
export const playlistSetIconSchema = s.object({
  id: idSchema,
  icon: s.nullable(s.string({ minLength: 1, maxLength: PLAYLIST_ICON_MAX_LENGTH })).describe('A kebab-case icon name (for example calendar-blank or hands-praying), or null to clear back to the default list icon'),
});
export const playlistDeleteSchema = s.object({ id: idSchema });
export const playlistSetOrderSchema = s.object({
  playlistId: idSchema,
  newOrder: s.number().describe('0-based target position among all playlists'),
});
export const playlistGetSchema = s.object({ id: idSchema }) satisfies Schema<PlaylistGetInput>;
export const playlistAddItemSchema = s.object({
  playlistId: idSchema,
  itemRef: itemRefSchema,
  position: s.optional(s.number().describe('0-based row position; appends to the end when omitted')),
});
export const playlistMoveRowSchema = s.object({
  rowId: idSchema.describe('The row id (an item entry or a separator), not the item id'),
  newOrder: s.number().describe("0-based target position within the playlist's flat row list"),
});
export const playlistRemoveRowSchema = s.object({ rowId: idSchema });

export const separatorCreateSchema = s.object({ playlistId: idSchema, label: s.string() });
export const separatorRenameSchema = s.object({ id: idSchema, label: s.string() });
export const separatorSetColorSchema = s.object({
  id: idSchema,
  colorKey: s.nullable(s.string()).describe('A color key, or null to clear back to the default'),
});

export const itemCreateSchema = s.object({
  type: itemTypeSchema,
  title: s.optional(s.string()),
  themeId: s.optional(s.nullable(idSchema)),
  playlistId: s.optional(s.nullable(idSchema).describe('Attach the new item to this playlist at creation time')),
  position: s.optional(s.number().describe('0-based row position within playlistId; appends when omitted')),
  blankSlideMode: s.optional(s.enum(['none', 'start', 'end', 'both'] as const).describe('Lyrics only: runtime blank slides at neither end, the start, the end, or both')),
}) satisfies Schema<ItemCreateInput>;

export const itemDuplicateSchema = s.object({
  type: s.enum(['presentation', 'lyric'] as const),
  id: idSchema,
}) satisfies Schema<ItemDuplicateInput>;

export const itemRenameSchema = s.object({ ref: itemRefSchema, title: s.string() });
export const itemMoveSchema = s.object({ ref: itemRefSchema, direction: s.enum(MOVE_DIRECTION_VALUES) });
export const itemDeleteSchema = s.object({ ref: itemRefSchema });

export const itemListSchema = s.object({
  type: s.optional(itemTypeSchema),
  query: s.optional(s.string().describe('Case-insensitive substring match on title')),
  limit: s.optional(s.number({ min: 0 }).describe('Defaults to 100, capped at 500')),
  offset: s.optional(s.number({ min: 0 })),
}) satisfies Schema<ItemListInput>;

export const itemGetSchema = s.object({
  ref: itemRefSchema,
  includeSlides: s.optional(s.boolean()),
  includeElements: s.optional(s.boolean().describe('Has no effect unless includeSlides is also true')),
}) satisfies Schema<ItemGetInput>;

export const itemApplyThemeSchema = s.object({ themeId: idSchema, itemRef: itemRefSchema });
export const itemDetachThemeSchema = s.object({ itemRef: itemRefSchema });
export const lyricBlankSlidesSchema = s.object({
  lyricId: idSchema,
  mode: s.enum(['none', 'start', 'end', 'both'] as const),
}) satisfies Schema<LyricBlankSlidesUpdateInput>;

// ---------------------------------------------------------------------------
// Slides
// ---------------------------------------------------------------------------

export const slideCreateSchema = s.object({
  presentationId: s.optional(s.nullable(idSchema).describe('Owning presentation; exactly one of presentationId/lyricId should be set')),
  lyricId: s.optional(s.nullable(idSchema)),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
}) satisfies Schema<SlideCreateInput>;

export const slideDuplicateSchema = s.object({ slideId: idSchema });
export const slideDeleteSchema = s.object({ slideId: idSchema });

export const slideSetOrderSchema = s.object({
  slideId: idSchema,
  newOrder: s.number().describe("0-based target position within the slide's item"),
}) satisfies Schema<SlideOrderUpdateInput>;

export const slideUpdateNotesSchema = s.object({
  slideId: idSchema,
  notes: s.string(),
}) satisfies Schema<SlideNotesUpdateInput>;

export const slideGetSchema = s.object({
  slideId: idSchema,
  includeElements: s.optional(s.boolean()),
}) satisfies Schema<SlideGetInput>;

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

/** Agent-facing: not `MediaAssetCreateInput` — `path` is a filesystem path the dispatcher turns into a managed-media `src` token before calling `createMediaAsset`. */
export interface AgentMediaImportParams {
  path: string;
  name?: string;
  type?: MediaAssetType;
}
/** Agent-facing: not `{id, src}` — `path` is a filesystem path the dispatcher turns into a managed-media `src` token before calling `updateMediaAssetSrc`. */
export interface AgentMediaReplaceSourceParams {
  id: Id;
  path: string;
}

export const mediaImportSchema = s.object({
  path: s.string().describe('Absolute filesystem path to the media file to import'),
  name: s.optional(s.string()),
  type: s.optional(mediaAssetTypeSchema),
}) satisfies Schema<AgentMediaImportParams>;

export const mediaReplaceSourceSchema = s.object({
  id: idSchema,
  path: s.string().describe('Absolute filesystem path to the replacement media file'),
}) satisfies Schema<AgentMediaReplaceSourceParams>;

export const mediaDeleteSchema = s.object({ id: idSchema });
export const mediaEnsureDerivativeSchema = s.object({ assetId: idSchema });

export const mediaListSchema = s.object({
  type: s.optional(mediaAssetTypeSchema),
  query: s.optional(s.string().describe('Case-insensitive substring match on name')),
  limit: s.optional(s.number({ min: 0 }).describe('Defaults to 100, capped at 500')),
  offset: s.optional(s.number({ min: 0 })),
}) satisfies Schema<MediaAssetListInput>;

// ---------------------------------------------------------------------------
// Overlays / themes / stages: simple positional actions
// ---------------------------------------------------------------------------

export const overlaySetEnabledSchema = s.object({ overlayId: idSchema, enabled: s.boolean() });
export const overlayDeleteSchema = s.object({ overlayId: idSchema });
export const overlaySetOrderSchema = s.object({ overlayId: idSchema, newOrder: s.number().describe('0-based target position in the overlay list') });
export const overlayApplyThemeSchema = s.object({ themeId: idSchema, overlayId: idSchema });

export const themeDeleteSchema = s.object({
  themeId: idSchema,
  themeType: themeOwnerTypeSchema.describe('Which of the three per-owner theme tables themeId lives in'),
});
export const themeSetOrderSchema = s.object({
  themeId: idSchema,
  themeType: themeOwnerTypeSchema,
  newOrder: s.number().describe("0-based target position within themeType's theme list"),
});
export const themeSyncLinkedItemsSchema = s.object({
  themeId: idSchema,
  itemType: itemTypeSchema.describe('Which item table to re-apply the theme to (overlay themes have no linked items)'),
});
export const themeListSchema = s.object({ ownerType: s.optional(themeOwnerTypeSchema) }) satisfies Schema<ThemeListInput>;

export const stageDeleteSchema = s.object({ stageId: idSchema });
export const stageDuplicateSchema = s.object({ stageId: idSchema });
export const stageSetOrderSchema = s.object({ stageId: idSchema, newOrder: s.number().describe('0-based target position in the stage list') });

// ---------------------------------------------------------------------------
// Automation defs: simple positional actions
// ---------------------------------------------------------------------------

export const cueDeleteSchema = s.object({ id: idSchema });
export const automationDeleteSchema = s.object({ id: idSchema });
export const automationSetOrderSchema = s.object({ automationId: idSchema, newOrder: s.number().describe('0-based target position in the automation list') });
export const triggerBindingDeleteSchema = s.object({ id: idSchema });
export const scheduleDeleteSchema = s.object({ id: idSchema });