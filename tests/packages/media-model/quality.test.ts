import { describe, expect, it } from 'vitest';
import {
  audioBytes, bytesFor, formatBytes, levelForQuality, LOOKS_THE_SAME, parseBytes, qualityForBytes, rateForQuality, scoreForQuality, soundRate, videoBitsFor,
  type AudioExport, type QualityCurve,
} from '@lumacast/media-model';

const curve: QualityCurve = {
  encoder: 'libx264', measured: true,
  points: [
    { level: 17, bitsPerSecond: 16_000_000, score: 99 }, { level: 23, bitsPerSecond: 4_000_000, score: 95 },
    { level: 30, bitsPerSecond: 1_000_000, score: 84 }, { level: 39, bitsPerSecond: 250_000, score: 50 },
  ],
};
const sound = (format: AudioExport['format'], quality = LOOKS_THE_SAME): AudioExport =>
  ({ kind: 'audio', format, target: { by: 'quality', quality }, trim: { start: 0 }, audio: {}, sound: {} });

describe('video quality', () => {
  it('starts at VMAF 95 and rises all the way', () => {
    expect(scoreForQuality(LOOKS_THE_SAME)).toBe(95);
    for (let quality = 2; quality <= 100; quality += 1) expect(scoreForQuality(quality)).toBeGreaterThan(scoreForQuality(quality - 1));
  });

  it('gives the level and size from one curve', () => {
    expect(levelForQuality(curve, LOOKS_THE_SAME)).toBe(23);
    expect(videoBitsFor(curve, LOOKS_THE_SAME)).toBeCloseTo(4_000_000);
    expect(bytesFor(curve, LOOKS_THE_SAME, 60, 128)).toBeCloseTo((4_000_000 + 128_000) * 60 / 8, -5);
    for (let quality = 2; quality <= 100; quality += 1) expect(bytesFor(curve, quality, 60)).toBeGreaterThanOrEqual(bytesFor(curve, quality - 1, 60));
  });

  it('finds the quality of a typed size, and says when it cannot be reached', () => {
    for (const quality of [10, 40, 75, 95]) {
      const found = qualityForBytes(curve, bytesFor(curve, quality, 60, 128), 60, 128);
      expect(found.reachable).toBe(true);
      expect(Math.abs(found.quality - quality)).toBeLessThanOrEqual(1);
    }
    const small = qualityForBytes(curve, 100_000, 60, 128);
    expect(small).toMatchObject({ quality: 1, reachable: false });
    expect(small.smallestBytes).toBe(bytesFor(curve, 1, 60, 128));
  });

  it('still answers for a curve without scores or with one point', () => {
    const bare = { ...curve, points: curve.points.map(({ level, bitsPerSecond }) => ({ level, bitsPerSecond })) };
    expect(bytesFor(bare, 100, 10)).toBeGreaterThan(bytesFor(bare, 1, 10));
    expect(levelForQuality({ ...curve, points: [curve.points[1]!] }, 5)).toBe(23);
  });
});

describe('sound', () => {
  it('needs more for MP3 and less for Opus', () => {
    expect(rateForQuality(LOOKS_THE_SAME, 'mp3')).toBeGreaterThan(rateForQuality(LOOKS_THE_SAME, 'm4a'));
    expect(rateForQuality(LOOKS_THE_SAME, 'opus')).toBeLessThan(rateForQuality(LOOKS_THE_SAME, 'm4a'));
  });

  it('never spends more than a lossy source has, and keeps to what a format can hold', () => {
    expect(soundRate({ codec: 'aac', channels: 2, sampleRate: 48_000, bitsPerSecond: 96_000 }, sound('m4a'))).toBe(96);
    expect(soundRate({ codec: 'pcm_s16le', channels: 2, sampleRate: 48_000, bitsPerSecond: 1_536_000 }, sound('m4a'))).toBe(160);
    expect(soundRate({ codec: 'pcm_s16le', channels: 1, sampleRate: 16_000, bitsPerSecond: 256_000 }, sound('mp3', 100))).toBeLessThanOrEqual(160);
    expect(soundRate({ codec: 'aac', channels: 2, sampleRate: 48_000 }, sound('wav'))).toBe(1536);
    expect(audioBytes(128, 60)).toBe(960_000);
  });
});

describe('sizes as text', () => {
  it.each([[0, '0 bytes'], [1, '1 byte'], [520_000, '520 KB'], [999_600, '1 MB'], [1_900_000_000, '1.9 GB'], [24_400_000, '24 MB'], [9_960_000, '10 MB']])('writes %d', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
  it.each([['500 mb', 500e6], ['1.9GB', 1.9e9], ['1,5 gb', 1.5e9], ['520k', 520e3], ['25', 25e6], ['.5 MB', 5e5], ['80 bytes', 80]])('reads %s', (text, bytes) => {
    expect(parseBytes(text)).toBe(bytes);
  });
  it.each(['', '0', 'big', '-5 MB', '5 mbps', '1.2.3 GB'])('refuses "%s"', (text) => { expect(parseBytes(text)).toBeNull(); });
});
