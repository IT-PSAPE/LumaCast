import { Slider as BaseSlider } from '@base-ui/react/slider';
import type { CSSProperties } from 'react';
import { cn } from './cn';
import { useSliderInteraction, type SliderInteractionOptions } from './use-slider-interaction';

// A hue or alpha slider for colour pickers. The track IS the colour ramp, so
// there is no fill; the thumb is a ringed disc whose focus mark sits OUTSIDE it
// (an inset mark would vanish against arbitrary colours). Same Base UI wiring
// as `Slider`, via `useSliderInteraction`.

type ColorSliderChannel = 'hue' | 'alpha';

interface ColorSliderProps extends Omit<SliderInteractionOptions, 'min' | 'max' | 'step' | 'largeStep' | 'focusRing' | 'orientation'> {
  /** `hue`: 0-360 degrees. `alpha`: 0-1 opacity. */
  channel: ColorSliderChannel;
  /** Required: there is no visible label (e.g. "Hue", "Opacity"). */
  label: string;
  /** Opaque colour the alpha ramp fades from, as a CSS colour (default black). Ignored for `hue`. */
  color?: string;
  /** Spoken value; defaults to degrees for hue and a percentage for alpha. */
  valueText?: string;
  id?: string;
  className?: string;
}

const HUE_RAMP = 'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)';
const CHECKER = 'repeating-conic-gradient(var(--text-color-secondary) 0% 25%, var(--text-color-tertiary) 0% 50%) 0 0 / var(--space-3) var(--space-3)';

export function ColorSlider({
  channel,
  label,
  color = '#000',
  valueText,
  id,
  className,
  value,
  onValueChange,
  onCommit,
  onCancel,
  disabled,
  readOnly = false,
  interactionKey,
}: ColorSliderProps) {
  const hue = channel === 'hue';
  const min = 0;
  const max = hue ? 360 : 1;
  const step = hue ? 1 : 0.01;
  const interaction = useSliderInteraction({
    value, min, max, step, disabled, readOnly, interactionKey,
    onValueChange, onCommit, onCancel,
    largeStep: hue ? 15 : 0.1,
    focusRing: 'outside',
  });
  const ramp: CSSProperties = {
    background: hue ? HUE_RAMP : `linear-gradient(to right, transparent, ${color}), ${CHECKER}`,
  };
  const text = valueText ?? (hue ? `${Math.round(value)} degrees` : `${Math.round(value * 100)} percent`);

  return (
    <BaseSlider.Root className={cn('min-w-0 data-disabled:opacity-50', className)} {...interaction.rootProps}>
      <BaseSlider.Control
        className="flex h-5 w-full touch-none items-center data-disabled:cursor-not-allowed"
        {...interaction.controlProps}
      >
        <BaseSlider.Track
          ref={interaction.measurementRef}
          className="relative mx-2 h-3 w-full rounded-control ring-1 ring-inset ring-primary forced-colors:forced-color-adjust-none"
          style={ramp}
        >
          <BaseSlider.Thumb
            id={id}
            aria-label={label}
            aria-valuetext={text}
            className={cn('block size-4 rounded-full border-2 border-primary shadow-sm ring-1 ring-overlay-scrim outline-none', interaction.focusClassName)}
            {...interaction.thumbProps}
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
