// Slide element, payload and background parameter schemas (agent-facing).

import type { Id } from '@lumacast/kernel';
import type { SlideElementType, SlideElementBase, ElementVisualPayload, TextElementPayload, ImageElementPayload, VideoElementPayload, MediaCrop, ShapeElementPayload, TextHorizontalAlign, TextVerticalAlign, TextCaseTransform, StrokePosition, TextBindingKind, ClockFormat, TimerFormat, TimerKind, TextBinding, RichBody, RichBlock, RichRun, SlideBackgroundFit, SlideGradient, GradientStop } from '@lumacast/composition';
import { s } from './schema';
import type { Schema } from './schema';
import { asObjectSchema, idSchema } from './action-schemas-common';


// ---------------------------------------------------------------------------
// Slide element payloads (agent-facing: image/video carry `assetId` instead
// of the session-scoped `src` token).
// ---------------------------------------------------------------------------

const ELEMENT_LAYER_VALUES = ['background', 'media', 'content'] as const satisfies readonly SlideElementBase['layer'][];
export const elementLayerSchema = s.enum(ELEMENT_LAYER_VALUES);

const STROKE_POSITION_VALUES = ['inside', 'center', 'outside'] as const satisfies readonly StrokePosition[];
const strokePositionSchema = s.enum(STROKE_POSITION_VALUES);

const MEDIA_FIT_VALUES = ['cover', 'contain', 'fill'] as const satisfies readonly SlideBackgroundFit[];
const mediaFitSchema = s.enum(MEDIA_FIT_VALUES);
const mediaCropShapeSchema = s.object({
  x: s.number({ min: 0, max: 1 }),
  y: s.number({ min: 0, max: 1 }),
  width: s.number({ min: Number.MIN_VALUE, max: 1 }),
  height: s.number({ min: Number.MIN_VALUE, max: 1 }),
});
const mediaCropSchema = s.refine(
  mediaCropShapeSchema,
  (crop) => crop.x + crop.width <= 1 && crop.y + crop.height <= 1,
  'crop must be wholly within the source bounds',
) satisfies Schema<MediaCrop>;

// Every field shared by text/image/video/shape elements. Individually
// optional here; a variant that needs one required (e.g. shape's
// `fillColor`) overrides it when spreading this object into its own props.
const visualPayloadProps = {
  name: s.optional(s.string().describe('Display name shown in the layers panel')),
  visible: s.optional(s.boolean()),
  locked: s.optional(s.boolean()),
  flipX: s.optional(s.boolean()),
  flipY: s.optional(s.boolean()),
  fillEnabled: s.optional(s.boolean()),
  fillColor: s.optional(s.string().describe('Hex color, e.g. #RRGGBB or #RRGGBBAA')),
  strokeEnabled: s.optional(s.boolean()),
  strokeColor: s.optional(s.string().describe('Hex color')),
  strokeWidth: s.optional(s.number()),
  strokePosition: s.optional(strokePositionSchema),
  borderRadius: s.optional(s.number()),
  shadowEnabled: s.optional(s.boolean()),
  shadowColor: s.optional(s.string().describe('Hex color')),
  shadowBlur: s.optional(s.number()),
  shadowOffsetX: s.optional(s.number()),
  shadowOffsetY: s.optional(s.number()),
};

const TEXT_HORIZONTAL_ALIGN_VALUES = ['start', 'end', 'left', 'right', 'center', 'justify'] as const satisfies readonly TextHorizontalAlign[];
const TEXT_VERTICAL_ALIGN_VALUES = ['top', 'middle', 'bottom'] as const satisfies readonly TextVerticalAlign[];
const TEXT_CASE_TRANSFORM_VALUES = ['none', 'uppercase', 'sentence'] as const satisfies readonly TextCaseTransform[];
const TEXT_BINDING_KIND_VALUES = [
  'timer',
  'clock',
  'current-slide-text',
  'next-slide-text',
  'slide-notes',
  'stage-message',
] as const satisfies readonly TextBindingKind[];
const CLOCK_FORMAT_VALUES = ['12h', '12h-seconds', '24h', '24h-seconds'] as const satisfies readonly ClockFormat[];
export const TIMER_FORMAT_VALUES = ['mm:ss', 'hh:mm:ss'] as const satisfies readonly TimerFormat[];
export const TIMER_KIND_VALUES = ['countdown', 'countdown-to-time', 'elapsed'] as const satisfies readonly TimerKind[];
const TEXT_FORMAT_VALUES = ['plain', 'rich'] as const;

const textBindingSchema = s.object({
  kind: s.enum(TEXT_BINDING_KIND_VALUES),
  timerId: s.optional(s.nullable(idSchema.describe('Linked Timer id (kind \'timer\')'))),
  clockFormat: s.optional(s.enum(CLOCK_FORMAT_VALUES)),
  /** @deprecated Legacy pre-timer-entity fields; still decoded so old bundles import. */
  timerDurationSeconds: s.optional(s.number()),
  /** @deprecated See `timerDurationSeconds`. */
  timerFormat: s.optional(s.enum(TIMER_FORMAT_VALUES)),
}) satisfies Schema<TextBinding>;

export const richRunSchema = s.object({
  text: s.string(),
  color: s.optional(s.string().describe('Hex color; overrides the box style for this run only')),
  weight: s.optional(s.number().describe('Numeric font weight, e.g. 400 or 700')),
  italic: s.optional(s.boolean()),
  underline: s.optional(s.boolean()),
  strikethrough: s.optional(s.boolean()),
  fontSize: s.optional(s.number().describe('Absolute px override for this run only')),
}) satisfies Schema<RichRun>;

const richBlockSchema = s.object({
  runs: s.array(richRunSchema),
  listType: s.optional(s.enum(['bullet', 'number'] as const)),
  indent: s.number(),
}) satisfies Schema<RichBlock>;

const richBodySchema: Schema<RichBody> = s.array(richBlockSchema);

const textElementPayloadSchema = s.object({
  ...visualPayloadProps,
  text: s.string(),
  fontFamily: s.string(),
  fontSize: s.number(),
  color: s.string().describe('Hex color, e.g. #RRGGBB'),
  alignment: s.enum(TEXT_HORIZONTAL_ALIGN_VALUES),
  verticalAlign: s.optional(s.enum(TEXT_VERTICAL_ALIGN_VALUES)),
  autoFit: s.optional(s.boolean()),
  autoFitMaxFontSize: s.optional(s.number()),
  caseTransform: s.optional(s.enum(TEXT_CASE_TRANSFORM_VALUES)),
  italic: s.optional(s.boolean()),
  underline: s.optional(s.boolean()),
  strikethrough: s.optional(s.boolean()),
  lineHeight: s.optional(s.number()),
  letterSpacing: s.optional(s.number().describe('Extra space between characters in px at the authored font size; default 0')),
  weight: s.optional(s.string().describe("Font weight, e.g. '400' or 'bold'")),
  textStrokeEnabled: s.optional(s.boolean()),
  textStrokeColor: s.optional(s.string()),
  textStrokeWidth: s.optional(s.number()),
  textStrokePosition: s.optional(strokePositionSchema),
  textShadowEnabled: s.optional(s.boolean()),
  textShadowColor: s.optional(s.string()),
  textShadowBlur: s.optional(s.number()),
  textShadowOffsetX: s.optional(s.number()),
  textShadowOffsetY: s.optional(s.number()),
  binding: s.optional(textBindingSchema),
  format: s.optional(s.enum(TEXT_FORMAT_VALUES).describe("'rich' means richBody is authoritative; 'plain'/absent means text is authoritative")),
  richBody: s.optional(richBodySchema),
}) satisfies Schema<TextElementPayload>;

/** Agent-facing deviation: `src` (a session-scoped `cast-media://` token) replaced by a stable `assetId`. */
export type AgentImageElementPayload = Omit<ImageElementPayload, 'src' | 'mediaAssetId'> & { assetId: Id };
/** Agent-facing deviation: `src` replaced by a stable `assetId`. */
export type AgentVideoElementPayload = Omit<VideoElementPayload, 'src' | 'mediaAssetId'> & { assetId: Id };

const agentImageElementPayloadSchema = s.object({
  ...visualPayloadProps,
  assetId: idSchema.describe('Image media asset id, from media.list'),
  fit: s.optional(mediaFitSchema),
  crop: s.optional(s.nullable(mediaCropSchema)),
  cropFrame: s.optional(s.nullable(mediaCropSchema)),
}) satisfies Schema<AgentImageElementPayload>;

const agentVideoElementPayloadSchema = s.object({
  ...visualPayloadProps,
  assetId: idSchema.describe('Video media asset id, from media.list'),
  autoplay: s.boolean(),
  loop: s.boolean(),
  muted: s.optional(s.boolean()),
  playbackRate: s.optional(s.number()),
  fit: s.optional(mediaFitSchema),
  crop: s.optional(s.nullable(mediaCropSchema)),
  cropFrame: s.optional(s.nullable(mediaCropSchema)),
}) satisfies Schema<AgentVideoElementPayload>;

// The domain `ShapeElementPayload` type declares fillColor/borderColor/
// borderWidth/borderRadius as all required (even though the hand-written RPC
// codec is more lenient in practice, per `SHAPE_OPTIONAL_FIELDS` in
// codecs.ts) — matched exactly here so this schema can satisfy
// `Schema<ShapeElementPayload>` and slot into `AgentSlideElementPayload`
// without a bespoke lenient variant.
const shapeElementPayloadSchema = s.object({
  ...visualPayloadProps,
  fillColor: s.string().describe('Hex color'),
  borderColor: s.string().describe('Hex color'),
  borderWidth: s.number(),
  borderRadius: s.number(),
}) satisfies Schema<ShapeElementPayload>;

/** Agent-facing deviation: group children are `AgentSlideElement[]`, recursively agent-ized. */
export interface AgentGroupElementPayload extends ElementVisualPayload {
  children: AgentSlideElement[];
}

export type AgentSlideElementPayload =
  | TextElementPayload
  | AgentImageElementPayload
  | AgentVideoElementPayload
  | ShapeElementPayload
  | AgentGroupElementPayload;

/** `SlideElement` with every image/video payload's `src` replaced by `assetId`, recursively through group children. */
export interface AgentSlideElement {
  id: Id;
  slideId: Id;
  type: SlideElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  zIndex: number;
  layer: SlideElementBase['layer'];
  createdAt: string;
  updatedAt: string;
  payload: AgentSlideElementPayload;
  sourceThemeElementId?: Id | null;
  themeOverrideKeys?: string[] | null;
}

function fullElementBaseProps() {
  return {
    id: idSchema,
    slideId: idSchema,
    x: s.number().describe("Horizontal position in px from the slide's left edge"),
    y: s.number().describe("Vertical position in px from the slide's top edge"),
    width: s.number(),
    height: s.number(),
    rotation: s.number().describe('Degrees, clockwise'),
    opacity: s.number().describe('0 (invisible) to 1 (fully opaque)'),
    zIndex: s.number().describe('Stacking order within the slide; higher draws on top'),
    layer: elementLayerSchema,
    createdAt: s.string(),
    updatedAt: s.string(),
    sourceThemeElementId: s.optional(s.nullable(idSchema)),
    themeOverrideKeys: s.optional(s.nullable(s.array(s.string()))),
  };
}

// Recursive: a group element's children are themselves full elements, which
// may themselves be groups. `s.lazy` defers evaluation past the mutual
// forward reference to `agentGroupPayloadSchema` below.
export const agentSlideElementSchema: Schema<AgentSlideElement> = s.lazy(() =>
  s.discriminatedUnion('type', [
    s.object({ ...fullElementBaseProps(), type: s.literal('text'), payload: textElementPayloadSchema }),
    s.object({ ...fullElementBaseProps(), type: s.literal('image'), payload: agentImageElementPayloadSchema }),
    s.object({ ...fullElementBaseProps(), type: s.literal('video'), payload: agentVideoElementPayloadSchema }),
    s.object({ ...fullElementBaseProps(), type: s.literal('shape'), payload: shapeElementPayloadSchema }),
    s.object({ ...fullElementBaseProps(), type: s.literal('group'), payload: agentGroupPayloadSchema }),
  ]),
);

const agentGroupPayloadSchema = s.object({
  ...visualPayloadProps,
  children: s.array(agentSlideElementSchema),
}) satisfies Schema<AgentGroupElementPayload>;

// ---------------------------------------------------------------------------
// element.create / element.createMany
// ---------------------------------------------------------------------------

/** Agent-facing deviation of `ElementCreateInput`: image/video payloads carry `assetId`, not `src`. */
export interface AgentElementCreateInput {
  id?: Id;
  slideId: Id;
  type: SlideElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  zIndex?: number;
  layer?: SlideElementBase['layer'];
  payload: AgentSlideElementPayload;
  sourceThemeElementId?: Id | null;
  themeOverrideKeys?: string[] | null;
}

function createElementBaseProps() {
  return {
    id: s.optional(idSchema),
    slideId: idSchema,
    x: s.number().describe("Horizontal position in px from the slide's left edge"),
    y: s.number().describe("Vertical position in px from the slide's top edge"),
    width: s.number(),
    height: s.number(),
    rotation: s.optional(s.number().describe('Degrees, clockwise; default 0')),
    opacity: s.optional(s.number().describe('0 (invisible) to 1 (fully opaque); default 1')),
    zIndex: s.optional(s.number().describe('Stacking order within the slide; higher draws on top')),
    layer: s.optional(elementLayerSchema),
    sourceThemeElementId: s.optional(s.nullable(idSchema)),
    themeOverrideKeys: s.optional(s.nullable(s.array(s.string()))),
  };
}

/**
 * Cross-validated against the sibling `type` field (mirrors
 * `decodeElementCreateInput`/`decodeSlideElementPayload` in codecs.ts, which
 * dispatch the payload validator off the declared `type` rather than
 * accepting any structurally-valid payload). Used directly as
 * `element.create`'s params (wrapped via `asObjectSchema`, since its own
 * root shape is a discriminated union) and as `element.createMany`'s array
 * item type (nested, no wrapping needed there).
 */
export const elementCreateVariantSchema = s.discriminatedUnion('type', [
  s.object({ ...createElementBaseProps(), type: s.literal('text'), payload: textElementPayloadSchema }),
  s.object({ ...createElementBaseProps(), type: s.literal('image'), payload: agentImageElementPayloadSchema }),
  s.object({ ...createElementBaseProps(), type: s.literal('video'), payload: agentVideoElementPayloadSchema }),
  s.object({ ...createElementBaseProps(), type: s.literal('shape'), payload: shapeElementPayloadSchema }),
  s.object({ ...createElementBaseProps(), type: s.literal('group'), payload: agentGroupPayloadSchema }),
]) satisfies Schema<AgentElementCreateInput>;

export const elementCreateSchema = asObjectSchema(elementCreateVariantSchema);

// ---------------------------------------------------------------------------
// element.update / element.updateMany
// ---------------------------------------------------------------------------

/**
 * Agent-facing deviation of `ElementUpdateInput`. `payload`, when present, is
 * NOT cross-validated against a `type` (there is none to cross-validate
 * against — see `decodeElementUpdateInput`'s own comment on why: the
 * existing row's `type` is only known one layer further in, in the
 * repository). `payload` here accepts any of the five payload shapes.
 */
export interface AgentElementUpdateInput {
  id: Id;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
  zIndex?: number;
  layer?: SlideElementBase['layer'];
  payload?: AgentSlideElementPayload;
  themeOverrideKeys?: string[] | null;
}

const agentSlideElementPayloadUnionSchema = s.union([
  textElementPayloadSchema,
  agentImageElementPayloadSchema,
  agentVideoElementPayloadSchema,
  shapeElementPayloadSchema,
  agentGroupPayloadSchema,
]) satisfies Schema<AgentSlideElementPayload>;

export const elementUpdateSchema = s.object({
  id: idSchema,
  x: s.optional(s.number()),
  y: s.optional(s.number()),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  rotation: s.optional(s.number()),
  opacity: s.optional(s.number()),
  zIndex: s.optional(s.number()),
  layer: s.optional(elementLayerSchema),
  payload: s.optional(agentSlideElementPayloadUnionSchema),
  themeOverrideKeys: s.optional(s.nullable(s.array(s.string()))),
}) satisfies Schema<AgentElementUpdateInput>;

// ---------------------------------------------------------------------------
// Slide backgrounds (agent-facing: image/video carry `assetId`, not `src`).
// ---------------------------------------------------------------------------

const gradientStopSchema = s.object({
  color: s.string().describe('Hex color'),
  position: s.number().describe('0-100, position along the gradient'),
}) satisfies Schema<GradientStop>;

const GRADIENT_KIND_VALUES = ['linear', 'radial'] as const satisfies readonly SlideGradient['kind'][];

const slideGradientSchema = s.object({
  kind: s.enum(GRADIENT_KIND_VALUES),
  angle: s.optional(s.number().describe('Degrees from the +x axis; linear gradients only')),
  stops: s.array(gradientStopSchema, { minItems: 2 }),
}) satisfies Schema<SlideGradient>;

export type AgentSlideBackground =
  | { type: 'color'; color: string }
  | { type: 'gradient'; gradient: SlideGradient }
  | { type: 'image'; assetId: Id; fit: SlideBackgroundFit }
  | { type: 'video'; assetId: Id; fit: SlideBackgroundFit };

export const agentSlideBackgroundSchema = s.discriminatedUnion('type', [
  s.object({ type: s.literal('color'), color: s.string().describe('CSS color, e.g. #RRGGBB or rgba(...)') }),
  s.object({ type: s.literal('gradient'), gradient: slideGradientSchema }),
  s.object({ type: s.literal('image'), assetId: idSchema.describe('Image media asset id, from media.list'), fit: mediaFitSchema }),
  s.object({ type: s.literal('video'), assetId: idSchema.describe('Video media asset id, from media.list'), fit: mediaFitSchema }),
]) satisfies Schema<AgentSlideBackground>;

/** Agent-facing deviation of `SlideBackgroundUpdateInput`. */
export interface AgentSlideBackgroundUpdateInput {
  slideId: Id;
  background: AgentSlideBackground | null;
}

export const slideUpdateBackgroundSchema = s.object({
  slideId: idSchema,
  background: s.nullable(agentSlideBackgroundSchema),
}) satisfies Schema<AgentSlideBackgroundUpdateInput>;
