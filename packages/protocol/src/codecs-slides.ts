// Slide element, background and overlay-animation codecs.

import type { SlideBackground, SlideElement, SlideElementPayload, SlideElementType, OverlayAnimation, ThemeOwnerType } from '@lumacast/composition';
import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys, checkOptionalFields, decodePersisted, expectArray, expectBoolean, expectEnum, expectFiniteNumber, expectNullableString, expectString, type CodecContext } from '@lumacast/kernel';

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


// ---------------------------------------------------------------------------
// Slide element payloads and elements
// ---------------------------------------------------------------------------

export const SLIDE_ELEMENT_TYPES: readonly SlideElementType[] = ['text', 'image', 'video', 'shape', 'group'];
export const ELEMENT_LAYERS = ['background', 'media', 'content'] as const;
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
      expectNullableString(value.mediaAssetId, context, 'mediaAssetId');
      checkOptionalFields(value, context, VISUAL_OPTIONAL_FIELDS);
      if (value.fit !== undefined) expectEnum(value.fit, context, 'fit', MEDIA_FIT_VALUES);
      if (value.crop !== undefined && value.crop !== null) decodeMediaCrop(value.crop, child(context, 'crop'));
      if (value.cropFrame !== undefined && value.cropFrame !== null) decodeMediaCrop(value.cropFrame, child(context, 'cropFrame'));
      break;
    case 'video':
      expectString(value.src, context, 'src');
      expectNullableString(value.mediaAssetId, context, 'mediaAssetId');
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
export const THEME_OWNER_TYPES: readonly ThemeOwnerType[] = ['presentation', 'lyric', 'overlay'];
export const LYRIC_BLANK_SLIDE_MODES = ['none', 'start', 'end', 'both'] as const;
