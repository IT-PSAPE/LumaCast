import { isLossless, type MediaFormat } from './formats';
import type { AudioExport, AudioStreamInfo, QualityCurve, VideoExport } from './types';

/** The quality a slider starts at: much smaller, with no difference to see at a normal distance. */
export const LOOKS_THE_SAME = 75;

/** Slider quality against VMAF. 95 is where people stop telling the result from the source. */
const scores: readonly (readonly [quality: number, score: number])[] = [[1, 50], [25, 73], [50, 87], [LOOKS_THE_SAME, 95], [100, 99]];

/** `points` rise in x. Holds the end values outside them. */
function interpolate(points: readonly (readonly [number, number])[], x: number): number {
  const next = points.findIndex(([at]) => at >= x);
  if (next === -1) return points[points.length - 1]![1];
  if (next === 0) return points[0]![1];
  const [x0, y0] = points[next - 1]!;
  const [x1, y1] = points[next]!;
  return x1 === x0 ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
}

/** The VMAF score a quality aims at. */
export function scoreForQuality(quality: number): number {
  return interpolate(scores, quality);
}

function qualityForScore(score: number): number {
  return Math.round(interpolate(scores.map(([quality, value]) => [value, quality]), score));
}

/** Worst first, with a score for every point. Figures without a score are spread over the slider. */
function rising(curve: QualityCurve) {
  const { points } = curve;
  return points.map(({ level, bitsPerSecond, score }, index) => ({
    level, bits: Math.log(Math.max(1, bitsPerSecond)),
    score: score ?? scoreForQuality(points.length === 1 ? LOOKS_THE_SAME : 100 - 99 * index / (points.length - 1)),
  })).reverse();
}

/** The encoder level for a quality. The export uses this same figure, so the size shown is the size made. */
export function levelForQuality(curve: QualityCurve, quality: number): number {
  return interpolate(rising(curve).map((point) => [point.score, point.level]), scoreForQuality(quality));
}

/** The picture's data rate at a quality, without sound. */
export function videoBitsFor(curve: QualityCurve, quality: number): number {
  return Math.exp(interpolate(rising(curve).map((point) => [point.score, point.bits]), scoreForQuality(quality)));
}

/** What the file format itself needs, about one index entry for every frame and block of sound. */
export const containerBits = 6_000;

/** Size of a video at a quality. `seconds` is the length of the result, `audioKilobits` covers all its sound tracks. */
export function bytesFor(curve: QualityCurve, quality: number, seconds: number, audioKilobits = 0): number {
  return Math.round((videoBitsFor(curve, quality) + audioKilobits * 1000 + containerBits) * seconds / 8);
}

/** The quality a typed size comes to. When it is too small, `smallestBytes` is about what this picture size needs. */
export function qualityForBytes(curve: QualityCurve, bytes: number, seconds: number, audioKilobits = 0): { quality: number; reachable: boolean; smallestBytes: number } {
  const smallestBytes = bytesFor(curve, 1, seconds, audioKilobits);
  const wanted = seconds > 0 ? bytes * 8 / seconds - audioKilobits * 1000 - containerBits : 0;
  if (bytes < smallestBytes || wanted <= 0) return { quality: 1, reachable: false, smallestBytes };
  const score = interpolate(rising(curve).map((point) => [point.bits, point.score]), Math.log(wanted));
  return { quality: qualityForScore(score), reachable: true, smallestBytes };
}

/** kbps offered for sound. */
export const audioRates = [32, 48, 64, 96, 128, 160, 192, 256, 320] as const;

/** kbps for stereo sound at a quality. MP3 and Vorbis need more than AAC for the same sound, Opus less. */
export function rateForQuality(quality: number, format?: MediaFormat): number {
  const rate = interpolate([[1, 48], [40, 96], [LOOKS_THE_SAME, 160], [100, 288]], quality);
  const scaled = rate * (format === 'mp3' || format === 'ogg' ? 1.2 : format === 'opus' || format === 'webm' ? 0.8 : 1);
  return audioRates.reduce((best, step) => Math.abs(step - scaled) < Math.abs(best - scaled) ? step : best);
}

const losslessSound = /^(pcm_|flac|alac|ape|wavpack|tta)/;

/** Sample rates from the highest, with the kbps per channel Vorbis still accepts at each. */
const vorbisMost: readonly (readonly [number, number])[] = [[40_000, 240], [26_000, 160], [19_000, 80], [15_000, 96], [9_000, 48], [0, 40]];

/** The most each encoder takes per channel or in all, which low sample rates bring down a long way. */
function mostSoundRate(format: MediaFormat, sampleRate: number, channels: number): number {
  if (format === 'mp3') return sampleRate <= 12_000 ? 64 : sampleRate <= 24_000 ? 160 : 320;
  if (format === 'opus' || format === 'webm') return 256 * channels;
  if (format === 'ogg') return vorbisMost.find(([from]) => sampleRate >= from)![1] * channels;
  return 6 * sampleRate / 1000 * channels;
}

/**
 * kbps each sound track is written at, also the figure to show a size from. Lossy sound is never written
 * much above what the source has, because it cannot sound better.
 */
export function soundRate(source: AudioStreamInfo | undefined, choice: VideoExport | AudioExport): number {
  const { audio, target, format } = choice;
  const surround = isLossless(format) || format === 'mp4' || format === 'mov' || format === 'mkv';
  const channels = audio.channels ?? Math.min(source?.channels ?? 2, surround ? 8 : 2);
  const sampleRate = audio.sampleRate ?? source?.sampleRate ?? 48_000;
  if (isLossless(format)) {
    const bits = /^pcm_[sfu](24|32|64)/.test(source?.codec ?? '') ? 24 : 16;
    return sampleRate * channels * bits / 1000 * (format === 'flac' ? 0.6 : 1);
  }
  const most = mostSoundRate(format, sampleRate, channels);
  if (audio.kilobitsPerSecond !== undefined) return Math.min(most, audio.kilobitsPerSecond);
  const wanted = rateForQuality(target.by === 'quality' ? target.quality : LOOKS_THE_SAME, format) * (channels === 1 ? 0.6 : channels > 2 ? 2 : 1);
  const lossy = source && !losslessSound.test(source.codec);
  // Unknown is taken as a usual rate, or a quiet file with several tracks would grow by its sound alone.
  const has = lossy ? (source.bitsPerSecond ?? 64_000 * Math.max(2, source.channels)) / 1000 * (choice.speed ?? 1) : Infinity;
  const enough = Math.min(wanted, has);
  // MP3 only comes at fixed rates.
  return Math.min(most, format === 'mp3' ? audioRates.find((rate) => rate >= enough * 0.95) ?? 320 : enough);
}

export function audioBytes(kilobitsPerSecond: number, seconds: number): number {
  return Math.round(kilobitsPerSecond * 125 * seconds);
}

const units = ['bytes', 'KB', 'MB', 'GB', 'TB'] as const;

/** "1.9 GB", "24 MB", "520 KB". A thousand to the step, as file managers count. */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  // 999.5 rounds up to the next unit rather than reading "1000 KB".
  while (value >= 999.5 && unit < units.length - 1) { value /= 1000; unit += 1; }
  if (unit === 0) return `${Math.round(value)} ${Math.round(value) === 1 ? 'byte' : 'bytes'}`;
  return `${value < 9.95 ? Number(value.toFixed(1)) : Math.round(value)} ${units[unit]}`;
}

/** Reads "500 mb", "1.9GB" or "1,5 gb". A number on its own is megabytes. */
export function parseBytes(text: string): number | null {
  const match = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*(b|bytes?|kb?|mb?|gb?|tb?)?\s*$/i.exec(text);
  if (!match) return null;
  const power = 'bkmgt'.indexOf((match[2] ?? 'm')[0]!.toLowerCase());
  const bytes = Math.round(Number(match[1]!.replace(',', '.')) * 1000 ** power);
  return bytes > 0 && Number.isSafeInteger(bytes) ? bytes : null;
}
