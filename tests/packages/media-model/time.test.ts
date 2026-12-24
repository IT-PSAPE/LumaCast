import { describe, expect, it } from 'vitest';
import { formatTime, keptDuration, parseTime } from '@lumacast/media-model';

describe('time', () => {
  it('always shows hours', () => {
    expect(formatTime(2465)).toBe('0:41:05');
    expect(formatTime(5343.6, { tenths: true })).toBe('1:29:03.6');
    expect(formatTime(0, { tenths: true })).toBe('0:00:00.0');
    expect(formatTime(36_000)).toBe('10:00:00');
    expect(formatTime(Number.NaN)).toBe('0:00:00');
    expect(formatTime(-4)).toBe('0:00:00');
  });

  it('never rounds up to 60', () => {
    expect(formatTime(59.6)).toBe('0:01:00');
    expect(formatTime(59.96, { tenths: true })).toBe('0:01:00.0');
    expect(formatTime(3599.99, { tenths: true })).toBe('1:00:00.0');
  });

  it.each([
    ['1:02:03.4', 3723.4], ['2:03', 123], ['95', 95], ['1h2m3s', 3723], ['1h 2m', 3720], [' 90 sec ', 90],
    ['2 min', 120], ['1.5h', 5400], ['0:41:05', 2465], ['90:00', 5400], ['3,5', 3.5], ['.5', 0.5], ['1 : 02', 62], ['0', 0],
  ])('reads %s', (text, seconds) => { expect(parseTime(text)).toBe(seconds); });

  it.each(['', '  ', 'abc', '-5', '1:', ':30', '1:75', '1:60:00', '1:2:3:4', '1 2', '1.2.3', '3s2m', 'h', '1e3', 'NaN'])(
    'refuses %j', (text) => { expect(parseTime(text)).toBeNull(); });

  it('reads back what it shows', () => {
    for (const seconds of [0, 9.9, 61.1, 3723.4, 86_399.9]) expect(parseTime(formatTime(seconds, { tenths: true }))).toBe(seconds);
  });

  it('gives the length that is kept', () => {
    expect(keptDuration({ start: 10 }, 60)).toBe(50);
    expect(keptDuration({ start: 10, end: 30 }, 60, 2)).toBe(10);
    expect(keptDuration({ start: 0, end: 100 }, 60)).toBe(60);
    expect(keptDuration({ start: 70 }, 60)).toBe(0);
  });
});
