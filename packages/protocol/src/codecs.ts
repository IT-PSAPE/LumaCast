import type { CueClearLayer, CuePayload, LifecycleAction, PlaybackSchedule } from '@lumacast/automation';
import { SLIDE_TAG_COLOR_KEYS } from '@lumacast/composition';
import type { SlideBackground, SlideElement, SlideElementPayload, SlideElementType, SlideTag, OverlayAnimation, ItemRef, ItemType, ThemeOwnerType, Timer, TimerFormat, TimerKind, TimerThreshold } from '@lumacast/composition';
import type {
  CueCreateInput,
  CueUpdateInput,
  BundleExportOptions,
  ElementCreateInput,
  ElementUpdateInput,
  ExportTextFileInput,
  ItemListInput,
  ItemGetInput,
  MacroCreateInput,
  MacroUpdateInput,
  MediaAssetCreateInput,
  MediaAssetListInput,
  OverlayCreateInput,
  OverlayUpdateInput,
  PlaylistGetInput,
  SearchContentInput,
  SlideBackgroundUpdateInput,
  SlideCreateInput,
  LyricBlankSlidesUpdateInput,
  SlideGetInput,
  SlideNotesUpdateInput,
  SlideOrderUpdateInput,
  SlideTagCreateInput,
  SlideTagAssignInput,
  SlideTagUpdateInput,
  StageCreateInput,
  StageUpdateInput,
  ThemeCreateInput,
  ThemeListInput,
  ThemeUpdateInput,
  TimerCreateInput,
  TimerUpdateInput,
  TriggerBindingCreateInput,
} from './rpc-inputs';
import type { AppSnapshot, BundleBrokenReferenceDecision } from './rpc-results';
import type { NdiFrameDropReasonCounts, NdiFrameTelemetry, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName } from './ndi-observability';
import {
  NDI_RENDERER_FRAME_DROP_REASONS,
  NDI_TAKE_KINDS,
  NDI_TAKE_REASONS,
} from './ndi-observability';
import type {
  BundleItem,
  BundleItemV2,
  BundleManifest,
  BundleManifestV1,
  BundleManifestV2,
  BundleMediaReference,
  BundleOverlay,
  BundlePlaylist,
  BundlePlaylistRow,
  BundlePlaylistV1,
  BundlePlaylistV2,
  BundleSlide,
  BundleSlideV2,
  BundleStage,
  BundleTheme,
  BundleThemeV1,
  BundleThemeV2,
} from './deck-bundle-manifest';
import type { InlineWindowMenuBounds, ItemCreateInput, ItemDuplicateInput } from './ipc';

/**
 * Runtime codecs for values that cross a trust boundary (issue #149, parent
 * #114): persisted JSON columns read from SQLite and the deck-bundle
 * import/export wire format. TypeScript types disappear at runtime, so these
 * small local validators are the authoritative boundary that malformed data
 * must not pass. Keep this module dependency-free; the codec cast is the only
 * place unsafe input is promoted to a typed value.
 */

import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import * as d from './decoder';
import type { Decoder } from './decoder';
import type { CodecContext } from './codec-core';
export { CodecError, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
export type { CodecContext } from './codec-core';

export function expectString(value: unknown, context: CodecContext, field: string): string {
  if (typeof value !== 'string') fail(child(context, field), `must be a string, got ${describe(value)}`);
  return value;
}

function expectFiniteNumber(value: unknown, context: CodecContext, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(child(context, field), `must be a finite number, got ${describe(value)}`);
  }
  return value;
}

function expectBoolean(value: unknown, context: CodecContext, field: string): boolean {
  if (typeof value !== 'boolean') fail(child(context, field), `must be a boolean, got ${describe(value)}`);
  return value;
}

function expectArray(value: unknown, context: CodecContext, field: string): unknown[] {
  if (!Array.isArray(value)) fail(child(context, field), `must be an array, got ${describe(value)}`);
  return value;
}

export function expectEnum<T extends string>(value: unknown, context: CodecContext, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(child(context, field), `must be one of [${allowed.join(', ')}], got ${describe(value)}`);
  }
  return value as T;
}

function expectNullableString(value: unknown, context: CodecContext, field: string): void {
  if (value !== null && value !== undefined && typeof value !== 'string') {
    fail(child(context, field), `must be a string or null, got ${describe(value)}`);
  }
}

function checkOptionalFields(
  record: Record<string, unknown>,
  context: CodecContext,
  spec: Record<string, 'string' | 'number' | 'boolean' | 'record'>,
): void {
  for (const [field, kind] of Object.entries(spec)) {
    const value = record[field];
    if (value === undefined) continue;
    const ok =
      kind === 'string'
        ? typeof value === 'string'
        : kind === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : kind === 'boolean'
            ? typeof value === 'boolean'
            : isRecord(value);
    if (!ok) fail(child(context, field), `must be a ${kind}, got ${describe(value)}`);
  }
}

function decodeMediaCrop(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['x', 'y', 'width', 'height']);
  const x = expectFiniteNumber(value.x, context, 'x');
  const y = expectFiniteNumber(value.y, context, 'y');
  const width = expectFiniteNumber(value.width, context, 'width');
  const height = expectFiniteNumber(value.height, context, 'height');
  if (x < 0 || x > 1) fail(child(context, 'x'), 'must be within [0, 1]');
  if (y < 0 || y > 1) fail(child(context, 'y'), 'must be within [0, 1]');
  if (width <= 0) fail(child(context, 'width'), 'must be greater than 0');
  if (height <= 0) fail(child(context, 'height'), 'must be greater than 0');
  if (x + width > 1) fail(context, 'x + width must be <= 1');
  if (y + height > 1) fail(context, 'y + height must be <= 1');
}

/** Parses a persisted JSON column and decodes it; malformed JSON fails with the codec's boundary context. */
export function decodePersisted<T>(
  json: string,
  decodeValue: (value: unknown, context: CodecContext) => T,
  context: CodecContext,
): T {
  if (typeof json !== 'string') fail(context, 'persisted value must be a JSON string');
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    fail(context, `invalid JSON (${(error as Error).message})`);
  }
  return decodeValue(value, context);
}

// ---------------------------------------------------------------------------
// Slide element payloads and elements
// ---------------------------------------------------------------------------

const SLIDE_ELEMENT_TYPES: readonly SlideElementType[] = ['text', 'image', 'video', 'shape', 'group'];
const ELEMENT_LAYERS = ['background', 'media', 'content'] as const;
const TEXT_FORMATS = ['plain', 'rich'] as const;

const VISUAL_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  name: 'string',
  visible: 'boolean',
  locked: 'boolean',
  flipX: 'boolean',
  flipY: 'boolean',
  fillEnabled: 'boolean',
  fillColor: 'string',
  strokeEnabled: 'boolean',
  strokeColor: 'string',
  strokeWidth: 'number',
  strokePosition: 'string',
  // Shared by every element type (`ElementVisualPayload`), not just
  // text/shape: image/video elements can carry a corner-radius clip too.
  borderRadius: 'number',
  shadowEnabled: 'boolean',
  shadowColor: 'string',
  shadowBlur: 'number',
  shadowOffsetX: 'number',
  shadowOffsetY: 'number',
};

const TEXT_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  ...VISUAL_OPTIONAL_FIELDS,
  verticalAlign: 'string',
  autoFit: 'boolean',
  autoFitMaxFontSize: 'number',
  caseTransform: 'string',
  italic: 'boolean',
  underline: 'boolean',
  strikethrough: 'boolean',
  lineHeight: 'number',
  letterSpacing: 'number',
  weight: 'string',
  textStrokeEnabled: 'boolean',
  textStrokeColor: 'string',
  textStrokeWidth: 'number',
  textStrokePosition: 'string',
  textShadowEnabled: 'boolean',
  textShadowColor: 'string',
  textShadowBlur: 'number',
  textShadowOffsetX: 'number',
  textShadowOffsetY: 'number',
  format: 'string',
  binding: 'record',
};

const VIDEO_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  muted: 'boolean',
  playbackRate: 'number',
};

// `ShapeElementPayload` declares borderColor/borderWidth/borderRadius as
// required, but persisted and legacy data (and the renderer's own `??`
// fallbacks in scene-node-shape.tsx) already tolerate a fill-only shape.
// Only `fillColor` is enforced as required here to match that real leniency.
// `borderRadius` is validated via the shared `VISUAL_OPTIONAL_FIELDS` above.
const SHAPE_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  borderColor: 'string',
  borderWidth: 'number',
};

// Image/video object-fit: matches `SlideBackgroundFit` (`decodeSlideBackground`
// below validates the same three values for slide backgrounds).
const MEDIA_FIT_VALUES = ['cover', 'contain', 'fill'] as const;

const RICH_LIST_TYPES = ['bullet', 'number'] as const;

const RICH_RUN_OPTIONAL_FIELDS: Record<string, 'string' | 'number' | 'boolean' | 'record'> = {
  color: 'string',
  weight: 'number',
  italic: 'boolean',
  underline: 'boolean',
  strikethrough: 'boolean',
  fontSize: 'number',
};

/**
 * Decodes a `RichBody` (see app/core/rich-text/types.ts): an ordered array of
 * blocks, each an array of runs. This is an array, not a record — do not
 * route it through `checkOptionalFields`'s `'record'` kind.
 */
function decodeRichBody(value: unknown, context: CodecContext): void {
  if (!Array.isArray(value)) fail(context, `must be an array, got ${describe(value)}`);
  value.forEach((block, index) => {
    const blockContext = child(context, index);
    if (!isRecord(block)) fail(blockContext, 'must be an object');
    expectFiniteNumber(block.indent, blockContext, 'indent');
    if (block.listType !== undefined) expectEnum(block.listType, blockContext, 'listType', RICH_LIST_TYPES);
    const runs = expectArray(block.runs, blockContext, 'runs');
    runs.forEach((run, runIndex) => {
      const runContext = child(blockContext, `runs[${runIndex}]`);
      if (!isRecord(run)) fail(runContext, 'must be an object');
      expectString(run.text, runContext, 'text');
      checkOptionalFields(run, runContext, RICH_RUN_OPTIONAL_FIELDS);
    });
  });
}

/**
 * Decodes a slide element payload. The element `type` is supplied by the
 * caller (payload objects do not carry it); group children are decoded
 * recursively as full elements.
 */
export function decodeSlideElementPayload(
  value: unknown,
  type: SlideElementType,
  context: CodecContext,
): SlideElementPayload {
  if (!isRecord(value)) fail(context, 'payload must be an object');

  switch (type) {
    case 'text': {
      expectString(value.text, context, 'text');
      expectString(value.fontFamily, context, 'fontFamily');
      expectFiniteNumber(value.fontSize, context, 'fontSize');
      expectString(value.color, context, 'color');
      expectString(value.alignment, context, 'alignment');
      checkOptionalFields(value, context, TEXT_OPTIONAL_FIELDS);
      if (value.format !== undefined) expectEnum(value.format, context, 'format', TEXT_FORMATS);
      if (value.binding !== undefined) {
        const binding = value.binding as Record<string, unknown>;
        expectString(binding.kind, context, 'binding.kind');
      }
      if (value.richBody !== undefined) {
        decodeRichBody(value.richBody, child(context, 'richBody'));
      }
      break;
    }
    case 'image':
      expectString(value.src, context, 'src');
      checkOptionalFields(value, context, VISUAL_OPTIONAL_FIELDS);
      if (value.fit !== undefined) expectEnum(value.fit, context, 'fit', MEDIA_FIT_VALUES);
      if (value.crop !== undefined && value.crop !== null) decodeMediaCrop(value.crop, child(context, 'crop'));
      if (value.cropFrame !== undefined && value.cropFrame !== null) decodeMediaCrop(value.cropFrame, child(context, 'cropFrame'));
      break;
    case 'video':
      expectString(value.src, context, 'src');
      expectBoolean(value.autoplay, context, 'autoplay');
      expectBoolean(value.loop, context, 'loop');
      checkOptionalFields(value, context, { ...VISUAL_OPTIONAL_FIELDS, ...VIDEO_OPTIONAL_FIELDS });
      if (value.fit !== undefined) expectEnum(value.fit, context, 'fit', MEDIA_FIT_VALUES);
      if (value.crop !== undefined && value.crop !== null) decodeMediaCrop(value.crop, child(context, 'crop'));
      if (value.cropFrame !== undefined && value.cropFrame !== null) decodeMediaCrop(value.cropFrame, child(context, 'cropFrame'));
      break;
    case 'shape':
      expectString(value.fillColor, context, 'fillColor');
      checkOptionalFields(value, context, { ...VISUAL_OPTIONAL_FIELDS, ...SHAPE_OPTIONAL_FIELDS });
      break;
    case 'group': {
      const children = expectArray(value.children, context, 'children');
      children.forEach((childValue, index) => {
        decodeSlideElement(childValue, child(context, `children[${index}]`));
      });
      break;
    }
    default:
      fail(context, `unknown element type: ${String(type)}`);
  }

  return promoteValidated<SlideElementPayload>(value);
}

const OVERRIDE_IDENTITY_KEYS = new Set(['id', 'slideId', 'type', 'sourceThemeElementId', 'themeOverrideKeys', 'createdAt', 'updatedAt']);
const OVERRIDE_AUTHORED_KEYS = new Set(['text', 'format', 'richBody']);
const OVERRIDE_GEOMETRY_KEYS = new Set(['x', 'y', 'width', 'height', 'rotation', 'opacity', 'zIndex', 'layer']);

function normalizeOverrideKeyInput(key: string): string | null {
  const bare = key.startsWith('payload.') ? key.slice('payload.'.length) : key;
  if (bare.length === 0 || OVERRIDE_IDENTITY_KEYS.has(bare) || OVERRIDE_AUTHORED_KEYS.has(bare)) return null;
  if (bare === 'children') return null;
  if (OVERRIDE_GEOMETRY_KEYS.has(bare)) return bare;
  return bare;
}

/**
 * Decodes `themeOverrideKeys` wherever it appears (full elements, create /
 * update inputs, persisted rows). Missing/undefined stays missing (optional
 * inputs), null stays null, arrays normalize (bare `payload.<key>` forms
 * collapse, invalid keys drop, duplicates collapse, sorted) — an array that
 * normalizes to nothing becomes null, never the raw input.
 */
export function decodeThemeOverrideKeys(value: unknown, context: CodecContext): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const entries = expectArray(value, context, 'themeOverrideKeys');
  const normalized = new Set<string>();
  entries.forEach((entry, index) => {
    if (typeof entry !== 'string') fail(child(context, `themeOverrideKeys[${index}]`), `must be a string, got ${describe(entry)}`);
    const bare = normalizeOverrideKeyInput(entry as string);
    if (bare) normalized.add(bare);
  });
  return normalized.size > 0 ? [...normalized].sort() : null;
}

/** Decodes a full slide element (bundle shape: base fields plus payload). */
export function decodeSlideElement(value: unknown, context: CodecContext): SlideElement {
  if (!isRecord(value)) fail(context, 'element must be an object');
  expectString(value.id, context, 'id');
  expectString(value.slideId, context, 'slideId');
  const type = expectEnum(value.type, context, 'type', SLIDE_ELEMENT_TYPES);
  expectFiniteNumber(value.x, context, 'x');
  expectFiniteNumber(value.y, context, 'y');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.rotation, context, 'rotation');
  expectFiniteNumber(value.opacity, context, 'opacity');
  expectFiniteNumber(value.zIndex, context, 'zIndex');
  expectEnum(value.layer, context, 'layer', ELEMENT_LAYERS);
  expectString(value.createdAt, context, 'createdAt');
  expectString(value.updatedAt, context, 'updatedAt');
  expectNullableString(value.sourceThemeElementId, context, 'sourceThemeElementId');
  decodeSlideElementPayload(value.payload, type, child(context, 'payload'));
  if (value.themeOverrideKeys !== undefined) {
    const decoded = decodeThemeOverrideKeys(value.themeOverrideKeys, context);
    (value as Record<string, unknown>).themeOverrideKeys = decoded ?? null;
  }
  return promoteValidated<SlideElement>(value);
}

export function decodeSlideElementPayloadJson(json: string, type: SlideElementType, context: CodecContext): SlideElementPayload {
  return decodePersisted(json, (value, ctx) => decodeSlideElementPayload(value, type, ctx), context);
}

// ---------------------------------------------------------------------------
// Slide backgrounds
// ---------------------------------------------------------------------------

const BACKGROUND_TYPES = ['color', 'gradient', 'image', 'video'] as const;
const BACKGROUND_FITS = ['cover', 'contain', 'fill'] as const;
const GRADIENT_KINDS = ['linear', 'radial'] as const;

export function decodeSlideBackground(value: unknown, context: CodecContext): SlideBackground {
  if (!isRecord(value)) fail(context, 'background must be an object');
  const type = expectEnum(value.type, context, 'type', BACKGROUND_TYPES);

  if (type === 'color') {
    expectString(value.color, context, 'color');
  } else if (type === 'gradient') {
    const gradient = value.gradient;
    if (!isRecord(gradient)) fail(child(context, 'gradient'), 'must be an object');
    expectEnum(gradient.kind, child(context, 'gradient'), 'kind', GRADIENT_KINDS);
    checkOptionalFields(gradient, child(context, 'gradient'), { angle: 'number' });
    const stops = expectArray(gradient.stops, child(context, 'gradient'), 'stops');
    if (stops.length < 2) {
      fail(child(context, 'gradient.stops'), `must have at least 2 stops, got ${stops.length}`);
    }
    stops.forEach((stop, index) => {
      if (!isRecord(stop)) fail(child(context, `gradient.stops[${index}]`), 'must be an object');
      expectString(stop.color, child(context, `gradient.stops[${index}]`), 'color');
      expectFiniteNumber(stop.position, child(context, `gradient.stops[${index}]`), 'position');
    });
  } else {
    expectNullableString(value.mediaAssetId, context, 'mediaAssetId');
    expectString(value.src, context, 'src');
    expectEnum(value.fit, context, 'fit', BACKGROUND_FITS);
  }

  return promoteValidated<SlideBackground>(value);
}

export function decodeSlideBackgroundJson(json: string, context: CodecContext): SlideBackground {
  return decodePersisted(json, decodeSlideBackground, context);
}

// ---------------------------------------------------------------------------
// Overlay animations
// ---------------------------------------------------------------------------

const ANIMATION_KINDS = ['none', 'dissolve', 'fade', 'pulse'] as const;

/**
 * Strict animation codec for persisted columns: rejects unknown kinds and
 * non-finite durations instead of coercing them. The omitted/null distinction
 * on `autoClearDurationMs` is preserved.
 */
export function decodeOverlayAnimation(value: unknown, context: CodecContext): OverlayAnimation {
  if (!isRecord(value)) fail(context, 'animation must be an object');
  expectEnum(value.kind, context, 'kind', ANIMATION_KINDS);
  const durationMs = expectFiniteNumber(value.durationMs, context, 'durationMs');
  if (durationMs < 0) fail(child(context, 'durationMs'), `must be >= 0, got ${durationMs}`);
  if (value.autoClearDurationMs !== undefined && value.autoClearDurationMs !== null) {
    const autoClear = expectFiniteNumber(value.autoClearDurationMs, context, 'autoClearDurationMs');
    if (autoClear < 0) fail(child(context, 'autoClearDurationMs'), `must be >= 0, got ${autoClear}`);
  }
  return promoteValidated<OverlayAnimation>(value);
}

export function decodeOverlayAnimationJson(json: string, context: CodecContext): OverlayAnimation {
  return decodePersisted(json, decodeOverlayAnimation, context);
}

// ---------------------------------------------------------------------------
// Cue payloads
// ---------------------------------------------------------------------------

const CUE_CLEAR_LAYERS: readonly CueClearLayer[] = ['media', 'video', 'content', 'overlay'];
const LIFECYCLE_ACTIONS: readonly LifecycleAction[] = ['cancel', 'revert'];
const CUE_PAYLOAD_HEAD_KEYS = ['overlayId', 'assetId', 'stageId', 'layer', 'action'] as const;

export function decodeCuePayload(value: unknown, context: CodecContext): CuePayload {
  if (!isRecord(value)) fail(context, 'cue payload must be an object');

  const keys = Object.keys(value);
  for (const key of keys) {
    if (key !== 'target' && !(CUE_PAYLOAD_HEAD_KEYS as readonly string[]).includes(key)) {
      fail(child(context, key), 'unknown cue payload key');
    }
  }

  const heads = CUE_PAYLOAD_HEAD_KEYS.filter((key) => key in value);
  if (heads.length > 1) {
    fail(context, `must have exactly one payload discriminator, got [${heads.join(', ')}]`);
  }

  if (heads.length === 0) {
    if (keys.length === 0) return promoteValidated<CuePayload>(value);
    fail(context, `unexpected cue payload keys [${keys.join(', ')}]`);
  }

  const head = heads[0];
  switch (head) {
    case 'overlayId':
      expectString(value.overlayId, context, 'overlayId');
      break;
    case 'assetId':
      expectString(value.assetId, context, 'assetId');
      break;
    case 'stageId':
      expectString(value.stageId, context, 'stageId');
      break;
    case 'layer':
      expectEnum(value.layer, context, 'layer', CUE_CLEAR_LAYERS);
      break;
    case 'action':
      expectEnum(value.action, context, 'action', LIFECYCLE_ACTIONS);
      expectString(value.target, context, 'target');
      break;
  }
  return promoteValidated<CuePayload>(value);
}

export function decodeCuePayloadJson(json: string, context: CodecContext): CuePayload {
  return decodePersisted(json, decodeCuePayload, context);
}

// ---------------------------------------------------------------------------
// Deck bundle manifests (import/export boundary)
// ---------------------------------------------------------------------------

export const BUNDLE_FORMAT = 'cast-deck-bundle' as const;
export const BUNDLE_VERSION = 3 as const;
const BUNDLE_PREVIOUS_VERSION = 2 as const;
const BUNDLE_LEGACY_VERSION = 1 as const;
const BUNDLE_LEGACY_THEME_KINDS = ['slides', 'lyrics', 'overlays'] as const;

const ITEM_TYPES: readonly ItemType[] = ['presentation', 'lyric'];
const LEGACY_ITEM_TYPES = ['presentation', 'lyric', 'talk'] as const;
const THEME_OWNER_TYPES: readonly ThemeOwnerType[] = ['presentation', 'lyric', 'overlay'];
const LEGACY_THEME_OWNER_TYPES = ['presentation', 'lyric', 'talk', 'overlay'] as const;
const OVERLAY_TYPES = ['image', 'shape', 'text', 'video'] as const;
const BACKGROUND_SOURCES = ['theme', 'local'] as const;
const MEDIA_ELEMENT_TYPES = ['image', 'video'] as const;
const PLAYLIST_ROW_KINDS = ['item', 'separator'] as const;

function decodeMediaReferences(value: unknown, context: CodecContext): BundleMediaReference[] {
  const references = expectArray(value, context, 'mediaReferences');
  references.forEach((reference, index) => {
    if (!isRecord(reference)) fail(child(context, `mediaReferences[${index}]`), 'must be an object');
    expectString(reference.source, child(context, `mediaReferences[${index}]`), 'source');
    const elementTypes = expectArray(reference.elementTypes, child(context, `mediaReferences[${index}]`), 'elementTypes');
    elementTypes.forEach((elementType, typeIndex) => {
      expectEnum(elementType, child(context, `mediaReferences[${index}].elementTypes[${typeIndex}]`), '', MEDIA_ELEMENT_TYPES);
    });
    expectFiniteNumber(reference.occurrenceCount, child(context, `mediaReferences[${index}]`), 'occurrenceCount');
  });
  return references as BundleMediaReference[];
}

function decodeBundleSlide(value: unknown, context: CodecContext): BundleSlide {
  if (!isRecord(value)) fail(context, 'slide must be an object');
  rejectUnknownKeys(value, context, ['id', 'width', 'height', 'notes', 'order', 'background', 'backgroundSource', 'elements']);
  expectString(value.id, context, 'id');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectString(value.notes, context, 'notes');
  expectFiniteNumber(value.order, context, 'order');
  if (value.background !== undefined && value.background !== null) {
    decodeSlideBackground(value.background, child(context, 'background'));
  }
  if (value.backgroundSource !== undefined) {
    expectEnum(value.backgroundSource, context, 'backgroundSource', BACKGROUND_SOURCES);
  }
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleSlide>(value);
}

function decodeLegacyBundleSlide(value: unknown, context: CodecContext): BundleSlideV2 {
  if (!isRecord(value)) fail(context, 'slide must be an object');
  expectString(value.id, context, 'id');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectString(value.notes, context, 'notes');
  expectFiniteNumber(value.order, context, 'order');
  if (value.background !== undefined && value.background !== null) decodeSlideBackground(value.background, child(context, 'background'));
  if (value.backgroundSource !== undefined) expectEnum(value.backgroundSource, context, 'backgroundSource', BACKGROUND_SOURCES);
  expectArray(value.elements, context, 'elements').forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  if (value.scriptBlocks !== undefined) {
    expectArray(value.scriptBlocks, context, 'scriptBlocks').forEach((block, index) => {
      const blockContext = child(context, `scriptBlocks[${index}]`);
      if (!isRecord(block)) fail(blockContext, 'must be an object');
      expectString(block.id, blockContext, 'id');
      expectString(block.text, blockContext, 'text');
      expectFiniteNumber(block.order, blockContext, 'order');
    });
  }
  return promoteValidated<BundleSlideV2>(value);
}

function decodeLegacyBundleItem(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'item must be an object');
  expectString(value.id, context, 'id');
  expectEnum(value.type, context, 'type', LEGACY_ITEM_TYPES);
  expectString(value.title, context, 'title');
  expectNullableString(value.themeId, context, 'themeId');
  expectFiniteNumber(value.order, context, 'order');
  expectArray(value.slides, context, 'slides').forEach((slide, index) => decodeLegacyBundleSlide(slide, child(context, `slides[${index}]`)));
}

function decodeBundleItem(value: unknown, context: CodecContext): BundleItem {
  if (!isRecord(value)) fail(context, 'item must be an object');
  rejectUnknownKeys(value, context, ['id', 'type', 'title', 'themeId', 'blankSlideMode', 'order', 'slides']);
  expectString(value.id, context, 'id');
  expectEnum(value.type, context, 'type', ITEM_TYPES);
  expectString(value.title, context, 'title');
  expectNullableString(value.themeId, context, 'themeId');
  if (value.blankSlideMode !== undefined) expectEnum(value.blankSlideMode, context, 'blankSlideMode', LYRIC_BLANK_SLIDE_MODES);
  if (value.type === 'presentation' && value.blankSlideMode !== undefined && value.blankSlideMode !== 'none') {
    fail(child(context, 'blankSlideMode'), 'is only supported for lyrics');
  }
  expectFiniteNumber(value.order, context, 'order');
  const slides = expectArray(value.slides, context, 'slides');
  slides.forEach((slide, index) => decodeBundleSlide(slide, child(context, `slides[${index}]`)));
  return promoteValidated<BundleItem>(value);
}

function decodeBundleTheme(value: unknown, context: CodecContext): BundleTheme {
  if (!isRecord(value)) fail(context, 'theme must be an object');
  rejectUnknownKeys(value, context, ['id', 'name', 'themeType', 'width', 'height', 'order', 'elements']);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.themeType, context, 'themeType', THEME_OWNER_TYPES);
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleTheme>(value);
}

function decodeBundleOverlay(value: unknown, context: CodecContext): BundleOverlay {
  if (!isRecord(value)) fail(context, 'overlay must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.type, context, 'type', OVERLAY_TYPES);
  expectFiniteNumber(value.x, context, 'x');
  expectFiniteNumber(value.y, context, 'y');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.opacity, context, 'opacity');
  expectFiniteNumber(value.zIndex, context, 'zIndex');
  expectBoolean(value.enabled, context, 'enabled');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  decodeOverlayAnimation(value.animation, child(context, 'animation'));
  return promoteValidated<BundleOverlay>(value);
}

function decodeBundleStage(value: unknown, context: CodecContext): BundleStage {
  if (!isRecord(value)) fail(context, 'stage must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleStage>(value);
}

/**
 * Decodes one flat playlist row, discriminated on `kind`. An `'item'` row's
 * owner-exclusivity rule is applied by the single interpretation point
 * (@core/deck-bundles' `getBundlePlaylistEntryReference`), not
 * re-derived here; a `'separator'` row owns no item and carries a label and
 * color instead.
 */
function decodeBundlePlaylistRow(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'row must be an object');
  expectString(value.id, context, 'id');
  const kind = expectEnum(value.kind, context, 'kind', PLAYLIST_ROW_KINDS);
  expectFiniteNumber(value.order, context, 'order');
  if (kind === 'item') {
    rejectUnknownKeys(value, context, ['id', 'kind', 'presentationId', 'lyricId', 'order']);
    expectNullableString(value.presentationId, context, 'presentationId');
    expectNullableString(value.lyricId, context, 'lyricId');
  } else {
    rejectUnknownKeys(value, context, ['id', 'kind', 'label', 'colorKey', 'order']);
    expectString(value.label, context, 'label');
    expectNullableString(value.colorKey, context, 'colorKey');
  }
}

function decodeLegacyBundlePlaylistV2(value: unknown, context: CodecContext): BundlePlaylistV2 {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectFiniteNumber(value.order, context, 'order');
  expectArray(value.rows, context, 'rows').forEach((row, rowIndex) => {
    const rowContext = child(context, `rows[${rowIndex}]`);
    if (!isRecord(row)) fail(rowContext, 'row must be an object');
    expectString(row.id, rowContext, 'id');
    const kind = expectEnum(row.kind, rowContext, 'kind', PLAYLIST_ROW_KINDS);
    expectFiniteNumber(row.order, rowContext, 'order');
    if (kind === 'item') {
      expectNullableString(row.presentationId, rowContext, 'presentationId');
      expectNullableString(row.lyricId, rowContext, 'lyricId');
      expectNullableString(row.talkId, rowContext, 'talkId');
    } else {
      expectString(row.label, rowContext, 'label');
      expectNullableString(row.colorKey, rowContext, 'colorKey');
    }
  });
  return promoteValidated<BundlePlaylistV2>(value);
}

function decodeBundlePlaylist(value: unknown, context: CodecContext): BundlePlaylist {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectFiniteNumber(value.order, context, 'order');
  const rows = expectArray(value.rows, context, 'rows');
  rows.forEach((row, rowIndex) => decodeBundlePlaylistRow(row, child(context, `rows[${rowIndex}]`)));
  return promoteValidated<BundlePlaylist>(value);
}

// ---------------------------------------------------------------------------
// Legacy (v1) bundle manifest decode + normalization (#219 item-model
// refactor, wave K). `decodeBundleManifest`'s legacy branch below decodes an
// untrusted v1 document with the functions in this section, then converts it
// to the current v3 shape with `normalizeBundleManifestV1` before returning
// — every other decoder in this module (and every caller of
// `decodeBundleManifest`) only ever sees v3 data.
// ---------------------------------------------------------------------------

function decodeLegacyBundleTheme(value: unknown, context: CodecContext): BundleThemeV1 {
  if (!isRecord(value)) fail(context, 'theme must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.kind, context, 'kind', BUNDLE_LEGACY_THEME_KINDS);
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleThemeV1>(value);
}

function decodeLegacyBundlePlaylist(value: unknown, context: CodecContext): BundlePlaylistV1 {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectString(value.libraryName, context, 'libraryName');
  expectFiniteNumber(value.order, context, 'order');
  const groups = expectArray(value.groups, context, 'groups');
  groups.forEach((group, groupIndex) => {
    const groupContext = child(context, `groups[${groupIndex}]`);
    if (!isRecord(group)) fail(groupContext, 'must be an object');
    expectString(group.id, groupContext, 'id');
    expectString(group.name, groupContext, 'name');
    expectNullableString(group.colorKey, groupContext, 'colorKey');
    expectFiniteNumber(group.order, groupContext, 'order');
    const entries = expectArray(group.entries, groupContext, 'entries');
    entries.forEach((entry, entryIndex) => {
      const entryContext = child(groupContext, `entries[${entryIndex}]`);
      if (!isRecord(entry)) fail(entryContext, 'must be an object');
      expectString(entry.id, entryContext, 'id');
      // talkId is optional in the v1 wire shape: omitted stays omitted, null
      // stays null; owner-exclusivity is a domain rule applied downstream
      // (@lumacast/protocol's `getBundlePlaylistEntryReference`), not
      // re-derived here.
      expectNullableString(entry.presentationId, entryContext, 'presentationId');
      expectNullableString(entry.lyricId, entryContext, 'lyricId');
      if (entry.talkId !== undefined) expectNullableString(entry.talkId, entryContext, 'talkId');
      expectFiniteNumber(entry.order, entryContext, 'order');
    });
  });
  return promoteValidated<BundlePlaylistV1>(value);
}

/**
 * Decodes an untrusted v1 (pre-#219) deck-bundle manifest — the
 * nested-group, `kind`-tagged-theme, `libraryName`-carrying shape. Reuses
 * The legacy item decoder accepts Talk items solely so normalization can
 * discard them before returning the current manifest.
 */
function decodeLegacyBundleManifest(value: Record<string, unknown>, context: CodecContext): BundleManifestV1 {
  expectString(value.exportedAt, context, 'exportedAt');

  const items = expectArray(value.items, context, 'items');
  items.forEach((item, index) => decodeLegacyBundleItem(item, child(context, `items[${index}]`)));

  const themes = expectArray(value.themes, context, 'themes');
  themes.forEach((theme, index) => decodeLegacyBundleTheme(theme, child(context, `themes[${index}]`)));

  decodeMediaReferences(value.mediaReferences, context);

  if (value.overlays !== undefined) {
    const overlays = expectArray(value.overlays, context, 'overlays');
    overlays.forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  }

  if (value.stages !== undefined) {
    const stages = expectArray(value.stages, context, 'stages');
    stages.forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  }

  if (value.playlists !== undefined) {
    const playlists = expectArray(value.playlists, context, 'playlists');
    playlists.forEach((playlist, index) => decodeLegacyBundlePlaylist(playlist, child(context, `playlists[${index}]`)));
  }

  return promoteValidated<BundleManifestV1>(value);
}

function normalizeLegacyBundlePlaylist(playlist: BundlePlaylistV1): BundlePlaylist {
  const rows: BundlePlaylistRow[] = [];
  // Canonical flattening order (decision D5, matching the SQL migration and
  // the project-backup transform): groups ordered by their own `order`, each
  // yielding one separator row (carrying its name/colorKey) followed by its
  // entries in the group's own order — every group yields a separator,
  // including an empty one. The whole flattened list is renumbered 0..n.
  const orderedGroups = playlist.groups.slice().sort((left, right) => left.order - right.order);
  for (const group of orderedGroups) {
    rows.push({ id: group.id, kind: 'separator', label: group.name, colorKey: group.colorKey, order: rows.length });
    const orderedEntries = group.entries.slice().sort((left, right) => left.order - right.order);
    for (const entry of orderedEntries) {
      if (entry.talkId) continue;
      rows.push({
        id: entry.id,
        kind: 'item',
        presentationId: entry.presentationId,
        lyricId: entry.lyricId,
        order: rows.length,
      });
    }
  }
  // `libraryName` is dropped (decision D4: the library concept is gone).
  return { id: playlist.id, name: playlist.name, order: playlist.order, rows };
}

/**
 * Converts a structurally-decoded v1 (pre-#219) bundle manifest into the
 * current v3 shape (decision D8). Pure and total: never throws on a document
 * that already passed `decodeLegacyBundleManifest`.
 *
 * - Talk items are discarded; retained item slides lose legacy script blocks.
 *   Overlays and stages are carried through verbatim.
 * - themes: `kind: 'lyrics'` → `themeType: 'lyric'`; `kind: 'overlays'` →
 *   `themeType: 'overlay'`; `kind: 'slides'` → `themeType: 'presentation'`
 *   (the copy lands in the presentation family). A slides theme referenced
 *   only by discarded Talk items is discarded too.
 * - playlists: flattened per `normalizeLegacyBundlePlaylist`; `libraryName`
 *   dropped (decision D4).
 * - `mediaReferences` is carried through as decoded: every real consumer
 *   (`inspectImportBundle`, `finalizeImportBundle`) recomputes it itself via
 *   `collectBundleMediaReferences` before using it, so a decode-time value
 *   only needs to be structurally valid, not perfectly accurate against the
 *   post-clone element set.
 */
export function normalizeBundleManifestV1(legacy: BundleManifestV1): BundleManifest {
  const retainedItems = legacy.items.filter(
    (item): item is BundleItemV2 & { type: ItemType } => item.type !== 'talk',
  );
  const retainedSlideThemeIds = new Set(retainedItems.flatMap((item) => item.themeId ? [item.themeId] : []));
  const themes: BundleTheme[] = legacy.themes
    .filter((theme) => theme.kind !== 'slides' || retainedSlideThemeIds.has(theme.id) || !legacy.items.some((item) => item.themeId === theme.id))
    .map((theme) => ({
      id: theme.id,
      name: theme.name,
      themeType: theme.kind === 'lyrics' ? 'lyric' : theme.kind === 'overlays' ? 'overlay' : 'presentation',
      width: theme.width,
      height: theme.height,
      order: theme.order,
      elements: theme.elements,
    }));
  const items: BundleItem[] = retainedItems.map((item) => ({
    ...item,
    slides: item.slides.map(({ scriptBlocks: _discarded, ...slide }) => slide),
  }));

  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: legacy.exportedAt,
    items,
    themes,
    mediaReferences: legacy.mediaReferences,
    ...(legacy.overlays !== undefined ? { overlays: legacy.overlays } : {}),
    ...(legacy.stages !== undefined ? { stages: legacy.stages } : {}),
    ...(legacy.playlists !== undefined ? { playlists: legacy.playlists.map(normalizeLegacyBundlePlaylist) } : {}),
  };
}

export function normalizeBundleManifestV2(legacy: BundleManifestV2): BundleManifest {
  const retainedItems = legacy.items.filter(
    (item): item is BundleItemV2 & { type: ItemType } => item.type !== 'talk',
  );
  const retainedItemIds = new Set(retainedItems.map((item) => item.id));
  const retainedThemeIds = new Set(legacy.themes.filter((theme) => theme.themeType !== 'talk').map((theme) => theme.id));
  const items: BundleItem[] = retainedItems.map((item) => ({
    ...item,
    themeId: item.themeId && retainedThemeIds.has(item.themeId) ? item.themeId : null,
    slides: item.slides.map(({ scriptBlocks: _discarded, ...slide }) => slide),
  }));
  const playlists: BundlePlaylist[] | undefined = legacy.playlists?.map((playlist) => ({
    id: playlist.id,
    name: playlist.name,
    order: playlist.order,
    rows: playlist.rows
      .filter((row) => row.kind === 'separator' || (!row.talkId && (row.presentationId ? retainedItemIds.has(row.presentationId) : row.lyricId ? retainedItemIds.has(row.lyricId) : false)))
      .map((row, order) => row.kind === 'separator'
        ? { ...row, order }
        : { id: row.id, kind: 'item', presentationId: row.presentationId, lyricId: row.lyricId, order }),
  }));
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: legacy.exportedAt,
    items,
    themes: legacy.themes.filter((theme): theme is BundleThemeV2 & { themeType: ThemeOwnerType } => theme.themeType !== 'talk'),
    mediaReferences: legacy.mediaReferences,
    ...(legacy.overlays !== undefined ? { overlays: legacy.overlays } : {}),
    ...(legacy.stages !== undefined ? { stages: legacy.stages } : {}),
    ...(playlists !== undefined ? { playlists } : {}),
  };
}

function decodeLegacyBundleManifestV2(value: Record<string, unknown>, context: CodecContext): BundleManifestV2 {
  expectString(value.exportedAt, context, 'exportedAt');
  expectArray(value.items, context, 'items').forEach((item, index) => decodeLegacyBundleItem(item, child(context, `items[${index}]`)));
  expectArray(value.themes, context, 'themes').forEach((theme, index) => {
    const themeContext = child(context, `themes[${index}]`);
    if (!isRecord(theme)) fail(themeContext, 'theme must be an object');
    expectString(theme.id, themeContext, 'id');
    expectString(theme.name, themeContext, 'name');
    expectEnum(theme.themeType, themeContext, 'themeType', LEGACY_THEME_OWNER_TYPES);
    expectFiniteNumber(theme.width, themeContext, 'width');
    expectFiniteNumber(theme.height, themeContext, 'height');
    expectFiniteNumber(theme.order, themeContext, 'order');
    expectArray(theme.elements, themeContext, 'elements').forEach((element, elementIndex) => decodeSlideElement(element, child(themeContext, `elements[${elementIndex}]`)));
  });
  decodeMediaReferences(value.mediaReferences, context);
  if (value.overlays !== undefined) expectArray(value.overlays, context, 'overlays').forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  if (value.stages !== undefined) expectArray(value.stages, context, 'stages').forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  if (value.playlists !== undefined) expectArray(value.playlists, context, 'playlists').forEach((playlist, index) => decodeLegacyBundlePlaylistV2(playlist, child(context, `playlists[${index}]`)));
  return promoteValidated<BundleManifestV2>(value);
}

/**
 * Decodes an untrusted deck-bundle manifest. Rejects unknown formats
 * explicitly. Version 1 (the pre-#219 nested-group shape) is decoded via
 * `decodeLegacyBundleManifest` and converted to the current v3 shape via
 * `normalizeBundleManifestV1` — a v1 document that fails that structural
 * decode is still rejected explicitly, never silently misparsed against the
 * current shape below. Rejects future versions explicitly, then validates the
 * full structural shape of items, themes, overlays, stages, playlists, and
 * every nested slide element, background, and animation.
 */
export function decodeBundleManifest(value: unknown, context: CodecContext): BundleManifest {
  if (!isRecord(value)) fail(context, 'manifest must be an object');

  if (value.format !== BUNDLE_FORMAT) {
    if (typeof value.format === 'string') {
      fail(context, `unsupported bundle format ${JSON.stringify(value.format)}`);
    }
    fail(context, 'bundle format must be a string');
  }
  if (value.version === BUNDLE_LEGACY_VERSION) {
    const legacy = decodeLegacyBundleManifest(value, context);
    return normalizeBundleManifestV1(legacy);
  }
  if (value.version === BUNDLE_PREVIOUS_VERSION) {
    return normalizeBundleManifestV2(decodeLegacyBundleManifestV2(value, context));
  }
  if (value.version !== BUNDLE_VERSION) {
    if (typeof value.version === 'number' && value.version > BUNDLE_VERSION) {
      fail(context, `future bundle version ${value.version} is not supported; this build supports version ${BUNDLE_VERSION}`);
    }
    fail(context, `unsupported bundle version ${describe(value.version)}; this build supports version ${BUNDLE_VERSION}`);
  }

  rejectUnknownKeys(value, context, [
    'format', 'version', 'exportedAt', 'items', 'themes', 'mediaReferences',
    'overlays', 'stages', 'playlists',
  ]);

  expectString(value.exportedAt, context, 'exportedAt');

  const items = expectArray(value.items, context, 'items');
  items.forEach((item, index) => decodeBundleItem(item, child(context, `items[${index}]`)));

  const themes = expectArray(value.themes, context, 'themes');
  themes.forEach((theme, index) => decodeBundleTheme(theme, child(context, `themes[${index}]`)));

  decodeMediaReferences(value.mediaReferences, context);

  if (value.overlays !== undefined) {
    const overlays = expectArray(value.overlays, context, 'overlays');
    overlays.forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  }

  if (value.stages !== undefined) {
    const stages = expectArray(value.stages, context, 'stages');
    stages.forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  }

  if (value.playlists !== undefined) {
    const playlists = expectArray(value.playlists, context, 'playlists');
    playlists.forEach((playlist, index) => decodeBundlePlaylist(playlist, child(context, `playlists[${index}]`)));
  }

  return promoteValidated<BundleManifest>(value);
}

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
  | { name: string; kind: 'nullableString' }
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
// Automation: cues, macros, trigger bindings. Cue payload decoding reuses
// decodeCuePayload above rather than re-validating the discriminated union.
// ---------------------------------------------------------------------------

const RPC_CUE_KINDS = [
  'overlay.activate',
  'overlay.clear',
  'overlay.clearAll',
  'mediaLayer.set',
  'video.arm',
  'video.clear',
  'audio.arm',
  'audio.clear',
  'stage.set',
  'stage.clear',
  'layer.clear',
  'layer.clearAll',
  'flow.lifecycle',
] as const;
const RPC_CUE_FAILURE_POLICIES = ['continue', 'abort'] as const;
const RPC_SCOPE_LEVELS = ['global', 'item', 'slide'] as const;
const RPC_ON_SCOPE_EXITS = ['cancel', 'revert', 'none'] as const;
const RPC_TRIGGER_TYPES = ['slide.take', 'slide.activate', 'slide.exit', 'app.startup'] as const;
const RPC_TRIGGER_BINDING_TARGET_TYPES = ['cue', 'macro'] as const;

export const decodeCueCreateInput: Decoder<CueCreateInput> = d.object({
  required: { kind: d.enumOf(RPC_CUE_KINDS), payload: decodeCuePayload },
  optional: { failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

export const decodeCueUpdateInput: Decoder<CueUpdateInput> = d.object({
  required: { id: d.string },
  optional: { kind: d.enumOf(RPC_CUE_KINDS), payload: decodeCuePayload, failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

const MACRO_CUE_ENTRY_FIELDS = {
  required: { cueId: d.string, orderIndex: d.finiteNumber },
  optional: { delayBeforeMs: d.finiteNumber, delayAfterMs: d.finiteNumber },
};
const MACRO_CUE_ENTRY = d.object(MACRO_CUE_ENTRY_FIELDS);
const MACRO_CUE_ENTRY_WITH_ID = d.object({
  required: MACRO_CUE_ENTRY_FIELDS.required,
  optional: { id: d.string, ...MACRO_CUE_ENTRY_FIELDS.optional },
});

export const decodeMacroCreateInput: Decoder<MacroCreateInput> = d.object({
  required: { name: d.string },
  optional: {
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    cues: d.arrayOf(MACRO_CUE_ENTRY),
  },
});

export const decodeMacroUpdateInput: Decoder<MacroUpdateInput> = d.object({
  required: { id: d.string },
  optional: {
    name: d.string,
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    cues: d.arrayOf(MACRO_CUE_ENTRY_WITH_ID),
  },
});

/**
 * `config` is intentionally free-form (`Record<string, unknown>` in the
 * domain type) — only its own type (an object) is checked, not its keys.
 */
export const decodeTriggerBindingCreateInput: Decoder<TriggerBindingCreateInput> = d.object({
  required: {
    triggerType: d.enumOf(RPC_TRIGGER_TYPES),
    // The wire format has always allowed omitting `sourceId` (it means "any source").
    sourceId: d.defaulted(d.nullable(d.string), null),
    targetType: d.enumOf(RPC_TRIGGER_BINDING_TARGET_TYPES),
    targetId: d.string,
  },
  optional: { config: d.record, enabled: d.boolean },
});

// ---------------------------------------------------------------------------
// Playback schedules (slide-timing / audio-sync automation records).
// `decodePlaybackSchedule` is the single reusable trust-boundary decoder for
// this family: the save RPC (`savePlaybackSchedule` in app/main/ipc.ts), the
// full-snapshot restore shape, and the snapshot-patch shape all route through
// it, so structural rules live in exactly one place. It validates shape only
// (discriminant, item-ref type/id/null, finite positive ms durations, unique
// step slides and marker ids/times) — never references. A schedule whose
// slides, item, or audio asset were deleted still decodes structurally, so
// undo/redo restore and persisted reads keep permitting stale records; the
// strict new-save reference checks (slide ownership, audio-asset type,
// enabled-requires-bindings) live in the repository's `savePlaybackSchedule`,
// the one layer that holds the referenced rows.
// ---------------------------------------------------------------------------

/** Discriminant values for PlaybackSchedule (mirrors @lumacast/automation). */
export const PLAYBACK_SCHEDULE_KINDS = ['slide-timing', 'audio-sync'] as const;

/**
 * Safe upper bound for step durations and marker times: 24 hours, well under
 * the 2^31-1 ms ceiling a timer handle can schedule against, and finite by
 * construction.
 */
export const MAX_PLAYBACK_SCHEDULE_DURATION_MS = 24 * 60 * 60 * 1000;

const PLAYBACK_SCHEDULE_ITEM_TYPES = ['presentation', 'lyric'] as const;

/** Stable schedule id for a slide-timing record bound to `itemRef` (as used by the UI). */
export function buildSlideTimingScheduleId(itemRef: { type: string; id: string }): string {
  return `timing:${itemRef.type}:${itemRef.id}`;
}

/** Stable schedule id for the audio-sync record owned by `audioAssetId` (as used by the UI). */
export function buildAudioSyncScheduleId(audioAssetId: string): string {
  return `audio:${audioAssetId}`;
}

function expectNonEmptyString(value: unknown, context: CodecContext, field: string): string {
  const result = expectString(value, context, field);
  if (result.length === 0) fail(child(context, field), 'must be a non-empty string');
  return result;
}

function decodeScheduleItemRef(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, `must be an object, got ${describe(value)}`);
  rejectUnknownKeys(value, context, ['type', 'id']);
  expectEnum(value.type, context, 'type', PLAYBACK_SCHEDULE_ITEM_TYPES);
  expectNonEmptyString(value.id, context, 'id');
}

function decodeScheduleDurationMs(value: unknown, context: CodecContext, field: string): number {
  const durationMs = expectFiniteNumber(value, context, field);
  if (durationMs < 1) fail(child(context, field), `must be >= 1, got ${durationMs}`);
  if (durationMs > MAX_PLAYBACK_SCHEDULE_DURATION_MS) {
    fail(child(context, field), `must be <= ${MAX_PLAYBACK_SCHEDULE_DURATION_MS}, got ${durationMs}`);
  }
  return durationMs;
}

/**
 * Strict structural decode of one PlaybackSchedule. Rejects unknown
 * top-level keys, a missing/unknown `kind` discriminant, a malformed
 * nullable `itemRef`, non-finite or out-of-range ms durations, duplicate
 * step slides, and duplicate marker ids or times. Binding rules (only
 * enabled schedules require an itemRef and destinations) and reference
 * rules (slide ownership, audio-asset type) are intentionally NOT checked
 * here — see the section comment above.
 */
export function decodePlaybackSchedule(value: unknown, context: CodecContext): PlaybackSchedule {
  if (!isRecord(value)) fail(context, 'schedule must be an object');
  rejectUnknownKeys(value, context, ['id', 'itemRef', 'enabled', 'kind', 'steps', 'audioAssetId', 'markers']);
  expectNonEmptyString(value.id, context, 'id');
  if (value.itemRef !== null) {
    decodeScheduleItemRef(value.itemRef, child(context, 'itemRef'));
  }
  expectBoolean(value.enabled, context, 'enabled');
  const kind = expectEnum(value.kind, context, 'kind', PLAYBACK_SCHEDULE_KINDS);

  if (kind === 'slide-timing') {
    if (value.audioAssetId !== undefined) fail(child(context, 'audioAssetId'), 'must not be present on a slide-timing schedule');
    if (value.markers !== undefined) fail(child(context, 'markers'), 'must not be present on a slide-timing schedule');
    const steps = expectArray(value.steps, context, 'steps');
    const seenSlides = new Set<string>();
    steps.forEach((step, index) => {
      const stepContext = child(context, `steps[${index}]`);
      if (!isRecord(step)) fail(stepContext, 'must be an object');
      rejectUnknownKeys(step, stepContext, ['slideId', 'durationMs']);
      const slideId = expectNonEmptyString(step.slideId, stepContext, 'slideId');
      decodeScheduleDurationMs(step.durationMs, stepContext, 'durationMs');
      if (seenSlides.has(slideId)) fail(child(stepContext, 'slideId'), `duplicate slide ${JSON.stringify(slideId)}`);
      seenSlides.add(slideId);
    });
  } else {
    if (value.steps !== undefined) fail(child(context, 'steps'), 'must not be present on an audio-sync schedule');
    expectNonEmptyString(value.audioAssetId, context, 'audioAssetId');
    const markers = expectArray(value.markers, context, 'markers');
    const seenIds = new Set<string>();
    const seenTimes = new Set<number>();
    markers.forEach((marker, index) => {
      const markerContext = child(context, `markers[${index}]`);
      if (!isRecord(marker)) fail(markerContext, 'must be an object');
      rejectUnknownKeys(marker, markerContext, ['id', 'timeMs', 'slideId']);
      const markerId = expectNonEmptyString(marker.id, markerContext, 'id');
      if (seenIds.has(markerId)) fail(child(markerContext, 'id'), `duplicate marker id ${JSON.stringify(markerId)}`);
      seenIds.add(markerId);
      const timeMs = expectFiniteNumber(marker.timeMs, markerContext, 'timeMs');
      if (timeMs < 0) fail(child(markerContext, 'timeMs'), `must be >= 0, got ${timeMs}`);
      if (timeMs > MAX_PLAYBACK_SCHEDULE_DURATION_MS) {
        fail(child(markerContext, 'timeMs'), `must be <= ${MAX_PLAYBACK_SCHEDULE_DURATION_MS}, got ${timeMs}`);
      }
      if (seenTimes.has(timeMs)) fail(child(markerContext, 'timeMs'), `duplicate marker time ${timeMs}`);
      seenTimes.add(timeMs);
      if (marker.slideId !== null) {
        expectNonEmptyString(marker.slideId, markerContext, 'slideId');
      }
    });
  }

  return promoteValidated<PlaybackSchedule>(value);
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
const LYRIC_BLANK_SLIDE_MODES = ['none', 'start', 'end', 'both'] as const;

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

// ---------------------------------------------------------------------------
// NDI output name, RPC config input, and the persisted config file's map.
// The RPC codec and the stored-file codec deliberately have different
// unknown-field policies: `decodeNdiOutputConfigInput` is a capability
// boundary (renderer-controlled) and rejects unknown fields; the persisted
// file is written by the app itself across versions (not attacker-
// controlled) and `decodeStoredNdiOutputConfigMap` ignores unrecognized keys
// so a newer build's config still loads in an older one — the "compatibility-
// tolerant stored preferences" case named in issue #150's fixed decisions.
// ---------------------------------------------------------------------------

const RPC_NDI_OUTPUT_NAMES: readonly NdiOutputName[] = ['audience', 'stage'];
const MAX_NDI_TELEMETRY_COUNT = Number.MAX_SAFE_INTEGER;
const MAX_NDI_TELEMETRY_DURATION_MS = 60_000;
const MAX_NDI_TELEMETRY_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_NDI_TELEMETRY_ID_LENGTH = 128;
const NDI_TELEMETRY_ID_PATTERN = /^[A-Za-z0-9:_-]+$/;

function readBoundedNonNegativeFiniteNumber(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function readBoundedNonNegativeInteger(value: unknown, max: number): number | null {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= max
    ? value
    : null;
}

function readTelemetryId(value: unknown): string | null {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_NDI_TELEMETRY_ID_LENGTH
    && NDI_TELEMETRY_ID_PATTERN.test(value)
    ? value
    : null;
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? value as T
    : null;
}

function sanitizeRendererFrameDropReasons(
  value: unknown,
  canonicalBackpressureCount: number | null,
): Partial<NdiFrameDropReasonCounts> | undefined {
  if (!isRecord(value)) return undefined;
  const sanitized: Partial<NdiFrameDropReasonCounts> = {};
  for (const reason of NDI_RENDERER_FRAME_DROP_REASONS) {
    if (reason === 'backpressure' && canonicalBackpressureCount !== null) {
      if (canonicalBackpressureCount > 0) sanitized.backpressure = canonicalBackpressureCount;
      continue;
    }
    const count = readBoundedNonNegativeInteger(value[reason], MAX_NDI_TELEMETRY_COUNT);
    if (count !== null) sanitized[reason] = count;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeRendererTakeTelemetry(value: Record<string, unknown>): Pick<
  NdiFrameTelemetry,
  'takeKind' | 'takeReason' | 'takeSessionId' | 'takeSequenceId' | 'takeIssuedAtMs'
> {
  const takeKind = readEnum(value.takeKind, NDI_TAKE_KINDS);
  if (takeKind !== 'take' && takeKind !== 'activate') return {};

  const takeReason = readEnum(value.takeReason, NDI_TAKE_REASONS);
  const takeSessionId = readTelemetryId(value.takeSessionId);
  const takeSequenceId = readBoundedNonNegativeInteger(value.takeSequenceId, MAX_NDI_TELEMETRY_COUNT);
  const takeIssuedAtMs = readBoundedNonNegativeFiniteNumber(value.takeIssuedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (!takeReason || !takeSessionId || takeSequenceId === null || takeIssuedAtMs === null) return {};
  return {
    takeKind,
    takeReason,
    takeSessionId,
    takeSequenceId,
    takeIssuedAtMs,
  };
}

/**
 * Sanitizes optional renderer-provided frame telemetry at the IPC/engine trust
 * boundary. Telemetry is advisory: malformed fields are dropped or zeroed, and
 * must never make a successfully-sent native frame look like a send failure.
 */
export function sanitizeNdiFrameTelemetry(value: unknown): NdiFrameTelemetry | undefined {
  if (!isRecord(value)) return undefined;

  const canonicalBackpressureCount =
    readBoundedNonNegativeInteger(value.framesDroppedBackpressure, MAX_NDI_TELEMETRY_COUNT)
    ?? (isRecord(value.dropReasons)
      ? readBoundedNonNegativeInteger(value.dropReasons.backpressure, MAX_NDI_TELEMETRY_COUNT)
      : null);

  const telemetry: NdiFrameTelemetry = {
    captureDurationMs: readBoundedNonNegativeFiniteNumber(value.captureDurationMs, MAX_NDI_TELEMETRY_DURATION_MS) ?? 0,
    readbackDurationMs: readBoundedNonNegativeFiniteNumber(value.readbackDurationMs, MAX_NDI_TELEMETRY_DURATION_MS) ?? 0,
    skippedCaptures: readBoundedNonNegativeInteger(value.skippedCaptures, MAX_NDI_TELEMETRY_COUNT) ?? 0,
    framesDroppedBackpressure: canonicalBackpressureCount ?? 0,
    correctiveFrameRetries: readBoundedNonNegativeInteger(value.correctiveFrameRetries, MAX_NDI_TELEMETRY_COUNT) ?? 0,
  };

  const attemptId = readTelemetryId(value.attemptId);
  if (attemptId) telemetry.attemptId = attemptId;

  const dropReasons = sanitizeRendererFrameDropReasons(value.dropReasons, canonicalBackpressureCount);
  if (dropReasons) telemetry.dropReasons = dropReasons;

  const signatureChangedAtMs = readBoundedNonNegativeFiniteNumber(value.signatureChangedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (signatureChangedAtMs !== null) telemetry.signatureChangedAtMs = signatureChangedAtMs;

  Object.assign(telemetry, sanitizeRendererTakeTelemetry(value));

  const captureStartedAtMs = readBoundedNonNegativeFiniteNumber(value.captureStartedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (captureStartedAtMs !== null) telemetry.captureStartedAtMs = captureStartedAtMs;

  const rendererSendAtMs = readBoundedNonNegativeFiniteNumber(value.rendererSendAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (rendererSendAtMs !== null) telemetry.rendererSendAtMs = rendererSendAtMs;

  const mainReceivedAtMs = readBoundedNonNegativeFiniteNumber(value.mainReceivedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (mainReceivedAtMs !== null) telemetry.mainReceivedAtMs = mainReceivedAtMs;

  const proxyForwardedAtMs = readBoundedNonNegativeFiniteNumber(value.proxyForwardedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (proxyForwardedAtMs !== null) telemetry.proxyForwardedAtMs = proxyForwardedAtMs;

  const hostReceivedAtMs = readBoundedNonNegativeFiniteNumber(value.hostReceivedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (hostReceivedAtMs !== null) telemetry.hostReceivedAtMs = hostReceivedAtMs;

  return telemetry;
}

export function decodeNdiOutputName(value: unknown, context: CodecContext, field = 'name'): NdiOutputName {
  return expectEnum(value, context, field, RPC_NDI_OUTPUT_NAMES);
}

export function decodeNdiOutputConfigInput(value: unknown, context: CodecContext): Partial<NdiOutputConfig> {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['senderName', 'withAlpha']);
  checkOptionalFields(value, context, { senderName: 'string', withAlpha: 'boolean' });
  return promoteValidated<Partial<NdiOutputConfig>>(value);
}

function decodeStoredNdiOutputConfigEntry(value: unknown, context: CodecContext): NdiOutputConfig {
  if (!isRecord(value)) fail(context, 'must be an object');
  const senderName = expectString(value.senderName, context, 'senderName');
  const withAlpha = expectBoolean(value.withAlpha, context, 'withAlpha');
  // Extra keys beyond senderName/withAlpha are ignored, not rejected — see
  // the section comment above.
  return { senderName, withAlpha };
}

/**
 * Decodes the persisted NDI output config file's `outputs` map. Both
 * `audience` and `stage` must be present with a valid `senderName` and
 * `withAlpha`; any other key, at any level of this shape, is tolerated and
 * ignored rather than rejected (see the section comment above).
 */
export function decodeStoredNdiOutputConfigMap(value: unknown, context: CodecContext): NdiOutputConfigMap {
  if (!isRecord(value)) fail(context, 'must be an object');
  return {
    audience: decodeStoredNdiOutputConfigEntry(value.audience, child(context, 'audience')),
    stage: decodeStoredNdiOutputConfigEntry(value.stage, child(context, 'stage')),
  };
}

// ---------------------------------------------------------------------------
// Full-state snapshot restore (restoreFromSnapshot)
// ---------------------------------------------------------------------------

// #219 item-model refactor decision D4/D5: `libraries`/`libraryBundles`/
// `collections` are gone — playlists ship as two ordinary flat-row families
// (`playlists`, `playlistEntries`) like every other table, not a derived
// tree. `themes` splits into three per-owner arrays (decision D2).
const APP_SNAPSHOT_ARRAY_FIELDS = [
  'presentations',
  'lyrics',
  'slides',
  'slideElements',
  'mediaAssets',
  'overlays',
  'presentationThemes',
  'lyricThemes',
  'overlayThemes',
  'stages',
  'playlists',
  'playlistEntries',
  'cues',
  'macros',
  'triggerBindings',
  'playbackSchedules',
  'slideTags',
  'timers',
] as const;

/**
 * Expected primitive kind for a snapshot row field, keyed by **field name
 * across every family** rather than per entity.
 *
 * This is deliberately not a per-family field spec. Issue #150's fixed
 * decisions forbid mirroring internal domain types at this boundary, and
 * sixteen hand-written per-entity decoders would be exactly that mirror — a
 * second copy of `app/core/domain` to keep in sync. What this map encodes
 * instead is the naming convention the domain families already share: `order`
 * and `zIndex` are numbers wherever they appear, `createdAt` and every
 * `*Id` are strings, `enabled` and `loopEnabled` are booleans. It is checked
 * against every family uniformly, so it grows only when a genuinely new field
 * name enters the domain, and no family can drift away from it silently.
 *
 * Fields whose value is structured (`payload`, `background`, `elements`,
 * `animation`, `config`, `cues`, `reference`) are absent here on purpose:
 * those already have owning decoders, and `checkSnapshotRow` routes to them.
 */
const SNAPSHOT_ROW_FIELD_KINDS: Readonly<Record<string, 'string' | 'number' | 'boolean'>> = {
  // Identity and free text
  id: 'string',
  name: 'string',
  title: 'string',
  description: 'string',
  notes: 'string',
  text: 'string',
  src: 'string',
  thumbnailSrc: 'string',
  colorKey: 'string',
  label: 'string',
  createdAt: 'string',
  updatedAt: 'string',
  // Discriminants and enum-valued columns. Checked as strings only: the
  // *allowed values* are each family's own business, and several are already
  // enforced by the structured decoders below or by the database schema.
  type: 'string',
  kind: 'string',
  layer: 'string',
  backgroundSource: 'string',
  blankSlideMode: 'string',
  scopeLevel: 'string',
  onScopeExit: 'string',
  failurePolicy: 'string',
  triggerType: 'string',
  targetType: 'string',
  // Foreign keys and owner pointers
  slideId: 'string',
  playlistId: 'string',
  macroId: 'string',
  cueId: 'string',
  themeId: 'string',
  presentationThemeId: 'string',
  lyricThemeId: 'string',
  overlayThemeId: 'string',
  overlayId: 'string',
  stageId: 'string',
  assetId: 'string',
  presentationId: 'string',
  lyricId: 'string',
  tagId: 'string',
  sourceId: 'string',
  targetId: 'string',
  sourceThemeElementId: 'string',
  audioAssetId: 'string',
  // Geometry, ordering, and timings
  order: 'number',
  orderIndex: 'number',
  x: 'number',
  y: 'number',
  width: 'number',
  height: 'number',
  duration: 'number',
  rotation: 'number',
  opacity: 'number',
  zIndex: 'number',
  delayBeforeMs: 'number',
  delayAfterMs: 'number',
  durationMs: 'number',
  autoClearDurationMs: 'number',
  loopCount: 'number',
  codec: 'string',
  // Timers (ADR-0042)
  durationSeconds: 'number',
  targetTime: 'string',
  elapsedStartSeconds: 'number',
  elapsedEndSeconds: 'number',
  format: 'string',
  // Flags
  enabled: 'boolean',
  loopEnabled: 'boolean',
  allowOverrun: 'boolean',
};

/**
 * Checks the primitive fields of one snapshot row against
 * `SNAPSHOT_ROW_FIELD_KINDS`.
 *
 * Two deliberate leniencies, both chosen so this pass can only ever *narrow*
 * what is accepted and can never reject a snapshot today's code accepts:
 *
 * - **An unrecognized field name is ignored.** A field this map has not heard
 *   of is not this map's business; failing on it would make adding a domain
 *   field a breaking change to undo/redo.
 * - **`null` and `undefined` always pass.** Which fields are nullable or
 *   optional varies per family (`themeId` is optional on Presentation/Lyric,
 *   the seven owner FKs on `Slide` are null for all but one,
 *   `loopCount: number | null` means "loop forever"), and encoding that here
 *   would be the per-family
 *   mirror this map exists to avoid. Getting it wrong in the strict direction
 *   would reject legitimate snapshots — the failure mode that took undo/redo
 *   out entirely before this change.
 *
 * What is left is the case that actually corrupts data: a field that is
 * *present with a value of the wrong type*. SQLite column affinity silently
 * coerces many of those rather than rejecting them (a string in an INTEGER
 * column, a number in a TEXT column), so they survive the restore transaction
 * and persist as corrupt rows.
 */
function checkSnapshotRowFields(row: Record<string, unknown>, context: CodecContext): void {
  for (const [field, value] of Object.entries(row)) {
    const kind = SNAPSHOT_ROW_FIELD_KINDS[field];
    if (kind === undefined) continue;
    if (value === null || value === undefined) continue;

    if (kind === 'string') expectString(value, context, field);
    else if (kind === 'number') expectFiniteNumber(value, context, field);
    else expectBoolean(value, context, field);
  }
}

/** A structured field on a row, delegated to the decoder that already owns it. */
function checkSnapshotRowStructure(field: string, row: Record<string, unknown>, context: CodecContext): void {
  switch (field) {
    case 'slideElements':
      // The element decoder already validates base fields plus the payload
      // variant for the element's own `type`, recursing into group children.
      decodeSlideElement(row, context);
      return;
    case 'slides':
      if (row.kind === 'talk' || row.kind === 'talkTheme') {
        fail(child(context, 'kind'), `unsupported slide kind ${JSON.stringify(row.kind)}`);
      }
      if (row.background !== null && row.background !== undefined) {
        decodeSlideBackground(row.background, child(context, 'background'));
      }
      return;
    case 'playlistEntries':
      if (row.kind === 'item') {
        if (!isRecord(row.reference)) fail(child(context, 'reference'), 'must be an object');
        rejectUnknownKeys(row.reference, child(context, 'reference'), ['type', 'id']);
        expectEnum(row.reference.type, child(context, 'reference'), 'type', ITEM_TYPES);
        expectString(row.reference.id, child(context, 'reference'), 'id');
      }
      return;
    case 'presentationThemes':
    case 'lyricThemes':
    case 'overlayThemes':
    case 'stages':
    case 'overlays': {
      if (row.background !== null && row.background !== undefined) {
        decodeSlideBackground(row.background, child(context, 'background'));
      }
      const elements = expectArray(row.elements, context, 'elements');
      elements.forEach((element, index) => {
        decodeSlideElement(element, child(context, `elements[${index}]`));
      });
      if (field === 'overlays' && row.animation !== undefined) {
        decodeOverlayAnimation(row.animation, child(context, 'animation'));
      }
      return;
    }
    case 'cues':
      decodeCuePayload(row.payload, child(context, 'payload'));
      return;
    case 'macros': {
      const cues = expectArray(row.cues, context, 'cues');
      cues.forEach((macroCue, index) => {
        const cueContext = child(context, `cues[${index}]`);
        if (!isRecord(macroCue)) fail(cueContext, 'must be an object');
        checkSnapshotRowFields(macroCue, cueContext);
        // A MacroCue embeds the full cue it steps through.
        if (!isRecord(macroCue.cue)) fail(child(cueContext, 'cue'), 'must be an object');
        checkSnapshotRowFields(macroCue.cue, child(cueContext, 'cue'));
        decodeCuePayload(macroCue.cue.payload, child(cueContext, 'cue.payload'));
      });
      return;
    }
    case 'triggerBindings':
      // `config: Record<string, unknown>` is deliberately open — its shape is
      // the trigger's business, not the boundary's. Only the container type is
      // asserted, since a non-object reaches the persistence layer as one.
      if (row.config !== null && row.config !== undefined && !isRecord(row.config)) {
        fail(child(context, 'config'), `must be an object, got ${describe(row.config)}`);
      }
      return;
    case 'playbackSchedules': {
      // The single reusable schedule decoder: structural only, so stale
      // references (deleted slides/items/assets) still decode here and only
      // fail the strict new-save checks in the repository.
      decodePlaybackSchedule(row, context);
      return;
    }
    case 'slideTags': {
      decodeSlideTag(row, context);
      return;
    }
    case 'timers': {
      // Full-row decode (not just thresholds): `kind`/`format` are only
      // type-checked as strings by `checkSnapshotRowFields` above, so the
      // enum membership check lives here, same as every other structured
      // family in this switch.
      decodeTimer(row, context);
      return;
    }
    default:
      return;
  }
}

/**
 * Validates a full-state snapshot before `restoreFromSnapshot` clears and
 * repopulates every application table — the destructive side effect this
 * boundary exists to run before.
 *
 * Depth (issue #224, deepening #150's shallow pass). Three layers, none of
 * which mirrors a domain type:
 *
 * 1. Every entity array named in `AppSnapshot` must be present and hold
 *    objects; flat-row families must carry a string `id` (as before).
 * 2. Every recognized primitive field on every row is type-checked against
 *    `SNAPSHOT_ROW_FIELD_KINDS`, a convention map shared by all families.
 * 3. Structured fields are delegated to the decoders that already own them —
 *    `decodeSlideElement` (which validates the payload variant against the
 *    element's own `type`), `decodeSlideBackground`, `decodeOverlayAnimation`,
 *    `decodeCuePayload`.
 *
 * On the destructive-transaction framing: `restoreFromSnapshot` wraps its
 * deletes and inserts in a single `db.transaction(...)`, so a row that makes
 * `.run()` throw rolls the deletes back and does not destroy data. The risk
 * this closes is therefore **silent corruption**, not data loss: SQLite column
 * affinity coerces rather than rejects many wrong-typed bindings (a numeric
 * string into an INTEGER column, a number into a TEXT column), and structured
 * fields are `JSON.stringify`-ed, so a malformed payload persists intact and
 * only fails much later on read. Those survive the transaction. Validating
 * here also turns an opaque mid-transaction SQLite `TypeError` into a boundary
 * error naming the exact row and field.
 */
export function decodeAppSnapshotShape(value: unknown, context: CodecContext): AppSnapshot {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, APP_SNAPSHOT_ARRAY_FIELDS);

  for (const field of APP_SNAPSHOT_ARRAY_FIELDS) {
    const raw = (value as Record<string, unknown>)[field];
    // `playbackSchedules` is optional for backward compatibility: snapshots
    // persisted or serialized before the schedule family existed carry no
    // such key, and must still decode (as an empty schedule list) rather
    // than failing the restore.
    const items = (field === 'playbackSchedules' || field === 'slideTags' || field === 'timers') && raw === undefined
      ? []
      : expectArray(raw, context, field);

    items.forEach((item, index) => {
      const itemContext = child(context, `${field}[${index}]`);

      if (!isRecord(item)) fail(itemContext, 'must be an object');
      if ('talkId' in item) fail(child(itemContext, 'talkId'), 'unknown field');
      if ('talkThemeId' in item) fail(child(itemContext, 'talkThemeId'), 'unknown field');
      expectString(item.id, itemContext, 'id');
      checkSnapshotRowFields(item, itemContext);
      checkSnapshotRowStructure(field, item, itemContext);
    });
  }

  return promoteValidated<AppSnapshot>({ playbackSchedules: [], slideTags: [], timers: [], ...(value as object) });
}

/**
 * Validates a partial snapshot patch before `applySnapshotPatch` mutates only
 * the tables named on the wire payload. Unlike `decodeAppSnapshotShape`, this
 * only walks tables actually present in `upserts`/`deletes`; missing table keys
 * mean "no change".
 */
export function decodeSnapshotPatchShape(
  value: unknown,
  context: CodecContext,
): import('./snapshot-patch').SnapshotPatch {
  if (!isRecord(value)) fail(context, 'must be an object');
  expectFiniteNumber(value.version, context, 'version');

  const upserts = value.upserts;
  if (!isRecord(upserts)) fail(context, 'upserts must be an object');

  const deletes = value.deletes;
  if (!isRecord(deletes)) fail(context, 'deletes must be an object');

  rejectUnknownKeys(value, context, ['version', 'upserts', 'deletes']);
  rejectUnknownKeys(upserts, child(context, 'upserts'), APP_SNAPSHOT_ARRAY_FIELDS);
  rejectUnknownKeys(deletes, child(context, 'deletes'), APP_SNAPSHOT_ARRAY_FIELDS);

  for (const field of APP_SNAPSHOT_ARRAY_FIELDS) {
    const upsertRows = upserts[field];
    if (upsertRows !== undefined) {
      const items = expectArray(upsertRows, child(context, 'upserts'), field);
      items.forEach((item, index) => {
        const itemContext = child(context, `upserts.${field}[${index}]`);
        if (!isRecord(item)) fail(itemContext, 'must be an object');
        if ('talkId' in item) fail(child(itemContext, 'talkId'), 'unknown field');
        if ('talkThemeId' in item) fail(child(itemContext, 'talkThemeId'), 'unknown field');
        expectString(item.id, itemContext, 'id');
        checkSnapshotRowFields(item, itemContext);
        checkSnapshotRowStructure(field, item, itemContext);
      });
    }

    const deletedIds = deletes[field];
    if (deletedIds !== undefined) {
      const ids = expectArray(deletedIds, child(context, 'deletes'), field);
      ids.forEach((id, index) => {
        expectString(id, child(context, `deletes.${field}[${index}]`), 'value');
      });
    }
  }

  return promoteValidated<import('./snapshot-patch').SnapshotPatch>(value);
}
