import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from './cn';

// Meter vs Progress: Meter measures a live level that fluctuates (role="meter",
// audio VU, CPU load); Progress measures completion of a task that ends
// (role="progressbar"). They are deliberately separate components; do not merge them.
//
// Domain mapping stays at the call site: the meter takes generic numeric zones.
// Stream's dB semantics (floor, -20/-9 thresholds, dbToFraction) must be mapped
// to min/max/zones/ticks by the caller, not added here. Stream's axis is linear in
// dB, so min=-60, max=0, zones at -60/-20/-9 expresses it exactly.

type Tone = 'success' | 'warning' | 'error' | 'brand';

export interface MeterZone {
  /** Inclusive lower bound of the zone, in the same units as `value`. */
  from: number;
  tone: Tone;
}

export interface MeterTick {
  value: number;
  label?: string;
}

export interface AudioMeterProps {
  value: number;
  min?: number;
  max?: number;
  /**
   * Coloured bands, ascending by `from`.
   * PERFORMANCE: `AudioMeter` is memo'd for frame-rate updates. Hoist `zones` (and `ticks`) to module
   * scope or useMemo them; an inline array is a new reference every render and defeats the memo.
   */
  zones?: MeterZone[];
  /**
   * `solid` (default): the whole fill takes the colour of the zone the value is in.
   * `banded`: each zone is painted in its own colour up to the current level (VU look).
   * Ignored in `segments` mode.
   */
  fill?: 'solid' | 'banded';
  /** Scale marks outside the bar. Decorative: hidden from assistive tech. Hoist this array. */
  ticks?: MeterTick[];
  /** Show or hide the scale marks (and their labels). Defaults to true when ticks are supplied. */
  tickMarks?: boolean;
  /** Hide only tick labels while retaining marks. Defaults to true when ticks are supplied. */
  tickLabels?: boolean;
  /** `banded` only: hairline gap in px between zone bands. */
  zoneGap?: number;
  /**
   * Opt-in transition on the level, `true` = 80ms or a duration in ms. Off by default because a
   * lagging meter misreports the signal. Disabled under prefers-reduced-motion. Not in `segments` mode.
   */
  smoothing?: boolean | number;
  orientation?: 'horizontal' | 'vertical';
  /** Render N discrete blocks (LED look) instead of a continuous bar. */
  segments?: number;
  /** Peak-hold marker position, same units as `value`. Takes precedence over `peakHold`. */
  peak?: number;
  /**
   * Opt-in lagging peak hold: the marker latches the highest `value`, holds for `peakHoldMs`, then
   * falls at `peakDecayPerSecond` (value units per second) toward the live level. The meter animates
   * the fall itself, so callers only pass `value`. Ignored while an explicit `peak` is supplied.
   */
  peakHold?: boolean;
  /** Hold time before the marker falls, in ms. Default 1500. */
  peakHoldMs?: number;
  /** Fall rate after the hold, in value units per second. Default 20 (dB/s on a dB scale). */
  peakDecayPerSecond?: number;
  size?: 'sm' | 'md';
  label?: string;
  /** A channel that is not going out: the same bands and level in greys. */
  inactive?: boolean;
  className?: string;
}

// Hoisted lookups: no per-render object/class-string allocation.
const TONE_BG: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-meter-warning',
  error: 'bg-error',
  brand: 'bg-brand',
};
const THICKNESS = {
  horizontal: { sm: 'h-indicator-md w-full', md: 'h-2.5 w-full' },
  vertical: { sm: 'w-indicator-md h-full', md: 'w-2.5 h-full' },
} as const;
const TONE_VAR: Record<Tone, string> = {
  success: 'var(--color-success)',
  warning: 'var(--color-meter-warning)',
  error: 'var(--color-error)',
  brand: 'var(--color-brand)',
};
// Greys of an inactive meter. The bands stay apart, so the scale still reads without its colours.
const INACTIVE_TONE_VAR: Record<Tone, string> = {
  success: 'color-mix(in srgb, var(--text-color-disabled) 70%, var(--background-color-tertiary))',
  warning: 'var(--text-color-disabled)',
  error: 'color-mix(in srgb, var(--text-color-disabled) 45%, var(--background-color-tertiary))',
  brand: 'var(--text-color-disabled)',
};
const SMOOTH_MS = 80;
const SMOOTH_CLASS = 'transition-[clip-path,transform] ease-linear motion-reduce:transition-none';
const DEFAULT_ZONES: MeterZone[] = [{ from: -Infinity, tone: 'brand' }];

function toneAt(zones: MeterZone[], at: number): Tone {
  let tone = zones[0]?.tone ?? 'brand';
  for (let i = 0; i < zones.length; i++) {
    const zone = zones[i];
    if (zone && at >= zone.from) tone = zone.tone;
  }
  return tone;
}

function fractionOf(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  const f = (value - min) / (max - min);
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

// One static hard-stop gradient over the whole bar. Built once per (zones, min, max, gap, axis),
// never per level change; the level only moves a clip-path inset on it.
function bandGradient(zones: MeterZone[], min: number, max: number, vertical: boolean, gap: number, dimmed: boolean, tones: Record<Tone, string>): string | undefined {
  if (zones.length === 0) return undefined;
  const stops: string[] = [];
  for (let i = 0; i < zones.length; i++) {
    const zone = zones[i];
    if (!zone) continue;
    const start = fractionOf(zone.from, min, max) * 100;
    const next = zones[i + 1];
    const end = next ? fractionOf(next.from, min, max) * 100 : 100;
    const color = tones[zone.tone];
    const c = dimmed ? `color-mix(in srgb, ${color} 40%, transparent)` : color;
    const a = i > 0 && gap > 0 ? `calc(${start}% + ${gap / 2}px)` : `${start}%`;
    const b = next && gap > 0 && end < 100 ? `calc(${end}% - ${gap / 2}px)` : `${end}%`;
    stops.push(`${c} ${a} ${b}`);
    if (next && gap > 0 && end < 100) stops.push(`transparent ${b} calc(${end}% + ${gap / 2}px)`);
  }
  return `linear-gradient(${vertical ? 'to top' : 'to right'}, ${stops.join(', ')})`;
}

interface PeakHoldState { peak: number; heldUntil: number }

/** Advances a hold-then-fall marker from the live level; frame-rate independent (decay uses elapsed time). */
function usePeakHold(value: number, min: number, enabled: boolean, holdMs: number, decayPerSecond: number): number | undefined {
  const state = useRef<PeakHoldState | null>(null);
  const latest = useRef(value);
  const [, tick] = useState(0);
  latest.current = value;

  if (!enabled) state.current = null;
  else {
    const now = performance.now();
    const held = state.current;
    if (!held || value >= held.peak) state.current = { peak: value, heldUntil: now + holdMs };
    else if (now >= held.heldUntil) {
      const fallen = held.peak - (decayPerSecond * (now - held.heldUntil)) / 1000;
      state.current = { peak: Math.max(value, min, fallen), heldUntil: now };
    }
  }

  // Keep the marker falling while the level itself is no longer changing. Nothing moves until the hold is over.
  const peak = state.current?.peak;
  const settled = peak === undefined || peak <= value;
  useEffect(() => {
    if (!enabled || settled) return undefined;
    let frame = 0;
    let hold: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const held = state.current;
      if (!held || held.peak <= latest.current) return;
      const remaining = held.heldUntil - performance.now();
      if (remaining > 0) {
        hold = setTimeout(step, Math.ceil(remaining));
        return;
      }
      tick((n) => n + 1);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(hold);
    };
  }, [enabled, settled]);
  return peak;
}

/** The scale beside a meter. Only re-renders when its own props change, not on every level update. */
export const MeterScale = memo(function MeterScale({
  ticks,
  min,
  max,
  vertical,
  tickMarks,
  tickLabels,
}: {
  ticks: MeterTick[];
  min: number;
  max: number;
  vertical: boolean;
  tickMarks: boolean;
  tickLabels: boolean;
}) {
  return (
      <div aria-hidden="true" className={cn('relative shrink-0', vertical ? 'w-8' : 'h-4 w-full')}>
      {tickMarks ? ticks.map((tick) => {
        const fraction = fractionOf(tick.value, min, max);
        const pos = `${fraction * 100}%`;
        const align = fraction === 0 ? 'items-start' : fraction === 1 ? 'items-end -translate-x-full' : 'items-center -translate-x-1/2';
        return (
          <span
            key={tick.value}
            className={cn(
              'absolute flex text-caption leading-none text-tertiary whitespace-nowrap',
              vertical ? 'left-0 translate-y-1/2 flex-row items-center gap-1' : cn('top-0 flex-col gap-0.5', align),
            )}
            style={vertical ? { bottom: pos } : { left: pos }}
          >
            <span className={cn('bg-(--border-color-primary)', vertical ? 'h-px w-1' : 'h-1 w-px')} />
            {tickLabels && tick.label ? <span className={cn(vertical && (fraction === 0 ? '-translate-y-1/2' : fraction === 1 && 'translate-y-1/2'))}>{tick.label}</span> : null}
          </span>
        );
      }) : null}
    </div>
  );
});
// memo: audio meters re-render at frame rate; props are primitives (plus a hoisted `zones`).
// The fill is a single element driven by transform, with no React state or CSS transition.
export const AudioMeter = memo(function AudioMeter({
  value,
  min = 0,
  max = 100,
  zones = DEFAULT_ZONES,
  orientation = 'horizontal',
  segments,
  peak: explicitPeak,
  peakHold = false,
  peakHoldMs = 1500,
  peakDecayPerSecond = 20,
  size = 'md',
  label,
  inactive = false,
  className,
  fill = 'solid',
  ticks,
  tickMarks = true,
  tickLabels = true,
  zoneGap = 0,
  smoothing = false,
}: AudioMeterProps) {
  const vertical = orientation === 'vertical';
  const heldPeak = usePeakHold(value, min, !inactive && peakHold && explicitPeak === undefined, peakHoldMs, peakDecayPerSecond);
  const peak = explicitPeak ?? heldPeak;
  const peakPosition = peak === undefined ? undefined : fractionOf(peak, min, max) >= 1
    ? 'calc(100% - var(--stroke-hairline))' : `${fractionOf(peak, min, max) * 100}%`;
  const fraction = fractionOf(value, min, max);
  const clamped = Math.min(max, Math.max(min, value));

  const banded = fill === 'banded';
  const tones = inactive ? INACTIVE_TONE_VAR : TONE_VAR;
  const segmented = Boolean(segments && segments > 0);
  const gradient = useMemo(
    () => (banded ? bandGradient(zones, min, max, vertical, zoneGap, false, tones) : undefined),
    [banded, zones, min, max, vertical, zoneGap, tones],
  );
  const track = useMemo(
    () => segmented ? undefined : bandGradient(zones, min, max, vertical, zoneGap, true, tones),
    [segmented, zones, min, max, vertical, zoneGap, tones],
  );
  const smoothMs = smoothing === true ? SMOOTH_MS : smoothing === false ? 0 : Math.max(0, smoothing);

  let body;
  if (segments && segments > 0) {
    const lit = Math.round(fraction * segments);
    const blocks = [];
    for (let i = 0; i < segments; i++) {
      const at = min + ((i + 0.5) / segments) * (max - min);
      const tone = toneAt(zones, at);
      const isLit = i < lit;
      blocks.push(
        <div
          key={i}
          className={cn('min-h-0 min-w-0 flex-1 rounded-hairline',
            isLit && !inactive && TONE_BG[tone],
            !isLit && 'bg-tertiary',
          )}
          style={isLit ? (inactive ? { backgroundColor: tones[tone] } : undefined) : { backgroundColor: `color-mix(in srgb, ${tones[tone]} 40%, var(--background-color-tertiary))` }}
        />,
      );
    }
    body = <div className={cn('flex gap-px', vertical ? 'h-full flex-col-reverse' : 'w-full')}>{blocks}</div>;
  } else if (banded) {
    // clip-path (not scaleX) so the static gradient is revealed, never stretched.
    const hidden = `${(1 - fraction) * 100}%`;
    body = (
      <div
        className={cn('h-full w-full', smoothMs > 0 ? SMOOTH_CLASS : null)}
        style={{
          backgroundImage: gradient,
          clipPath: vertical ? `inset(${hidden} 0 0 0)` : `inset(0 ${hidden} 0 0)`,
          transitionDuration: smoothMs > 0 ? `${smoothMs}ms` : undefined,
        }}
      />
    );
  } else {
    body = (
      <div
        className={cn(
          'h-full w-full',
          inactive ? 'bg-(--text-color-disabled)' : TONE_BG[toneAt(zones, clamped)],
          vertical ? 'origin-bottom' : 'origin-left',
          smoothMs > 0 ? SMOOTH_CLASS : null,
        )}
        style={{
          transform: vertical ? `scaleY(${fraction})` : `scaleX(${fraction})`,
          transitionDuration: smoothMs > 0 ? `${smoothMs}ms` : undefined,
        }}
      />
    );
  }

  const meter = (
    <div
      role="meter"
      aria-label={label}
      aria-valuetext={inactive ? 'Inactive' : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={clamped}
      className={cn(
        'relative overflow-hidden rounded-hairline',
        !segmented && 'bg-tertiary',
        THICKNESS[orientation][size],
        className,
      )}
      style={{ backgroundImage: track }}
    >
      {body}
      {peakPosition !== undefined ? (
        <div
          className={cn('absolute bg-(--text-color-primary)', vertical ? 'inset-x-0 h-px' : 'inset-y-0 w-px')}
          style={vertical ? { bottom: peakPosition } : { left: peakPosition }}
        />
      ) : null}
    </div>
  );

  if (!ticks || ticks.length === 0 || !tickMarks) return meter;
  return (
    <div className={cn('flex gap-1', vertical ? 'h-full flex-row' : 'w-full flex-col')}>
      {meter}
      <MeterScale ticks={ticks} min={min} max={max} vertical={vertical} tickMarks={tickMarks} tickLabels={tickLabels} />
    </div>
  );
});
