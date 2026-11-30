import { Slider as BaseSlider } from '@base-ui/react/slider';
import { useId, useRef, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';
import { useSliderInteraction, type SliderInteractionOptions } from './use-slider-interaction';

export interface SliderProps extends Omit<SliderInteractionOptions, 'largeStep' | 'focusRing'> {
  size?: 'sm' | 'md';
  /** Fill colour of the active track. */
  tone?: 'brand' | 'neutral';
  /** Origin the fill grows from; defaults to `min`. Use 0 for bipolar controls such as pan. */
  fillFrom?: number;
  /** Accessible name for a Slider outside a Field. */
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

const trackStyles = cv({
  base: 'relative rounded-full bg-tertiary',
  variants: {
    orientation: { horizontal: 'w-full', vertical: 'h-full' },
    size: { sm: '', md: '' },
  },
  compoundVariants: [
    { orientation: 'horizontal', size: 'sm', class: 'h-indicator-sm' },
    { orientation: 'horizontal', size: 'md', class: 'h-indicator-md' },
    { orientation: 'vertical', size: 'sm', class: 'w-indicator-sm' },
    { orientation: 'vertical', size: 'md', class: 'w-indicator-md' },
  ],
});

const thumbStyles = cv({
  base: 'block rounded-full bg-primary outline-none ring-1 ring-strong data-dragging:ring-2 data-dragging:ring-focus-ring data-disabled:ring-0',
  variants: {
    size: { sm: 'size-icon-xs', md: 'size-icon-sm' },
  },
});

const fillStyles = cv({
  base: 'absolute rounded-full',
  variants: {
    tone: { brand: 'bg-brand', neutral: 'bg-(--text-color-tertiary)' },
  },
});

function SliderRoot({
  value,
  onValueChange,
  onCommit,
  onCancel,
  min = 0,
  max = 100,
  step = 1,
  orientation = 'horizontal',
  size = 'md',
  tone = 'brand',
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
  const scrubbing = useRef(false);
  const interaction = useSliderInteraction({
    value, min, max, step, orientation, disabled, readOnly, interactionKey,
    onValueChange, onCommit, onCancel, largeStep: Math.max(step, (max - min) / 10),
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

  const vertical = orientation === 'vertical';
  const range = max - min || 1;
  const toPercent = (v: number) => Math.min(100, Math.max(0, ((v - min) / range) * 100));
  const from = toPercent(fillFrom ?? min);
  const to = toPercent(value);
  const start = Math.min(from, to);
  const length = Math.abs(to - from);
  const fillPosition = vertical
    ? { bottom: `${start}%`, height: `${length}%`, left: 0, right: 0 }
    : { left: `${start}%`, width: `${length}%`, top: 0, bottom: 0 };

  const control = (
    <div title={title} className={cn('flex items-center gap-2', vertical ? 'h-full flex-col' : 'w-full', className)}>
      {/* aria-disabled is inherited by the nested range input. Disabling the
          native input instead would make Base UI blur it during pending work. */}
      <BaseSlider.Root
        className={cn('data-disabled:opacity-50', vertical ? 'h-full min-h-0 flex-1' : 'min-w-0 flex-1')}
        {...interaction.rootProps}
      >
        <BaseSlider.Control
          className={cn(
            'flex touch-none items-center justify-center data-disabled:cursor-not-allowed',
            vertical ? 'h-full min-h-12 w-5' : 'h-5 w-full',
          )}
          {...controlProps}
        >
          <BaseSlider.Track ref={interaction.measurementRef} className={trackStyles({ orientation, size })}>
            <div className={fillStyles({ tone })} style={fillPosition} />
            <BaseSlider.Thumb
              id={controlId}
              aria-label={ariaLabel}
              aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
              aria-invalid={field?.invalid || undefined}
              aria-valuetext={valueText}
              aria-describedby={field?.describedBy}
              className={cn(thumbStyles({ size }), interaction.focusClassName)}
              {...interaction.thumbProps}
            />
          </BaseSlider.Track>
        </BaseSlider.Control>
      </BaseSlider.Root>
      {children}
    </div>
  );
  return control;
}

function SliderValue({ children, className }: { children: ReactNode; className?: string }) {
  return <output className={cn('min-w-10 shrink-0 text-right text-sm tabular-nums text-secondary', className)}>{children}</output>;
}

export const Slider = Object.assign(SliderRoot, { Value: SliderValue });
