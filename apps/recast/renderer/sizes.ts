import {
  audioBytes, containerBits, holdsCover, isLossless, isVideoFormat, soundRate as rateOf, videoBitsFor, type QualityCurve,
} from '@lumacast/media-model';
import type { FileInfo, PdfChoices, PictureChoices, SoundChoices, VideoChoices } from '../shared/api';
import { partsOfEdit, resultCount, secondsOfEdit, splitApart, trimOfEdit } from '../shared/parts';
import { framedSize } from './framing';
import type { Item } from './store';

export type PlayedChoices = VideoChoices | SoundChoices;

/** The end is before the start. Nothing can be worked out until that is put right. */
export function timesWrong({ file, edit }: Item): boolean {
  if (edit.start === undefined && edit.end === undefined && !edit.cuts) return false;
  return partsOfEdit(edit, file.duration ?? Infinity).some(({ start, end }) => start >= end);
}

/** Seconds of the result, or of the whole file while its times are wrong. */
export function secondsOf(item: Item): number {
  const { file, edit } = item;
  if (timesWrong(item)) return file.duration ?? 0;
  return file.duration ? secondsOfEdit(edit, file.duration) : 0;
}

/** A file's part of a typed size: length for video and sound, pixels for pictures. The main process shares it out the same way. */
export function weightOf(item: Item): number {
  if (item.file.kind !== 'picture') return Math.max(0.001, secondsOf(item) || 1);
  const { width, height } = framedSize(item.file, { crop: item.edit.crop });
  return Math.max(1, width * height);
}

/** The file on screen and a few others spread over the row. Measuring 200 files to show one number would never end. */
export function sampleOf(items: readonly Item[], selected: string | null, most: number): Item[] {
  const chosen = items.filter((item) => item.file.id === selected);
  const others = items.filter((item) => item.file.id !== selected);
  const room = Math.min(others.length, most - chosen.length);
  for (let index = 0; index < room; index++) chosen.push(others[Math.floor(index * others.length / room)]!);
  return chosen;
}

/** The total for all files, or for some of them, taking the ones that were not measured to be like the ones that were. */
export function spreadTotal(items: readonly Item[], known: ReadonlyMap<string, number>, covered = items): number | null {
  let bytes = 0;
  let weight = 0;
  for (const item of items) {
    const found = known.get(item.file.id);
    if (found !== undefined) { bytes += found; weight += weightOf(item); }
  }
  return weight === 0 ? null : covered.reduce((sum, item) => sum + (known.get(item.file.id) ?? bytes / weight * weightOf(item)), 0);
}

/** kbps of one sound track, worked out as the export does. */
export function soundRate(choices: PlayedChoices, quality = choices.quality, source?: FileInfo['audio']): number {
  const shared = { target: { by: 'quality', quality }, trim: { start: 0 }, sound: {}, audio: { kilobitsPerSecond: choices.audioRate, channels: choices.channels } } as const;
  return rateOf(source, isVideoFormat(choices.format) ? { kind: 'video', format: choices.format, framing: {}, ...shared } : { kind: 'audio', format: choices.format, ...shared });
}

/** The share of a picture's detail this file has against the one that was measured. */
function pixels({ file, edit }: Item): number { const { width, height } = framedSize(file, edit); return width * height; }

export type Curves = ReadonlyMap<string, { item: Item; curve: QualityCurve }>;

function videoBytes(item: Item, choices: VideoChoices, quality: number, curves: Curves): number | null {
  const seconds = secondsOf(item);
  const sound = item.file.hasAudio ? soundRate(choices, quality, item.file.audio) * (item.file.audioTracks ?? 1) : 0;
  const rest = audioBytes(sound, seconds) + containerBits / 8 * seconds;
  if (choices.videoRate !== undefined) return choices.videoRate * 125 * seconds + rest;
  const own = curves.get(item.file.id);
  const known = own ?? curves.values().next().value;
  if (!known) return null;
  const scale = own ? 1 : pixels(item) / pixels(known.item);
  return videoBitsFor(known.curve, quality) * scale / 8 * seconds + rest;
}

/** The size of every video or sound together at a quality. Null while nothing is known. */
export function playedTotal(items: readonly Item[], choices: PlayedChoices, quality: number, curves: Curves): number | null {
  let total = 0;
  for (const item of items) {
    if (!item.file.duration) return null;
    const bytes = choices.kind === 'video' && isVideoFormat(choices.format) ? videoBytes(item, choices, quality, curves)
      : (losslessBytes(item, choices) ?? audioBytes(soundRate(choices, quality, item.file.audio), secondsOf(item)))
        + (holdsCover(choices.format) && item.edit.keepCover !== false ? (item.file.coverBytes ?? 0) * resultCount(item.edit, item.file.duration) : 0);
    if (bytes === null) return null;
    total += bytes;
  }
  return total;
}

function losslessBytes(item: Item, choices: PlayedChoices): number | null {
  if (!isLossless(choices.format)) return null;
  const rate = (choices.kind === 'sound' ? choices.sampleRate : undefined) ?? item.file.audio?.sampleRate ?? 48_000;
  const plain = secondsOf(item) * rate * (choices.channels ?? item.file.audio?.channels ?? 2) * 2;
  // FLAC usually packs music and speech to a little over half.
  return choices.format === 'flac' ? plain * 0.6 : plain;
}

/** The quality that comes closest to a size without going over it. */
export function qualityForTotal(total: number, sizeAt: (quality: number) => number): { quality: number; reachable: boolean; smallest: number } {
  const smallest = sizeAt(1);
  if (total < smallest) return { quality: 1, reachable: false, smallest };
  let low = 1;
  let high = 100;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (sizeAt(middle) <= total) low = middle;
    else high = middle - 1;
  }
  return { quality: low, reachable: true, smallest };
}

/** kbps of the picture in one video, for the field that shows and takes it. */
export function pictureRate(item: Item, choices: VideoChoices, quality: number, curves: Curves): number | null {
  if (choices.videoRate !== undefined) return choices.videoRate;
  const known = curves.get(item.file.id);
  return known ? videoBitsFor(known.curve, quality) / 1000 : null;
}

/** What a new measure is needed for. Quality is left out for video: one curve answers for all of them. */
export function measureKey({ file, edit, version }: Item, choices: VideoChoices | PictureChoices | PdfChoices, tools: string): string {
  const { crop, rotation, speed, light, contrast, saturation, pagesOut } = edit;
  switch (choices.kind) {
    case 'video': {
      const { format, codec, resolution, framesPerSecond, encodeSpeed, colour } = choices;
      return JSON.stringify([file.id, version, tools, crop, rotation, trimOfEdit(edit), splitApart(edit), speed, format, codec, resolution, framesPerSecond, encodeSpeed, colour]);
    }
    case 'picture': {
      const { totalBytes: _total, ...rest } = choices;
      return JSON.stringify([file.id, version, crop, rotation, edit.mirrored, light, contrast, saturation, rest]);
    }
    case 'pdf': return JSON.stringify([file.id, version, tools, pagesOut, choices.format, choices.size]);
  }
}
