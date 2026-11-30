import { Slider as BaseSlider } from '@base-ui/react/slider';
import { cn } from './cn';
import { AudioMeter, type AudioMeterProps } from './meter';
import { useSliderInteraction } from './use-slider-interaction';

const MIN_GAIN_DB = -60;
const MAX_GAIN_DB = 20 * Math.log10(2);

export function gainToDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0) return MIN_GAIN_DB;
  return Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, 20 * Math.log10(gain)));
}

export function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_GAIN_DB) return 0;
  return Math.min(2, 10 ** (db / 20));
}

export interface VolumeMeterProps extends Omit<AudioMeterProps, 'orientation' | 'className'> {
  /** Live pre-fader level, in the same units as the AudioMeter's value scale. */
  value: number;
  gain: number;
  muted?: boolean;
  orientation?: 'horizontal' | 'vertical';
  onGainChange: (gain: number) => void;
  label: string;
  className?: string;
}

/** A live audio meter with an integrated, keyboard and pointer accessible gain handle. */
export function VolumeMeter({
  value, gain, muted = false, disabled = false, orientation = 'horizontal', onGainChange, label, className,
  zones, fill = 'banded', ticks, tickMarks, tickLabels, size = 'md', smoothing, segments, zoneGap,
  min = -60, max = 0, peak, peakHold, peakHoldMs, peakDecayPerSecond,
}: VolumeMeterProps) {
  const gainDb = gainToDb(gain);
  const vertical = orientation === 'vertical';
  const interaction = useSliderInteraction({
    value: gainDb, min: MIN_GAIN_DB, max: MAX_GAIN_DB, step: 0.1, orientation, disabled,
    onValueChange: (db) => onGainChange(dbToGain(db)),
  });
  const fraction = (gainDb - MIN_GAIN_DB) / (MAX_GAIN_DB - MIN_GAIN_DB);
  const ariaValueText = muted ? 'Muted' : gain <= 0 ? 'Muted, zero gain' : gainDb.toFixed(1) + ' dB';
  const thickness = vertical
    ? size === 'sm' ? 'w-indicator-md' : 'w-2.5'
    : size === 'sm' ? 'h-indicator-md' : 'h-2.5';

  return (
    <div className={cn('relative min-w-0', vertical ? 'h-full w-fit' : 'w-full', disabled && 'opacity-50', className)}>
      <div className={cn('pointer-events-none', vertical && 'h-full', muted && !disabled && 'opacity-50')}>
        <AudioMeter
          value={value} min={min} max={max} zones={zones} fill={fill} ticks={ticks} tickMarks={tickMarks} tickLabels={tickLabels} peak={peak} peakHold={peakHold} peakHoldMs={peakHoldMs} peakDecayPerSecond={peakDecayPerSecond}
          size={size} orientation={orientation} smoothing={smoothing} segments={segments} zoneGap={zoneGap}
          label={label + ' signal'} disabled={disabled} className={vertical ? 'h-full' : 'w-full'}
        />
      </div>
      <BaseSlider.Root className="absolute inset-0" {...interaction.rootProps}>
        <BaseSlider.Control
          className={cn('absolute left-0 top-0 touch-none data-disabled:cursor-not-allowed', vertical ? 'h-full cursor-ns-resize' : 'w-full cursor-ew-resize', thickness)}
          {...interaction.controlProps}
        >
          <BaseSlider.Track ref={interaction.measurementRef} className="h-full w-full">
            <div
              aria-hidden="true"
              className={cn('pointer-events-none absolute rounded-hairline bg-meter-post-fader', vertical ? 'inset-x-0 top-0' : 'inset-y-0 right-0')}
              style={vertical ? { height: (100 - fraction * 100) + '%' } : { width: (100 - fraction * 100) + '%' }}
            />
            <BaseSlider.Thumb
              aria-label={label + ' gain'} aria-valuetext={ariaValueText}
              className={cn(
                'relative z-10 block rounded-full border-(length:--stroke-regular) border-transparent bg-(--text-color-primary) outline-none ring-0 hover:ring-1 hover:ring-(--border-color-strong) data-dragging:ring-2 data-dragging:ring-(--color-focus-ring)',
                interaction.focusClassName, muted && 'bg-secondary border-(--text-color-primary)',
                // A pill lying across the meter: its long axis spans the meter and overshoots its thickness (Figma 113:1210).
                vertical ? 'h-indicator-md w-5' : 'h-5 w-indicator-md',
              )}
              {...interaction.thumbProps}
            />
          </BaseSlider.Track>
        </BaseSlider.Control>
      </BaseSlider.Root>
    </div>
  );
}
