import type { Choices, ExportRequest, FileEdit, FileInfo } from '../shared/api';
import { FILE_LIMIT } from '../shared/api';
import { outputs } from '../shared/kinds';
import { PART_LIMIT, partsOfEdit } from '../shared/parts';

/** Everything the window sends is checked here and copied field by field, so nothing unknown gets further. */

function refuse(what: string): never { throw new Error(`Recast was asked for something it cannot do (${what}).`); }

function fields(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(what);
  return value as Record<string, unknown>;
}

export function numberIn(value: unknown, minimum: number, maximum: number, what: string): number {
  if (typeof value !== 'number' || !(value >= minimum && value <= maximum)) refuse(what);
  return value;
}
export function wholeIn(value: unknown, minimum: number, maximum: number, what: string): number {
  const number = numberIn(value, minimum, maximum, what);
  return Number.isInteger(number) ? number : refuse(what);
}
function optional<T, A extends unknown[]>(check: (value: unknown, ...rest: A) => T, value: unknown, ...rest: A): T | undefined {
  return value === undefined ? undefined : check(value, ...rest);
}
function oneOf<T>(value: unknown, choices: readonly T[], what: string): T {
  return choices.includes(value as T) ? value as T : refuse(what);
}
function flag(value: unknown, what: string): boolean { return oneOf(value, [true, false], what); }
function words(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length > 1000) refuse(what);
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
}
function wholeList(value: unknown, minimum: number, maximum: number, what: string): number[] {
  if (!Array.isArray(value) || value.length > maximum - minimum + 1) refuse(what);
  return [...new Set(value.map((entry) => wholeIn(entry, minimum, maximum, what)))];
}

export function checkId(value: unknown): string {
  return typeof value === 'string' && value.length <= 64 ? value : refuse('file');
}

export function checkIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > FILE_LIMIT) refuse('files');
  return [...new Set(value.map(checkId))];
}

function checkCrop(value: unknown, { width, height }: FileInfo) {
  const crop = fields(value, 'crop');
  if (!width || !height) refuse('crop');
  const x = wholeIn(crop.x, 0, width - 1, 'crop');
  const y = wholeIn(crop.y, 0, height - 1, 'crop');
  return { x, y, width: wholeIn(crop.width, 1, width - x, 'crop'), height: wholeIn(crop.height, 1, height - y, 'crop') };
}

function checkCuts(value: unknown, length: number) {
  if (!Array.isArray(value) || value.length >= PART_LIMIT) refuse('cuts');
  return value.map((entry) => {
    const cut = fields(entry, 'cut');
    const start = numberIn(cut.start, 0, length, 'cut');
    return { start, end: numberIn(cut.end, start, length, 'cut') };
  });
}

/** A length read from the picture stream can differ slightly from the file's own. */
const timeSlack = 0.05;

export function checkEdit(value: unknown, info: FileInfo): FileEdit {
  const edit = fields(value, 'edit');
  const length = info.duration ?? Number.MAX_SAFE_INTEGER;
  const start = optional(numberIn, edit.start, 0, length, 'start');
  const end = optional(numberIn, edit.end, 0, length + timeSlack, 'end');
  const cuts = optional(checkCuts, edit.cuts, length);
  if (partsOfEdit({ start, end, cuts }, length).some((part) => part.start >= part.end)) refuse('times');
  return {
    crop: optional(checkCrop, edit.crop, info),
    rotation: optional(oneOf, edit.rotation, [0, 90, 180, 270] as const, 'rotation'),
    mirrored: optional(flag, edit.mirrored, 'mirror'),
    start, end: end === undefined ? undefined : Math.min(end, length), cuts,
    separate: optional(flag, edit.separate, 'separate'),
    speed: optional(numberIn, edit.speed, 0.25, 4, 'speed'),
    gain: optional(numberIn, edit.gain, -60, 60, 'volume'),
    fadeIn: optional(numberIn, edit.fadeIn, 0, 3600, 'fade'),
    fadeOut: optional(numberIn, edit.fadeOut, 0, 3600, 'fade'),
    light: optional(numberIn, edit.light, -100, 100, 'light'),
    contrast: optional(numberIn, edit.contrast, -100, 100, 'contrast'),
    saturation: optional(numberIn, edit.saturation, -100, 100, 'saturation'),
    title: optional(words, edit.title, 'title'),
    artist: optional(words, edit.artist, 'artist'),
    keepCover: optional(flag, edit.keepCover, 'cover'),
    pagesOut: optional(wholeList, edit.pagesOut, 1, info.pages ?? 0, 'pages'),
    columnsOut: optional(wholeList, edit.columnsOut, 0, (info.columns ?? 0) - 1, 'columns'),
    headerRow: optional(flag, edit.headerRow, 'header row'),
  };
}

export function checkChoices(value: unknown): Choices {
  const choices = fields(value, 'choices');
  const kind = oneOf(choices.kind, ['video', 'picture', 'sound', 'pdf', 'data', 'archive'] as const, 'kind');
  const quality = () => numberIn(choices.quality, 1, 100, 'quality');
  const totalBytes = () => optional(wholeIn, choices.totalBytes, 1, 1e14, 'size');
  const audioRate = () => optional(numberIn, choices.audioRate, 1, 10_000, 'data rate');
  const channels = () => optional(oneOf, choices.channels, [1, 2] as const, 'channels');
  switch (kind) {
    case 'video': return {
      kind, format: oneOf(choices.format, outputs.video, 'format'), quality: quality(), totalBytes: totalBytes(),
      videoRate: optional(numberIn, choices.videoRate, 1, 1_000_000, 'data rate'),
      resolution: optional(wholeIn, choices.resolution, 16, 16_384, 'video size'),
      framesPerSecond: optional(numberIn, choices.framesPerSecond, 1, 240, 'frame rate'),
      codec: oneOf(choices.codec, ['h264', 'h265', 'av1', 'vp9'] as const, 'codec'),
      encodeSpeed: oneOf(choices.encodeSpeed, ['faster', 'balanced', 'smaller'] as const, 'speed'),
      audioRate: audioRate(), channels: channels(), evenLoudness: flag(choices.evenLoudness, 'loudness'),
      colour: oneOf(choices.colour, ['standard', 'keep'] as const, 'colour'),
      keepSubtitles: flag(choices.keepSubtitles, 'subtitles'), keepDetails: flag(choices.keepDetails, 'details'),
    };
    case 'picture': return {
      kind, format: oneOf(choices.format, outputs.picture, 'format'), quality: quality(), totalBytes: totalBytes(),
      longestSide: optional(wholeIn, choices.longestSide, 1, 16_384, 'longest side'),
      profile: oneOf(choices.profile, ['srgb', 'p3', 'keep'] as const, 'colour profile'),
      background: oneOf(choices.background, ['white', 'black'] as const, 'background'),
      keepCamera: flag(choices.keepCamera, 'camera'), keepPlace: flag(choices.keepPlace, 'place'), keepCopyright: flag(choices.keepCopyright, 'copyright'),
    };
    case 'sound': return {
      kind, format: oneOf(choices.format, outputs.sound, 'format'), quality: quality(), totalBytes: totalBytes(),
      audioRate: audioRate(), sampleRate: optional(wholeIn, choices.sampleRate, 8000, 192_000, 'sample rate'),
      channels: channels(), evenLoudness: flag(choices.evenLoudness, 'loudness'),
    };
    case 'pdf': return { kind, format: oneOf(choices.format, outputs.pdf, 'format'), size: oneOf(choices.size, ['original', 'smaller', 'smallest'] as const, 'size') };
    case 'data': return { kind, format: oneOf(choices.format, outputs.data, 'format') };
    case 'archive': return { kind, format: oneOf(choices.format, outputs.archive, 'format') };
  }
}

export function checkExport(value: unknown, find: (id: string) => FileInfo | undefined, canMake: (choices: Choices) => boolean): ExportRequest {
  const request = fields(value, 'export');
  const choices = checkChoices(request.choices);
  if (!canMake(choices)) refuse('format');
  if (!Array.isArray(request.files) || request.files.length < 1 || request.files.length > FILE_LIMIT) refuse('files');
  const files = request.files.map((entry) => {
    const { id: given, edit } = fields(entry, 'file');
    const id = checkId(given);
    const info = find(id) ?? refuse('file that is not open');
    if (choices.kind !== 'archive' && info.kind !== choices.kind) refuse('kind');
    // A file with a problem fails by itself later; what is known about it may no longer fit its changes.
    return { id, edit: choices.kind === 'archive' || info.problem ? {} : checkEdit(edit, info) };
  });
  if (new Set(files.map((file) => file.id)).size !== files.length) refuse('files');
  return { files, choices };
}
