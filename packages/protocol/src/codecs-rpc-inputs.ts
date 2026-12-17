// RPC input decoders for primitive args, windows, slides, elements, media, themes, stages, tags, timers and items.

import { SLIDE_TAG_COLOR_KEYS } from '@lumacast/composition';
import type { SlideTag, ItemRef, ItemType, Timer, TimerFormat, TimerKind, TimerThreshold } from '@lumacast/composition';
import type { BundleExportOptions, ElementCreateInput, ElementUpdateInput, ExportTextFileInput, ItemListInput, ItemGetInput, MediaAssetCreateInput, MediaAssetListInput, OverlayCreateInput, OverlayUpdateInput, PlaylistGetInput, SearchContentInput, SlideBackgroundUpdateInput, SlideCreateInput, LyricBlankSlidesUpdateInput, SlideGetInput, SlideNotesUpdateInput, SlideOrderUpdateInput, SlideTagCreateInput, SlideTagAssignInput, SlideTagUpdateInput, StageCreateInput, StageUpdateInput, ThemeCreateInput, ThemeListInput, ThemeUpdateInput, TimerCreateInput, TimerUpdateInput } from './rpc-inputs';
import type { BundleBrokenReferenceDecision } from './rpc-results';
import type { InlineWindowMenuBounds, ItemCreateInput, ItemDuplicateInput, LyricSaveInput, LyricSaveSlideInput } from './ipc';
import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';
import * as d from './decoder';
import type { Decoder } from './decoder';
import { checkOptionalFields, expectArray, expectBoolean, expectEnum, expectFiniteNumber, expectNonEmptyString, expectNullableString, expectString } from './codecs-primitives';
import { ELEMENT_LAYERS, LYRIC_BLANK_SLIDE_MODES, SLIDE_ELEMENT_TYPES, THEME_OWNER_TYPES, decodeOverlayAnimation, decodeSlideBackground, decodeSlideElement, decodeSlideElementPayload, decodeThemeOverrideKeys } from './codecs-slides';


// ---------------------------------------------------------------------------
// Renderer-originated RPC inputs (issue #150, parent #114): validated in main
// (app/main/ipc.ts) before any repository call runs — a second trust
// boundary alongside the persisted-column and bundle-archive codecs above.
// Every codec here rejects unknown top-level keys: these are all either
// security-sensitive (filesystem paths, media sources, capability toggles)
// or structured payloads that would otherwise reach the repository
// unchecked, so unlike the persisted/compatibility codecs, extra keys are
// always treated as corruption, never silently ignored.
// ---------------------------------------------------------------------------

/**
 * The single shared guard for RPC operations whose entire input is a short
 * list of primitive positional arguments (ids, names, flags, enum strings)
 * rather than a structured object — the ~50 `(id: Id)`-shaped operations the
 * type system already covers at compile time but not at runtime, once an
 * untrusted renderer controls the `ipcMain.handle` call. This is the "one
 * small shared primitive-argument guard" instead of a bespoke codec per
 * operation; anything with an object/array payload gets its own decoder
 * below instead of being forced through this generic shape.
 */
export type PrimitiveArgSpec =
  | { name: string; kind: 'string' }
  | { name: string; kind: 'nullableString'; minLength?: number; maxLength?: number }
  | { name: string; kind: 'number' }
  | { name: string; kind: 'boolean' }
  | { name: string; kind: 'optionalBoolean' }
  | { name: string; kind: 'stringArray' }
  | { name: string; kind: 'enum'; values: readonly string[] };

function expectStringArray(value: unknown, context: CodecContext, field: string): string[] {
  const array = expectArray(value, context, field);
  const arrayContext = child(context, field);
  array.forEach((item, index) => expectString(item, arrayContext, String(index)));
  return array as string[];
}

export function expectRpcPrimitiveArgs(
  args: readonly unknown[],
  specs: readonly PrimitiveArgSpec[],
  context: CodecContext,
): void {
  specs.forEach((spec, index) => {
    const value = args[index];
    switch (spec.kind) {
      case 'string':
        expectString(value, context, spec.name);
        break;
      case 'nullableString':
        expectNullableString(value, context, spec.name);
        if (typeof value === 'string') {
          if (spec.minLength !== undefined && value.length < spec.minLength) {
            fail(child(context, spec.name), `must have length >= ${spec.minLength}, got ${value.length}`);
          }
          if (spec.maxLength !== undefined && value.length > spec.maxLength) {
            fail(child(context, spec.name), `must have length <= ${spec.maxLength}, got ${value.length}`);
          }
        }
        break;
      case 'number':
        expectFiniteNumber(value, context, spec.name);
        break;
      case 'boolean':
        expectBoolean(value, context, spec.name);
        break;
      case 'optionalBoolean':
        if (value !== undefined) expectBoolean(value, context, spec.name);
        break;
      case 'stringArray':
        expectStringArray(value, context, spec.name);
        break;
      case 'enum':
        expectEnum(value, context, spec.name, spec.values);
        break;
    }
  });
}

/** Shared 'up'/'down' direction argument used by several reorder operations. */
export const RPC_MOVE_DIRECTIONS = ['up', 'down'] as const;

/** Decodes the `{ x, y }` bounds argument of `popupInlineWindowMenu`. */
export function decodeInlineWindowMenuBounds(value: unknown, context: CodecContext): InlineWindowMenuBounds {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['x', 'y']);
  return {
    x: expectFiniteNumber(value.x, context, 'x'),
    y: expectFiniteNumber(value.y, context, 'y'),
  };
}

// ---------------------------------------------------------------------------
// Text-file export (`exportTextFile`): the audio-sync editor's marker export
// to CSV/LRC/SRT that LumaChord imports. Generic on purpose — any small
// renderer-generated text payload can reuse this operation, not just lyrics.
// ---------------------------------------------------------------------------

/** No leading dot, short, filesystem-safe — it is appended directly to a path. */
const EXPORT_TEXT_FILE_EXTENSION_RE = /^[A-Za-z0-9]{1,10}$/;

/** 10 MB: generous for any plausible lyric/marker export, small enough to reject a mistaken whole-project dump. */
export const MAX_EXPORT_TEXT_FILE_BYTES = 10 * 1024 * 1024;

export function decodeExportTextFileInput(value: unknown, context: CodecContext): ExportTextFileInput {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['suggestedName', 'extension', 'filterName', 'text']);
  const suggestedName = expectString(value.suggestedName, context, 'suggestedName');
  const extension = expectString(value.extension, context, 'extension');
  if (!EXPORT_TEXT_FILE_EXTENSION_RE.test(extension)) {
    fail(child(context, 'extension'), `must match ${EXPORT_TEXT_FILE_EXTENSION_RE}, got ${describe(extension)}`);
  }
  const filterName = expectNonEmptyString(value.filterName, context, 'filterName');
  const text = expectString(value.text, context, 'text');
  if (new TextEncoder().encode(text).length > MAX_EXPORT_TEXT_FILE_BYTES) {
    fail(child(context, 'text'), `must be <= ${MAX_EXPORT_TEXT_FILE_BYTES} bytes`);
  }
  return { suggestedName, extension, filterName, text };
}

// ---------------------------------------------------------------------------
// Slides
// ---------------------------------------------------------------------------

export const decodeSlideCreateInput: Decoder<SlideCreateInput> = d.object({
  optional: {
    presentationId: d.nullable(d.string),
    lyricId: d.nullable(d.string),
    width: d.finiteNumber,
    height: d.finiteNumber,
  },
});

export const decodeSlideNotesUpdateInput: Decoder<SlideNotesUpdateInput> = d.object({
  required: { slideId: d.string, notes: d.string },
});

/** Reuses decodeSlideBackground for the nested `background` shape. */
export const decodeSlideBackgroundUpdateInput: Decoder<SlideBackgroundUpdateInput> = d.object({
  required: { slideId: d.string, background: d.nullable(decodeSlideBackground) },
});

export const decodeSlideOrderUpdateInput: Decoder<SlideOrderUpdateInput> = d.object({
  required: { slideId: d.string, newOrder: d.finiteNumber },
});

// ---------------------------------------------------------------------------
// Slide elements (create/update). Creation reuses decodeSlideElementPayload
// for full per-type payload validation, since the element `type` is known.
// ---------------------------------------------------------------------------

const ELEMENT_CREATE_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  id: 'string',
  rotation: 'number',
  opacity: 'number',
  zIndex: 'number',
};

export function decodeElementCreateInput(value: unknown, context: CodecContext): ElementCreateInput {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['id', 'slideId', 'type', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'zIndex', 'layer', 'payload', 'sourceThemeElementId', 'themeOverrideKeys']);
  expectString(value.slideId, context, 'slideId');
  const type = expectEnum(value.type, context, 'type', SLIDE_ELEMENT_TYPES);
  expectFiniteNumber(value.x, context, 'x');
  expectFiniteNumber(value.y, context, 'y');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  checkOptionalFields(value, context, ELEMENT_CREATE_OPTIONAL_FIELDS);
  if (value.layer !== undefined) expectEnum(value.layer, context, 'layer', ELEMENT_LAYERS);
  if (value.sourceThemeElementId !== undefined) expectNullableString(value.sourceThemeElementId, context, 'sourceThemeElementId');
  if (value.themeOverrideKeys !== undefined) {
    (value as Record<string, unknown>).themeOverrideKeys = decodeThemeOverrideKeys(value.themeOverrideKeys, context);
  }
  decodeSlideElementPayload(value.payload, type, child(context, 'payload'));
  return promoteValidated<ElementCreateInput>(value);
}

const ELEMENT_UPDATE_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  x: 'number',
  y: 'number',
  width: 'number',
  height: 'number',
  rotation: 'number',
  opacity: 'number',
  zIndex: 'number',
};

/**
 * Validates the common update fields and, if `payload` is present, that it
 * is at least an object. Full per-type payload validation is NOT possible
 * here: unlike creation, an update does not carry the element's `type`, and
 * that discriminant lives only on the existing persisted row — reading it
 * here would mean querying the repository as part of "validation", which is
 * exactly the side effect this boundary exists to run before.
 *
 * A replacement payload mismatched to its variant is therefore validated one
 * layer in, in `app/database/store.ts` (issue #224): `updateElement` and
 * `updateElementsBatch` both hold the existing row's `type` at the point they
 * serialize the payload, and call `decodeSlideElementPayload` against it. That
 * is the first layer that can resolve the variant, so it is where the check
 * belongs — not here, and not duplicated in both places.
 */
export function decodeElementUpdateInput(value: unknown, context: CodecContext): ElementUpdateInput {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['id', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'zIndex', 'layer', 'payload', 'themeOverrideKeys']);
  expectString(value.id, context, 'id');
  checkOptionalFields(value, context, ELEMENT_UPDATE_OPTIONAL_FIELDS);
  if (value.layer !== undefined) expectEnum(value.layer, context, 'layer', ELEMENT_LAYERS);
  if (value.payload !== undefined && !isRecord(value.payload)) {
    fail(child(context, 'payload'), `must be an object, got ${describe(value.payload)}`);
  }
  if (value.themeOverrideKeys !== undefined) {
    (value as Record<string, unknown>).themeOverrideKeys = decodeThemeOverrideKeys(value.themeOverrideKeys, context);
  }
  return promoteValidated<ElementUpdateInput>(value);
}

// ---------------------------------------------------------------------------
// Media assets, overlays, themes, stages: reuse decodeSlideElement,
// decodeSlideBackground, and decodeOverlayAnimation for nested shapes.
// ---------------------------------------------------------------------------

const RPC_MEDIA_ASSET_TYPES = ['image', 'video', 'audio'] as const;

export const decodeMediaAssetCreateInput: Decoder<MediaAssetCreateInput> = d.object({
  required: { name: d.string, type: d.enumOf(RPC_MEDIA_ASSET_TYPES), src: d.string },
});

export const decodeOverlayCreateInput: Decoder<OverlayCreateInput> = d.object({
  required: { name: d.string },
  optional: { elements: d.arrayOf(decodeSlideElement), animation: decodeOverlayAnimation },
});

export const decodeOverlayUpdateInput: Decoder<OverlayUpdateInput> = d.object({
  required: { id: d.string },
  optional: { name: d.string, elements: d.arrayOf(decodeSlideElement), animation: decodeOverlayAnimation },
});

export const decodeThemeCreateInput: Decoder<ThemeCreateInput> = d.object({
  required: { name: d.string, themeType: d.enumOf(THEME_OWNER_TYPES) },
  optional: {
    width: d.finiteNumber,
    height: d.finiteNumber,
    background: d.nullable(decodeSlideBackground),
    elements: d.arrayOf(decodeSlideElement),
  },
});

export const decodeThemeUpdateInput: Decoder<ThemeUpdateInput> = d.object({
  required: { id: d.string, themeType: d.enumOf(THEME_OWNER_TYPES) },
  optional: {
    name: d.string,
    width: d.finiteNumber,
    height: d.finiteNumber,
    background: d.nullable(decodeSlideBackground),
    elements: d.arrayOf(decodeSlideElement),
  },
});

export const decodeStageCreateInput: Decoder<StageCreateInput> = d.object({
  required: { name: d.string },
  optional: { width: d.finiteNumber, height: d.finiteNumber, elements: d.arrayOf(decodeSlideElement) },
});

export const decodeStageUpdateInput: Decoder<StageUpdateInput> = d.object({
  required: { id: d.string },
  optional: { name: d.string, width: d.finiteNumber, height: d.finiteNumber, elements: d.arrayOf(decodeSlideElement) },
});

// ---------------------------------------------------------------------------
// Slide Tags
// ---------------------------------------------------------------------------

export const decodeSlideTagCreateInput: Decoder<SlideTagCreateInput> = d.object({
  required: { name: d.nonEmptyString, colorKey: d.enumOf(SLIDE_TAG_COLOR_KEYS) },
});

export const decodeSlideTagUpdateInput: Decoder<SlideTagUpdateInput> = d.object({
  required: { id: d.nonEmptyString },
  optional: { name: d.nonEmptyString, colorKey: d.enumOf(SLIDE_TAG_COLOR_KEYS), order: d.finiteNumber },
});

export const decodeSlideTagAssignInput: Decoder<SlideTagAssignInput> = d.object(
  {
    required: {
      slideIds: d.arrayOf(d.nonEmptyString),
      tagId: d.defaulted(d.nullable(d.string), null),
    },
  },
  {
    refine: ({ slideIds }, context) => {
      if (new Set(slideIds).size !== slideIds.length) fail(child(context, 'slideIds'), 'must not contain duplicate ids');
    },
  },
);

export const decodeSlideTag: Decoder<SlideTag> = d.object(
  {
    required: {
      id: d.nonEmptyString,
      name: d.nonEmptyString,
      colorKey: d.enumOf(SLIDE_TAG_COLOR_KEYS),
      order: d.finiteNumber,
      createdAt: d.string,
      updatedAt: d.string,
    },
  },
  { unknownKeys: 'ignore' },
);

// ---------------------------------------------------------------------------
// Timers (ADR-0042)
// ---------------------------------------------------------------------------

const TIMER_KINDS: readonly TimerKind[] = ['countdown', 'countdown-to-time', 'elapsed'];
const TIMER_FORMATS: readonly TimerFormat[] = ['mm:ss', 'hh:mm:ss'];

const decodeTimerThreshold: Decoder<TimerThreshold> = d.object({
  required: { id: d.nonEmptyString, atSeconds: d.finiteNumber, color: d.nonEmptyString },
});

const TIMER_CREATE_UPDATE_FIELDS = {
  name: d.nonEmptyString,
  kind: d.enumOf(TIMER_KINDS),
  durationSeconds: d.finiteNumber,
  targetTime: d.nullable(d.string),
  elapsedStartSeconds: d.finiteNumber,
  elapsedEndSeconds: d.nullable(d.finiteNumber),
  allowOverrun: d.boolean,
  format: d.enumOf(TIMER_FORMATS),
  thresholds: d.arrayOf(decodeTimerThreshold),
};

export const decodeTimerCreateInput: Decoder<TimerCreateInput> = d.object({
  optional: {
    ...TIMER_CREATE_UPDATE_FIELDS,
  },
});

export const decodeTimerUpdateInput: Decoder<TimerUpdateInput> = d.object({
  required: { id: d.nonEmptyString },
  optional: {
    ...TIMER_CREATE_UPDATE_FIELDS,
    order: d.finiteNumber,
  },
});

export const decodeTimer: Decoder<Timer> = d.object(
  {
    required: {
      id: d.nonEmptyString,
      name: d.nonEmptyString,
      kind: d.enumOf(TIMER_KINDS),
      durationSeconds: d.finiteNumber,
      targetTime: d.nullable(d.string),
      elapsedStartSeconds: d.finiteNumber,
      elapsedEndSeconds: d.nullable(d.finiteNumber),
      allowOverrun: d.boolean,
      format: d.enumOf(TIMER_FORMATS),
      thresholds: d.arrayOf(decodeTimerThreshold),
      order: d.finiteNumber,
      createdAt: d.string,
      updatedAt: d.string,
    },
  },
  { unknownKeys: 'ignore' },
);

const RPC_ITEM_CREATE_TYPES: readonly ItemType[] = ['presentation', 'lyric'];
const RPC_ITEM_DUPLICATE_TYPES = ['presentation', 'lyric'] as const;

/** #219 item-model refactor: replaces `decodeDeckItemCreateWithThemeInput`. */
export const decodeItemCreateInput: Decoder<ItemCreateInput> = d.object(
  {
    required: { type: d.enumOf(RPC_ITEM_CREATE_TYPES) },
    optional: {
      title: d.string,
      position: d.finiteNumber,
      themeId: d.nullable(d.string),
      playlistId: d.nullable(d.string),
      blankSlideMode: d.enumOf(LYRIC_BLANK_SLIDE_MODES),
    },
  },
  {
    refine: (input, context) => {
      if (input.type === 'presentation' && input.blankSlideMode !== undefined && input.blankSlideMode !== 'none') {
        fail(child(context, 'blankSlideMode'), 'is only supported for lyrics');
      }
    },
  },
);

export const decodeLyricBlankSlidesUpdateInput: Decoder<LyricBlankSlidesUpdateInput> = d.object({
  required: { lyricId: d.nonEmptyString, mode: d.enumOf(LYRIC_BLANK_SLIDE_MODES) },
});

const decodeLyricSaveSlideInput: Decoder<LyricSaveSlideInput> = d.object(
  { optional: { id: d.nullable(d.nonEmptyString), text: d.string, textElementId: d.nonEmptyString } },
  { refine: (slide, context) => {
    if (!slide.id && slide.text === undefined) fail(child(context, 'text'), 'is required for a new slide');
    if (slide.textElementId && (!slide.id || slide.text === undefined)) {
      fail(child(context, 'textElementId'), 'requires a retained slide and text');
    }
  } },
);

export const decodeLyricSaveInput: Decoder<LyricSaveInput> = d.object(
  {
    required: {
      title: d.string,
      themeId: d.nullable(d.nonEmptyString),
      blankSlideMode: d.enumOf(LYRIC_BLANK_SLIDE_MODES),
      slides: d.arrayOf(decodeLyricSaveSlideInput),
    },
    optional: {
      lyricId: d.nullable(d.nonEmptyString),
      playlistId: d.nullable(d.nonEmptyString),
      position: d.finiteNumber,
    },
  },
  {
    refine: (input, context) => {
      if (input.slides.length === 0) fail(child(context, 'slides'), 'must contain at least one slide');
      if (!input.lyricId) {
        input.slides.forEach((slide, index) => {
          if (slide.text === undefined) fail(child(context, `slides[${index}].text`), 'is required when creating a lyric');
        });
      }
      if (input.lyricId) {
        if (input.playlistId !== undefined && input.playlistId !== null) fail(child(context, 'playlistId'), 'is only supported when creating a lyric');
        if (input.position !== undefined) fail(child(context, 'position'), 'is only supported when creating a lyric');
      }
    },
  },
);

export const decodeItemDuplicateInput: Decoder<ItemDuplicateInput> = d.object({
  required: { type: d.enumOf(RPC_ITEM_DUPLICATE_TYPES), id: d.string },
});

// ---------------------------------------------------------------------------
// Read-projection RPC inputs (selective, paginated, name-resolvable reads
// alongside the mutation inputs above). Reuses `RPC_ITEM_CREATE_TYPES`
// (item type), `RPC_MEDIA_ASSET_TYPES` (media type), and `THEME_OWNER_TYPES`
// (theme owner type) declared earlier in this file.
// ---------------------------------------------------------------------------

/**
 * `ItemRef` is structural (`{ type, id }`) rather than a named RPC input
 * type in rpc-inputs.ts, mirroring `decodeScheduleItemRef` above — this is
 * its read-projection counterpart, nested inside `ItemGetInput.ref`.
 */
const decodeItemRefValue: Decoder<ItemRef> = d.object({
  required: { type: d.enumOf(RPC_ITEM_CREATE_TYPES), id: d.nonEmptyString },
});

export const decodePlaylistGetInput: Decoder<PlaylistGetInput> = d.object({
  required: { id: d.nonEmptyString },
});

export const decodeItemListInput: Decoder<ItemListInput> = d.object({
  optional: {
    type: d.enumOf(RPC_ITEM_CREATE_TYPES),
    query: d.string,
    limit: d.nonNegativeNumber,
    offset: d.nonNegativeNumber,
  },
});

export const decodeItemGetInput: Decoder<ItemGetInput> = d.object({
  required: { ref: decodeItemRefValue },
  optional: { includeSlides: d.boolean, includeElements: d.boolean },
});

export const decodeSlideGetInput: Decoder<SlideGetInput> = d.object({
  required: { slideId: d.nonEmptyString },
  optional: { includeElements: d.boolean },
});

export const decodeMediaAssetListInput: Decoder<MediaAssetListInput> = d.object({
  optional: {
    type: d.enumOf(RPC_MEDIA_ASSET_TYPES),
    query: d.string,
    limit: d.nonNegativeNumber,
    offset: d.nonNegativeNumber,
  },
});

export const decodeThemeListInput: Decoder<ThemeListInput> = d.object({
  optional: { ownerType: d.enumOf(THEME_OWNER_TYPES) },
});

export const decodeSearchContentInput: Decoder<SearchContentInput> = d.object({
  required: { query: d.nonEmptyString },
  optional: { limit: d.nonNegativeNumber },
});

// ---------------------------------------------------------------------------
// Deck bundle export/import RPC arguments (the manifest content itself is
// validated separately by decodeBundleManifest via app/core/deck-bundles
// once read off disk; these cover the surrounding renderer-supplied args).
// ---------------------------------------------------------------------------

export const decodeBundleExportOptions: Decoder<BundleExportOptions> = d.object({
  optional: {
    includeAllThemes: d.boolean,
    includeOverlays: d.boolean,
    includeStages: d.boolean,
    playlistIds: d.arrayOf(d.string),
  },
});

const RPC_BROKEN_REFERENCE_ACTIONS = ['replace', 'remove', 'leave'] as const;

/** `replacementPath` is a filesystem path the renderer chose via a native file dialog. */
export const decodeBundleBrokenReferenceDecision: Decoder<BundleBrokenReferenceDecision> = d.object({
  required: { source: d.string, action: d.enumOf(RPC_BROKEN_REFERENCE_ACTIONS) },
  optional: { replacementPath: d.string },
});
