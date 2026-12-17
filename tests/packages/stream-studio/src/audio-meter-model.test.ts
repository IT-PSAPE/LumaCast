import { describe, expect, it } from 'vitest';
import {
  METER_FLOOR_DB,
  METER_ZONES,
  dbToFraction,
  linearToDb,
} from '../../../../packages/stream-studio/src/audio/audio-meter-model';

describe('linearToDb', () => {
  it('maps a level of 0 to the meter floor', () => {
    expect(linearToDb(0)).toBe(METER_FLOOR_DB);
  });

  it('maps full scale (1) to 0dB', () => {
    expect(linearToDb(1)).toBeCloseTo(0, 5);
  });

  it('clamps very quiet levels to the floor rather than -Infinity', () => {
    // 20*log10(0.0000001) is far below -60dB.
    expect(linearToDb(0.0000001)).toBe(METER_FLOOR_DB);
  });

  it('treats negative or non-finite input as silence', () => {
    expect(linearToDb(-0.5)).toBe(METER_FLOOR_DB);
    expect(linearToDb(NaN)).toBe(METER_FLOOR_DB);
    expect(linearToDb(Infinity)).toBe(METER_FLOOR_DB);
  });

  it('matches the standard 20*log10 formula within range', () => {
    expect(linearToDb(0.5)).toBeCloseTo(20 * Math.log10(0.5), 5);
  });
});

describe('dbToFraction', () => {
  it('maps the floor to 0', () => {
    expect(dbToFraction(METER_FLOOR_DB)).toBe(0);
  });

  it('maps 0dB to 1', () => {
    expect(dbToFraction(0)).toBe(1);
  });

  it('maps the midpoint to 0.5', () => {
    expect(dbToFraction(-30)).toBeCloseTo(0.5, 5);
  });

  it('clamps values below the floor to 0', () => {
    expect(dbToFraction(-120)).toBe(0);
  });

  it('clamps values above 0dB to 1', () => {
    expect(dbToFraction(12)).toBe(1);
  });
});

describe('METER_ZONES', () => {
  it('covers the full -60..0 range with no gaps, in ascending order', () => {
    expect(METER_ZONES[0]).toEqual({ fromDb: -60, toDb: -20, tone: 'ok' });
    expect(METER_ZONES[1]).toEqual({ fromDb: -20, toDb: -9, tone: 'warn' });
    expect(METER_ZONES[2]).toEqual({ fromDb: -9, toDb: 0, tone: 'hot' });
  });
});
