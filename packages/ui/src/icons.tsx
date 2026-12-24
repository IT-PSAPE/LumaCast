import { forwardRef, type ReactNode } from 'react';
import {
  ArrowClockwise as ArrowClockwiseGlyph, ArrowCounterClockwise as ArrowCounterClockwiseGlyph, ArrowDown as ArrowDownGlyph,
  ArrowLeft as ArrowLeftGlyph, ArrowRight as ArrowRightGlyph, ArrowUp as ArrowUpGlyph, ArrowUUpLeft as ArrowUUpLeftGlyph, ArrowUUpRight as ArrowUUpRightGlyph,
  ArrowsClockwise as ArrowsClockwiseGlyph, ArrowsDownUp as ArrowsDownUpGlyph, ArrowsHorizontal as ArrowsHorizontalGlyph, ArrowsOut as ArrowsOutGlyph,
  ArrowsOutCardinal as ArrowsOutCardinalGlyph, ArrowsVertical as ArrowsVerticalGlyph, CaretDown as CaretDownGlyph,
  CaretLeft as CaretLeftGlyph, CaretRight as CaretRightGlyph, CaretUp as CaretUpGlyph, Check as CheckGlyph,
  CircleNotch as CircleNotchGlyph, ClockCounterClockwise as ClockCounterClockwiseGlyph, DotsSixVertical as DotsSixVerticalGlyph,
  DotsThree as DotsThreeGlyph, IconContext, LinkBreak as LinkBreakGlyph, List as ListGlyph, ListNumbers as ListNumbersGlyph,
  Minus as MinusGlyph, Plus as PlusGlyph, Repeat as RepeatGlyph, TextAa as TextAaGlyph, TextAlignCenter as TextAlignCenterGlyph,
  TextAlignJustify as TextAlignJustifyGlyph, TextAlignLeft as TextAlignLeftGlyph, TextAlignRight as TextAlignRightGlyph,
  TextB as TextBGlyph, TextItalic as TextItalicGlyph, TextStrikethrough as TextStrikethroughGlyph, TextT as TextTGlyph,
  TextUnderline as TextUnderlineGlyph, UploadSimple as UploadSimpleGlyph, Waveform as WaveformGlyph, X as XGlyph,
  type Icon, type IconProps,
} from '@phosphor-icons/react';

// Icons are Phosphor. An app that mounts `DuotoneIcons` draws them in duotone; the icons exported here are the
// exception. They are strokes with no enclosed area, so Phosphor's duotone paints a stray square or circle behind
// them. Import a stroke icon from this module and everything else from '@phosphor-icons/react' (lint enforces it).

const DUOTONE = { color: 'currentColor', size: '1em', weight: 'duotone', mirrored: false } as const;

/** Draws every Phosphor icon below it in duotone, unless the icon sets its own weight. */
export function DuotoneIcons({ children }: { children: ReactNode }) {
  return <IconContext.Provider value={DUOTONE}>{children}</IconContext.Provider>;
}

/** A stroke icon: never duotone, whatever weight the app draws its other icons in. */
function strokeIcon(Glyph: Icon): Icon {
  const StrokeIcon = forwardRef<SVGSVGElement, IconProps>(function StrokeIcon({ weight = 'regular', ...props }, ref) {
    return <Glyph ref={ref} weight={weight} {...props} />;
  });
  StrokeIcon.displayName = Glyph.displayName;
  return StrokeIcon;
}

export const ArrowClockwise = /* @__PURE__ */ strokeIcon(ArrowClockwiseGlyph);
export const ArrowCounterClockwise = /* @__PURE__ */ strokeIcon(ArrowCounterClockwiseGlyph);
export const ArrowDown = /* @__PURE__ */ strokeIcon(ArrowDownGlyph);
export const ArrowLeft = /* @__PURE__ */ strokeIcon(ArrowLeftGlyph);
export const ArrowRight = /* @__PURE__ */ strokeIcon(ArrowRightGlyph);
export const ArrowUp = /* @__PURE__ */ strokeIcon(ArrowUpGlyph);
export const ArrowUUpLeft = /* @__PURE__ */ strokeIcon(ArrowUUpLeftGlyph);
export const ArrowUUpRight = /* @__PURE__ */ strokeIcon(ArrowUUpRightGlyph);
export const ArrowsClockwise = /* @__PURE__ */ strokeIcon(ArrowsClockwiseGlyph);
export const ArrowsDownUp = /* @__PURE__ */ strokeIcon(ArrowsDownUpGlyph);
export const ArrowsHorizontal = /* @__PURE__ */ strokeIcon(ArrowsHorizontalGlyph);
export const ArrowsOut = /* @__PURE__ */ strokeIcon(ArrowsOutGlyph);
export const ArrowsOutCardinal = /* @__PURE__ */ strokeIcon(ArrowsOutCardinalGlyph);
export const ArrowsVertical = /* @__PURE__ */ strokeIcon(ArrowsVerticalGlyph);
export const CaretDown = /* @__PURE__ */ strokeIcon(CaretDownGlyph);
export const CaretLeft = /* @__PURE__ */ strokeIcon(CaretLeftGlyph);
export const CaretRight = /* @__PURE__ */ strokeIcon(CaretRightGlyph);
export const CaretUp = /* @__PURE__ */ strokeIcon(CaretUpGlyph);
export const Check = /* @__PURE__ */ strokeIcon(CheckGlyph);
export const CircleNotch = /* @__PURE__ */ strokeIcon(CircleNotchGlyph);
export const ClockCounterClockwise = /* @__PURE__ */ strokeIcon(ClockCounterClockwiseGlyph);
export const DotsSixVertical = /* @__PURE__ */ strokeIcon(DotsSixVerticalGlyph);
export const DotsThree = /* @__PURE__ */ strokeIcon(DotsThreeGlyph);
export const LinkBreak = /* @__PURE__ */ strokeIcon(LinkBreakGlyph);
export const List = /* @__PURE__ */ strokeIcon(ListGlyph);
export const ListNumbers = /* @__PURE__ */ strokeIcon(ListNumbersGlyph);
export const Minus = /* @__PURE__ */ strokeIcon(MinusGlyph);
export const Plus = /* @__PURE__ */ strokeIcon(PlusGlyph);
export const Repeat = /* @__PURE__ */ strokeIcon(RepeatGlyph);
export const TextAa = /* @__PURE__ */ strokeIcon(TextAaGlyph);
export const TextAlignCenter = /* @__PURE__ */ strokeIcon(TextAlignCenterGlyph);
export const TextAlignJustify = /* @__PURE__ */ strokeIcon(TextAlignJustifyGlyph);
export const TextAlignLeft = /* @__PURE__ */ strokeIcon(TextAlignLeftGlyph);
export const TextAlignRight = /* @__PURE__ */ strokeIcon(TextAlignRightGlyph);
export const TextB = /* @__PURE__ */ strokeIcon(TextBGlyph);
export const TextItalic = /* @__PURE__ */ strokeIcon(TextItalicGlyph);
export const TextStrikethrough = /* @__PURE__ */ strokeIcon(TextStrikethroughGlyph);
export const TextT = /* @__PURE__ */ strokeIcon(TextTGlyph);
export const TextUnderline = /* @__PURE__ */ strokeIcon(TextUnderlineGlyph);
export const UploadSimple = /* @__PURE__ */ strokeIcon(UploadSimpleGlyph);
export const Waveform = /* @__PURE__ */ strokeIcon(WaveformGlyph);
export const X = /* @__PURE__ */ strokeIcon(XGlyph);
