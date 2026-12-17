import { Slider as BaseSlider } from '@base-ui/react/slider';
import { cn } from './cn';
import { AudioMeter, MeterScale, type AudioMeterProps } from './meter';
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

export interface VolumeMeterProps extends Pick<AudioMeterProps, 'zones' | 'ticks' | 'size' | 'smoothing' | 'zoneGap' | 'peakHold' | 'inactive'> {
  /** Live level of each side in dB, measured after the gain. */
  levels: { left: number; right: number };
  /** Linear gain. The handle sits at its dB on the meter's own scale, so 1 is the top. */
  gain: number;
  orientation?: 'horizontal' | 'vertical';
  onGainChange: (gain: number) => void;
  label: string;
  className?: string;
}

const MAX_DB = 0;

/**
 * A stereo level meter with its volume handle on it. Handle and level share one scale: the handle is the loudest the
 * channel can go out, so the bars stop at it. The bars sit in the middle of a lane as wide as a small icon button, so
 * they line up with buttons beside or below them; the scale hangs outside the lane.
 */
export function VolumeMeter({
  levels, gain, inactive = false, orientation = 'horizontal', onGainChange, label, className,
  zones, ticks, size = 'sm', smoothing, zoneGap, peakHold,
}: VolumeMeterProps) {
  const vertical = orientation === 'vertical';
  const gainDb = Math.min(MAX_DB, gainToDb(gain));
  const interaction = useSliderInteraction({
    value: gainDb, min: MIN_GAIN_DB, max: MAX_DB, step: 0.1, largeStep: 6, orientation,
    onValueChange: (db) => onGainChange(dbToGain(db)),
  });
  const aboveHandle = `${((MAX_DB - gainDb) / (MAX_DB - MIN_GAIN_DB)) * 100}%`;

  return (
    <div className={cn('relative min-w-0', vertical ? 'h-full w-control-sm' : 'w-full', className)}>
      <div className={cn('relative flex', vertical ? 'h-full justify-center' : 'h-control-sm items-center')}>
        <div className={cn('pointer-events-none relative flex gap-0.5', vertical ? 'h-full flex-row' : 'w-full flex-col')}>
          {(['left', 'right'] as const).map((side) => (
            <AudioMeter
              key={side} value={Math.min(levels[side], gainDb)} min={MIN_GAIN_DB} max={MAX_DB} zones={zones} fill="banded" zoneGap={zoneGap}
              peakHold={peakHold} smoothing={smoothing} size={size} orientation={orientation} inactive={inactive} label={`${label} ${side} level`}
            />
          ))}
          <div
            aria-hidden="true"
            className={cn('absolute bg-meter-post-fader', vertical ? 'inset-x-0 top-0' : 'inset-y-0 right-0')}
            style={vertical ? { height: aboveHandle } : { width: aboveHandle }}
          />
        </div>
        <BaseSlider.Root className="absolute inset-0" {...interaction.rootProps}>
          <BaseSlider.Control className={cn('h-full w-full touch-none', vertical ? 'cursor-ns-resize' : 'cursor-ew-resize')} {...interaction.controlProps}>
            <BaseSlider.Track ref={interaction.measurementRef} className="h-full w-full">
              <BaseSlider.Thumb
                aria-label={`${label} volume`}
                aria-valuetext={gain <= 0 ? 'Silent' : `${gainToDb(gain).toFixed(1)} dB`}
                className={cn(
                  'relative z-10 block rounded-hairline bg-(--text-color-primary) shadow-sm outline-none ring-1 ring-(--background-color-primary) data-dragging:ring-2 data-dragging:ring-(--color-focus-ring)',
                  interaction.focusClassName,
                  // A handle lying across both bars: its long axis spans the meter and overshoots it.
                  vertical ? 'h-2 w-5' : 'h-5 w-2',
                )}
                {...interaction.thumbProps}
              />
            </BaseSlider.Track>
          </BaseSlider.Control>
        </BaseSlider.Root>
      </div>
      {ticks && (
        <div className={cn(vertical && 'absolute inset-y-0 left-full flex')}>
          <MeterScale ticks={ticks} min={MIN_GAIN_DB} max={MAX_DB} vertical={vertical} tickMarks tickLabels />
        </div>
      )}
    </div>
  );
}
