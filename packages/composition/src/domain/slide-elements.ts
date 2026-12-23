// Domain primitives (#153, split from app/core/types.ts): the slide-element
// family — every visual object a slide, theme, overlay, or stage can own —
// plus the payload variants and text-binding shapes it carries.
import type { RichBody } from '../rich-text/types';
import type { Id } from '@lumacast/kernel';
import type { SlideBackgroundFit } from './slides';
import type { TimerFormat } from './timers';

// Moved to ./timers (first-class timers); re-exported here so
// existing `TimerFormat` imports from this module keep working.
export type { TimerFormat } from './timers';

export type SlideElementType = 'text' | 'image' | 'video' | 'shape' | 'group';

export interface SlideElementBase {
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
  layer: 'background' | 'media' | 'content';
  createdAt: string;
  updatedAt: string;
}

export type TextHorizontalAlign = CanvasTextAlign | 'justify';
export type TextVerticalAlign = 'top' | 'middle' | 'bottom';
export type TextCaseTransform = 'none' | 'uppercase' | 'sentence';
export type StrokePosition = 'inside' | 'center' | 'outside';

export type TextBindingKind =
  | 'timer'
  | 'clock'
  | 'current-slide-text'
  | 'next-slide-text'
  | 'slide-notes'
  | 'stage-message';

export type ClockFormat = '12h' | '12h-seconds' | '24h' | '24h-seconds';

export interface TextBinding {
  kind: TextBindingKind;
  /** Id of the linked `Timer` entity (./timers). Set for kind 'timer'. */
  timerId?: Id | null;
  clockFormat?: ClockFormat;
  /**
   * @deprecated Legacy pre-timer-entity fields. Still decoded so old bundles
   * import; migration v36 (persistence-sqlite) converts persisted DB rows to
   * a linked `timerId` and clears these.
   */
  timerDurationSeconds?: number;
  /** @deprecated See `timerDurationSeconds`. */
  timerFormat?: TimerFormat;
}

export interface ElementVisualPayload {
  name?: string;
  visible?: boolean;
  locked?: boolean;
  flipX?: boolean;
  flipY?: boolean;
  fillEnabled?: boolean;
  fillColor?: string;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  strokePosition?: StrokePosition;
  borderRadius?: number;
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
}

export interface TextElementPayload extends ElementVisualPayload {
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  alignment: TextHorizontalAlign;
  verticalAlign?: TextVerticalAlign;
  autoFit?: boolean;
  autoFitMaxFontSize?: number;
  caseTransform?: TextCaseTransform;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  lineHeight?: number;
  /** Extra space between characters, in px at the authored font size. Default 0. */
  letterSpacing?: number;
  weight?: string;
  textStrokeEnabled?: boolean;
  textStrokeColor?: string;
  textStrokeWidth?: number;
  textStrokePosition?: StrokePosition;
  textShadowEnabled?: boolean;
  textShadowColor?: string;
  textShadowBlur?: number;
  textShadowOffsetX?: number;
  textShadowOffsetY?: number;
  binding?: TextBinding;
  // Rich Text (see app/core/rich-text). Additive & optional: absent ⇒ 'plain'.
  // When format === 'rich', richBody is the authored content; `text` stays the
  // newline-joined plain-text projection (fallback + the resolved value for bindings).
  format?: 'plain' | 'rich';
  richBody?: RichBody;
}

export interface ImageElementPayload extends ElementVisualPayload {
  src: string;
  /** The selected library asset, when this element was created from the media bin. */
  mediaAssetId?: Id | null;
  /** Object-fit mode for the image inside its element bounds. Default 'cover'. */
  fit?: SlideBackgroundFit;
  /** Optional normalized source rectangle. Null explicitly clears an inherited crop. */
  crop?: MediaCrop | null;
  /** Optional normalized destination rectangle inside the element bounds. */
  cropFrame?: MediaCrop | null;
}

export interface VideoElementPayload extends ElementVisualPayload {
  src: string;
  /** The selected library asset, when this element was created from the media bin. */
  mediaAssetId?: Id | null;
  autoplay: boolean;
  loop: boolean;
  muted?: boolean;
  playbackRate?: number;
  /** Object-fit mode for the video inside its element bounds. Default 'contain'. */
  fit?: SlideBackgroundFit;
  /** Optional normalized source rectangle. Null explicitly clears an inherited crop. */
  crop?: MediaCrop | null;
  /** Optional normalized destination rectangle inside the element bounds. */
  cropFrame?: MediaCrop | null;
}

/** A source-media rectangle in normalized coordinates, with (0, 0) at top-left. */
export interface MediaCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShapeElementPayload extends ElementVisualPayload {
  fillColor: string;
  borderColor: string;
  borderWidth: number;
  borderRadius: number;
}

export interface GroupElementPayload extends ElementVisualPayload {
  children: SlideElement[];
}

export type SlideElementPayload =
  | TextElementPayload
  | ImageElementPayload
  | VideoElementPayload
  | ShapeElementPayload
  | GroupElementPayload;

export interface SlideElement extends SlideElementBase {
  payload: SlideElementPayload;
  /** ID of the theme element this was derived from, if any. Null for user-created elements. */
  sourceThemeElementId?: Id | null;
  /**
   * Explicit local overrides on a theme-linked element: geometry keys
   * (`x`, `y`, `width`, `height`, `rotation`, `opacity`, `zIndex`, `layer`)
   * and/or top-level payload keys whose persisted value wins over the linked
   * theme at resolve time. Sorted, stable, JSON-serializable.
   *
   * Authored content (`text`, `format`, `richBody` on text elements) is
   * always local and is never recorded here. Absent/null means "no recorded
   * overrides" — the resolver then preserves authored content and inherits
   * everything else. Durably persisted in the `v32`
   * `slide_elements.theme_override_keys_json` column, carried over RPC
   * (`ElementCreateInput`/`ElementUpdateInput`), snapshots, undo, backups,
   * and bundle export/import.
   */
  themeOverrideKeys?: string[] | null;
}

/**
 * A `SlideElement` whose `type` discriminates its `payload`. `SlideElement`
 * keeps the two fields independent (persisted rows and wire values are only
 * validated field by field); this view lets exhaustive `switch`es narrow the
 * payload without per-site casts.
 */
export type TypedSlideElement = Omit<SlideElement, 'type' | 'payload'> &
  (
    | { type: 'text'; payload: TextElementPayload }
    | { type: 'image'; payload: ImageElementPayload }
    | { type: 'video'; payload: VideoElementPayload }
    | { type: 'shape'; payload: ShapeElementPayload }
    | { type: 'group'; payload: GroupElementPayload }
  );

/**
 * Views a validated `SlideElement` as its discriminated form. The type/payload
 * pairing is an invariant of every persisted and decoded element (the codecs
 * check the payload against `type`), so this is a re-typing, not a conversion.
 */
export function asTypedSlideElement(element: SlideElement): TypedSlideElement {
  return element as TypedSlideElement;
}
