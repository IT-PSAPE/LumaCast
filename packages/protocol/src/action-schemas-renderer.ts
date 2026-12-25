// Parameter schemas for renderer-executed actions.

import type { Id } from '@lumacast/kernel';
import type { RichRun } from '@lumacast/composition';
import type { ActionWorkbenchMode, ActionSlideBrowserMode, ActionProgramMode, ActionOverlayMode, RendererActionParams } from './action-bindings';
import { s } from './schema';
import type { Schema } from './schema';
import { idSchema, itemRefSchema } from './action-schemas-common';
import { richRunSchema } from './action-schemas-elements';


// ---------------------------------------------------------------------------
// `document.extractText` (main-site, bound to `agentExtractDocumentText`) and
// the seven now-`site: 'renderer'` canvas/render actions (see the module doc
// comment). Field names here are what `./action-bindings`'s
// `RendererActionParams` mirrors for those seven.
// ---------------------------------------------------------------------------

interface ReservedSlideRenderParams {
  slideId: Id;
  width?: number;
  height?: number;
  format?: 'png' | 'jpeg';
}
interface ReservedDocumentExtractTextParams {
  path: string;
  maxChars?: number;
}
interface ReservedElementSetRichTextParams {
  elementId: Id;
  text?: string;
  runs?: RichRun[];
}
interface ReservedElementGroupParams {
  elementIds: Id[];
  name?: string;
}
interface ReservedElementUngroupParams {
  groupId: Id;
}
interface ReservedElementAlignParams {
  elementIds: Id[];
  edge: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';
  to?: 'selection' | 'slide';
}
interface ReservedElementDistributeParams {
  elementIds: Id[];
  axis: 'horizontal' | 'vertical';
}

export const slideRenderSchema = s.object({
  slideId: idSchema,
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  format: s.optional(s.enum(['png', 'jpeg'] as const)),
}) satisfies Schema<ReservedSlideRenderParams>;

export const slideRenderContactSheetSchema = s.object({
  itemRef: s.optional(itemRefSchema),
  slideIds: s.optional(s.array(idSchema)),
  page: s.optional(s.number({ integer: true, min: 1 })),
  columns: s.optional(s.number()),
  thumbnailWidth: s.optional(s.number()),
}) satisfies Schema<RendererActionParams['slide.renderContactSheet']>;

export const previewRenderSchema = s.object({
  items: s.array(s.object({ type: s.enum(['overlay', 'theme', 'stage', 'media'] as const), id: idSchema })),
  second: s.optional(s.number({ min: 0 })).describe('For a video: the time of the frame, in seconds'),
  includeElements: s.optional(s.boolean()),
}) satisfies Schema<RendererActionParams['preview.render']>;

export const outputGetLiveSchema = s.object({
  screen: s.optional(s.enum(['program', 'stage'] as const)),
}) satisfies Schema<RendererActionParams['output.getLive']>;

export const documentExtractTextSchema = s.object({
  path: s.string().describe('Absolute filesystem path to the document'),
  maxChars: s.optional(s.number()),
}) satisfies Schema<ReservedDocumentExtractTextParams>;

export const elementSetRichTextSchema = s.object({
  elementId: idSchema,
  text: s.optional(s.string()),
  runs: s.optional(s.array(richRunSchema)),
}) satisfies Schema<ReservedElementSetRichTextParams>;

export const elementGroupSchema = s.object({
  elementIds: s.array(idSchema),
  name: s.optional(s.string()),
}) satisfies Schema<ReservedElementGroupParams>;

export const elementUngroupSchema = s.object({ groupId: idSchema }) satisfies Schema<ReservedElementUngroupParams>;

export const elementAlignSchema = s.object({
  elementIds: s.array(idSchema),
  edge: s.enum(['left', 'centerX', 'right', 'top', 'centerY', 'bottom'] as const),
  to: s.optional(s.enum(['selection', 'slide'] as const)),
}) satisfies Schema<ReservedElementAlignParams>;

export const elementDistributeSchema = s.object({
  elementIds: s.array(idSchema),
  axis: s.enum(['horizontal', 'vertical'] as const),
}) satisfies Schema<ReservedElementDistributeParams>;

// ---------------------------------------------------------------------------
// Renderer-site actions. Typed directly against `RendererActionParams`
// (`./action-bindings`) so a drift there fails to compile here too.
// ---------------------------------------------------------------------------

const overlayModeSchema = s.enum(['single', 'multiple'] as const satisfies readonly ActionOverlayMode[]);
const workbenchModeSchema = s.enum([
  'show',
  'stream',
  'item-editor',
  'overlay-editor',
  'theme-editor',
  'stage-editor',
  'automation-editor',
  'settings',
] as const satisfies readonly ActionWorkbenchMode[]);
const slideBrowserModeSchema = s.enum(['grid', 'list'] as const satisfies readonly ActionSlideBrowserMode[]);
const programModeSchema = s.enum(['single', 'all'] as const satisfies readonly ActionProgramMode[]);

export const slideActivateSchema = s.object({
  slideId: s.optional(idSchema),
  index: s.optional(s.number({ min: 0 }).describe('0-based index within the currently loaded item')),
}) satisfies Schema<RendererActionParams['slide.activate']>;

export const slideJumpToSchema = s.object({
  index: s.number({ min: 0 }).describe('0-based index within the currently loaded item'),
}) satisfies Schema<RendererActionParams['slide.jumpTo']>;

export const slideSelectSchema = s.object({
  slideId: s.optional(idSchema),
  index: s.optional(s.number({ min: 0 }).describe('0-based index within the currently loaded item')),
}) satisfies Schema<RendererActionParams['slide.select']>;

export const slideSelectRangeSchema = s.object({
  fromIndex: s.number({ min: 0 }).describe('0-based'),
  toIndex: s.number({ min: 0 }).describe('0-based'),
}) satisfies Schema<RendererActionParams['slide.selectRange']>;

export const overlayActivateSchema = s.object({ overlayId: idSchema }) satisfies Schema<RendererActionParams['overlay.activate']>;
export const overlayClearSchema = s.object({ overlayId: idSchema }) satisfies Schema<RendererActionParams['overlay.clear']>;
export const overlaySetModeSchema = s.object({ mode: overlayModeSchema }) satisfies Schema<RendererActionParams['overlay.setMode']>;
export const mediaLayerSetSchema = s.object({ assetId: idSchema }) satisfies Schema<RendererActionParams['mediaLayer.set']>;

export const videoArmSchema = s.object({ assetId: idSchema }) satisfies Schema<RendererActionParams['video.arm']>;
export const videoSeekSchema = s.object({ seconds: s.number().describe('Seek target in seconds from the start') }) satisfies Schema<RendererActionParams['video.seek']>;
export const videoSetVolumeSchema = s.object({ volume: s.number({ min: 0, max: 1 }).describe('0 (silent) to 1 (full volume)') }) satisfies Schema<RendererActionParams['video.setVolume']>;

export const audioArmSchema = s.object({ assetId: idSchema }) satisfies Schema<RendererActionParams['audio.arm']>;
export const audioSeekSchema = s.object({ seconds: s.number().describe('Seek target in seconds from the start') }) satisfies Schema<RendererActionParams['audio.seek']>;
export const audioSetVolumeSchema = s.object({ volume: s.number({ min: 0, max: 1 }).describe('0 (silent) to 1 (full volume)') }) satisfies Schema<RendererActionParams['audio.setVolume']>;

export const stageArmSchema = s.object({ stageId: idSchema }) satisfies Schema<RendererActionParams['stage.arm']>;
export const timerStartSchema = s.object({ timerId: idSchema }) satisfies Schema<RendererActionParams['timer.start']>;
export const timerStopSchema = s.object({ timerId: idSchema }) satisfies Schema<RendererActionParams['timer.stop']>;
export const timerResetSchema = s.object({ timerId: idSchema }) satisfies Schema<RendererActionParams['timer.reset']>;
export const automationRunSchema = s.object({ automationId: idSchema }) satisfies Schema<RendererActionParams['automation.run']>;
export const cueRunSchema = s.object({ cueId: idSchema }) satisfies Schema<RendererActionParams['cue.run']>;

export const workbenchSetModeSchema = s.object({ mode: workbenchModeSchema }) satisfies Schema<RendererActionParams['workbench.setMode']>;
export const workbenchTogglePanelSchema = s.object({
  splitId: s.string(),
  paneId: s.string(),
}) satisfies Schema<RendererActionParams['workbench.togglePanel']>;
export const workbenchSetSlideBrowserModeSchema = s.object({ mode: slideBrowserModeSchema }) satisfies Schema<RendererActionParams['workbench.setSlideBrowserMode']>;
export const workbenchSetProgramModeSchema = s.object({ mode: programModeSchema }) satisfies Schema<RendererActionParams['workbench.setProgramMode']>;

export const navigationSelectPlaylistSchema = s.object({ playlistId: idSchema }) satisfies Schema<RendererActionParams['navigation.selectPlaylist']>;
export const navigationSelectPlaylistEntrySchema = s.object({ entryId: idSchema }) satisfies Schema<RendererActionParams['navigation.selectPlaylistEntry']>;
export const navigationBrowseItemSchema = s.object({ ref: itemRefSchema }) satisfies Schema<RendererActionParams['navigation.browseItem']>;

export const elementSelectSchema = s.object({ elementId: idSchema }) satisfies Schema<RendererActionParams['element.select']>;
export const elementSelectManySchema = s.object({ elementIds: s.array(idSchema) }) satisfies Schema<RendererActionParams['element.selectMany']>;
export const elementNudgeSchema = s.object({
  dx: s.number().describe('Horizontal offset in px'),
  dy: s.number().describe('Vertical offset in px'),
}) satisfies Schema<RendererActionParams['element.nudge']>;
export const elementOptionalTargetSchema = s.object({
  elementId: s.optional(idSchema.describe('Omit to reorder the current selection')),
});
export const elementToggleVisibilitySchema = s.object({ elementId: idSchema }) satisfies Schema<RendererActionParams['element.toggleVisibility']>;
export const elementToggleLockSchema = s.object({ elementId: idSchema }) satisfies Schema<RendererActionParams['element.toggleLock']>;
export const elementRenameSchema = s.object({
  elementId: idSchema,
  name: s.string(),
}) satisfies Schema<RendererActionParams['element.rename']>;