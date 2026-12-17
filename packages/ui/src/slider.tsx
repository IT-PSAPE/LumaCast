import { Slider as BaseSlider } from '@base-ui/react/slider';
import { createContext, useContext, useId, useRef, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';
import { useSliderInteraction, type SliderInteractionOptions } from './use-slider-interaction';

export interface SliderProps extends Omit<SliderInteractionOptions, 'largeStep' | 'focusRing' | 'orientation'> {
  /** Height of the bar: the same 24px and 28px as a Select or NumberField. */
  size?: 'sm' | 'md';
  /** The slider's name, shown inside the bar. Leave it out when a Field or the surroundings already name it. */
  label?: string;
  /** Origin the fill grows from; defaults to `min`. Use 0 for bipolar controls such as pan. */
  fillFrom?: number;
  /** Accessible name for a Slider with no visible name. */
  'aria-label'?: string;
  /** Spoken value (`aria-valuetext`), e.g. "-6 dB" or "Muted". Defaults to the plain number. */
  valueText?: string;
  /** Native tooltip on the control. */
  title?: string;
  id?: string;
  className?: string;
  /**
   * Overlay-scrubber mode: no visible track, fill, thumb or Field chrome. The slider fills
   * its (positioned) parent as an invisible, click-anywhere-to-seek surface drawn over custom
   * content such as a waveform or filmstrip; the caller draws the playhead. Keyboard focus shows
   * a faint wash over the whole surface.
   */
  overlay?: boolean;
  children?: ReactNode;
  /** Fires when a pointer gesture begins (e.g. pause playback while scrubbing). */
  onScrubStart?: () => void;
  /** Fires once when that gesture ends, is cancelled, or the slider loses focus mid-gesture. */
  onScrubEnd?: () => void;
}

// The handle stops 8px short of each end, so it always sits inside the fill.
const INSET = 8;
// Past this many steps the slider feels smooth and dots would run together.
const MAX_DOTTED_STEPS = 20;

const barStyles = cv({
  base: 'relative isolate flex w-full touch-none items-center justify-between rounded-control bg-tertiary text-label-sm data-disabled:cursor-not-allowed',
  variants: {
    size: { sm: 'h-control-sm', md: 'h-control-md' },
    invalid: { true: 'ring-1 ring-error', false: '' },
  },
});

// Text sits above the dots and hides the ones behind it.
const textStyles = cv({
  base: 'relative select-none bg-tertiary',
  variants: {
    part: { label: 'min-w-0 truncate rounded-control pr-2 text-tertiary', value: 'ml-auto shrink-0 rounded-control pl-2 tabular-nums text-primary' },
    size: { sm: '', md: '' },
  },
  compoundVariants: [
    { part: 'label', size: 'sm', class: 'pl-2' },
    { part: 'label', size: 'md', class: 'pl-3' },
    { part: 'value', size: 'sm', class: 'pr-2' },
    { part: 'value', size: 'md', class: 'pr-3' },
  ],
});

// The words themselves sit above the handle too, so it slips behind them instead of crossing a letter or digit.
const WORDS = 'relative z-1 -mx-0.5 bg-tertiary px-0.5';

const SizeContext = createContext<'sm' | 'md'>('md');

/** Every stop outside the fill, as a percentage of the travel. Empty for a smooth slider. */
function dotPositions(min: number, max: number, step: number, start: number, end: number): number[] {
  const steps = Math.floor((max - min) / step + 1e-6);
  if (steps < 2 || steps > MAX_DOTTED_STEPS) return [];
  return Array.from({ length: steps + 1 }, (_, index) => ((index * step) / (max - min)) * 100)
    .filter((position) => position < start - 0.01 || position > end + 0.01);
}

function SliderRoot({
  value,
  onValueChange,
  onCommit,
  onCancel,
  min = 0,
  max = 100,
  step = 1,
  size = 'md',
  label,
  fillFrom,
  disabled,
  readOnly = false,
  interactionKey,
  valueText,
  title,
  id,
  className,
  overlay = false,
  children,
  onScrubStart,
  onScrubEnd,
  'aria-label': ariaLabel,
}: SliderProps) {
  const field = useFieldContext();
  const generatedId = useId();
  const controlId = field?.id ?? id ?? generatedId;
  const labelId = `${controlId}-name`;
  const scrubbing = useRef(false);
  const interaction = useSliderInteraction({
    value, min, max, step, disabled, readOnly, interactionKey,
    onValueChange, onCommit, onCancel, largeStep: Math.max(step, (max - min) / 10), focusRing: 'control',
  });
  const endScrub = () => {
    if (!scrubbing.current) return;
    scrubbing.current = false;
    onScrubEnd?.();
  };
  const base = interaction.controlProps;
  const controlProps: typeof base = {
    ...base,
    onPointerDown(event) {
      if (event.button === 0 && event.isPrimary && !disabled && !readOnly && !scrubbing.current) {
        scrubbing.current = true;
        onScrubStart?.();
      }
      base.onPointerDown?.(event);
    },
    onPointerUp(event) { base.onPointerUp?.(event); endScrub(); },
    onPointerCancel(event) { base.onPointerCancel?.(event); endScrub(); },
    onLostPointerCapture(event) { base.onLostPointerCapture?.(event); endScrub(); },
    onBlurCapture(event) { base.onBlurCapture?.(event); endScrub(); },
  };

  if (overlay) {
    return (
      <BaseSlider.Root className={cn('absolute inset-0 data-disabled:opacity-100', className)} {...interaction.rootProps}>
        <BaseSlider.Control
          ref={interaction.measurementRef}
          className={cn(
            'absolute inset-0 cursor-crosshair touch-none data-disabled:cursor-not-allowed',
            interaction.focusClassName ? 'has-[input:focus-visible]:bg-overlay-scrim/20' : undefined,
          )}
          {...controlProps}
        >
          <BaseSlider.Thumb
            id={controlId}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
            aria-describedby={field?.describedBy}
            aria-invalid={field?.invalid || undefined}
            aria-valuetext={valueText}
            className="size-0 opacity-0 outline-none"
            {...interaction.thumbProps}
          />
        </BaseSlider.Control>
      </BaseSlider.Root>
    );
  }

  const range = max - min || 1;
  const toPercent = (v: number) => Math.min(100, Math.max(0, ((v - min) / range) * 100));
  const from = toPercent(fillFrom ?? min);
  const to = toPercent(value);
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const dots = dotPositions(min, max, step, start, end);
  // A stepped slider jumps between stops; a short glide keeps the eye on the handle.
  const glide = range / step <= MAX_DOTTED_STEPS && 'transition-[inset-inline-start,width] duration-100 ease-out motion-reduce:transition-none';

  // aria-disabled is inherited by the nested range input. Disabling the
  // native input instead would make Base UI blur it during pending work.
  return (
    <BaseSlider.Root title={title} className={cn('w-full min-w-0 data-disabled:opacity-50', className)} {...interaction.rootProps}>
      <BaseSlider.Control className={cn('group', barStyles({ size, invalid: field?.invalid ?? false }), interaction.focusClassName)} {...controlProps}>
        {dots.length > 0 && (
          <div aria-hidden="true" className="absolute inset-y-0" style={{ insetInline: INSET }}>
            {dots.map((position) => (
              <span key={position} data-slider-dot="" className="absolute top-1/2 size-0.5 -translate-1/2 rounded-full bg-(--text-color-tertiary)" style={{ insetInlineStart: `${position}%` }} />
            ))}
          </div>
        )}
        {label && <span id={labelId} className={textStyles({ part: 'label', size })}><span className={WORDS}>{label}</span></span>}
        <SizeContext.Provider value={size}>{children}</SizeContext.Provider>
        {/* The fill is see-through and drawn over the text, so the text stays readable on both sides of its edge. */}
        <BaseSlider.Track ref={interaction.measurementRef} className="absolute inset-y-0" style={{ position: 'absolute', insetInline: INSET }}>
          <div
            className={cn('absolute inset-y-0 z-2 rounded-control bg-(--text-color-primary)/10', glide)}
            style={{ insetInlineStart: `calc(${start}% - ${INSET}px)`, width: `calc(${end - start}% + ${INSET * 2}px)` }}
          />
          <BaseSlider.Thumb
            id={controlId}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabel ? undefined : label ? labelId : field?.labelledBy}
            aria-invalid={field?.invalid || undefined}
            aria-valuetext={valueText}
            aria-describedby={field?.describedBy}
            className={cn(
              'h-3 w-0.5 rounded-hairline bg-(--text-color-tertiary) outline-none group-hover:bg-(--text-color-primary) data-dragging:bg-(--text-color-primary)',
              glide,
            )}
            {...interaction.thumbProps}
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}

/** The current value, shown inside the bar on the right. */
function SliderValue({ children, className }: { children: ReactNode; className?: string }) {
  return <output className={cn(textStyles({ part: 'value', size: useContext(SizeContext) }), className)}><span className={WORDS}>{children}</span></output>;
}

export const Slider = Object.assign(SliderRoot, { Value: SliderValue });
