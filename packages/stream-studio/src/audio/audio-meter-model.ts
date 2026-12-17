// Pure math for OBS-style audio meters: linear-to-dB conversion, the meter's
// fixed dB range, and its three colour zones. Peak hold is the shared AudioMeter's
// `peakHold`. No DOM — `mixer-channel.tsx` renders this via the shared VolumeMeter.

/** One reading of a channel: the linear 0..1 peak of each side. */
export interface StereoLevel { left: number; right: number }

export const SILENT_LEVEL: StereoLevel = { left: 0, right: 0 };

/** A channel's louder side, for places that show one bar per source. */
export function loudestSide(level: StereoLevel | undefined): number {
  return level ? Math.max(level.left, level.right) : 0;
}

/** Bottom of the meter's displayed dB range. Anything quieter reads as silence. */
export const METER_FLOOR_DB = -60;

/**
 * Converts a linear 0..1 amplitude (one side of an `AudioMixerEngine.level` reading)
 * into dB, clamped to `METER_FLOOR_DB`. A level of 0 (or any non-finite/
 * non-positive input) reads as the floor rather than -Infinity.
 */
export function linearToDb(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return METER_FLOOR_DB;
  const db = 20 * Math.log10(level);
  return Number.isFinite(db) ? Math.max(METER_FLOOR_DB, db) : METER_FLOOR_DB;
}

/**
 * Converts a dB value into a 0..1 fraction of the meter's `METER_FLOOR_DB..0`
 * range, clamping out-of-range input first. Used to size meter fills, the
 * peak-hold marker, and tick positions proportionally.
 */
export function dbToFraction(db: number): number {
  const clamped = Math.max(METER_FLOOR_DB, Math.min(0, db));
  return (clamped - METER_FLOOR_DB) / -METER_FLOOR_DB;
}

export type MeterZoneTone = 'ok' | 'warn' | 'hot';

export interface MeterZone {
  fromDb: number;
  toDb: number;
  tone: MeterZoneTone;
}

/** OBS-style three-zone meter scale: green up to -20dB, yellow to -9dB, red above. */
export const METER_ZONES: readonly MeterZone[] = [
  { fromDb: -60, toDb: -20, tone: 'ok' },
  { fromDb: -20, toDb: -9, tone: 'warn' },
  { fromDb: -9, toDb: 0, tone: 'hot' },
];

/** The scale printed beside the mixer's meters, every 6 dB as in OBS. */
export const METER_SCALE_DB: readonly number[] = [-60, -54, -48, -42, -36, -30, -24, -18, -12, -6, 0];
