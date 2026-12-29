import { audioFormats, isAudioFormat, isLossless, isVideoFormat, LOOKS_THE_SAME, videoFormats, type VideoCodec, type VideoFormat } from '@lumacast/media-model';
import type { ArchiveChoices, Choices, DataChoices, PdfChoices, PictureChoices, SoundChoices, Tools, VideoChoices } from '../shared/api';
import type { WorkKind } from './messages';

export interface AllChoices {
  video: VideoChoices; picture: PictureChoices; sound: SoundChoices; pdf: PdfChoices; data: DataChoices; archive: ArchiveChoices;
}

export const noTools: Tools = { ffmpeg: false, ghostscript: false, formats: [], codecs: [] };

/** Until main has looked, nothing is said to be missing. */
export const toolsUnknown: Tools = {
  ffmpeg: true, ghostscript: true, formats: [...videoFormats, ...audioFormats], codecs: ['h264', 'h265', 'av1', 'vp9'],
};

export const firstChoices: AllChoices = {
  video: {
    kind: 'video', format: 'mp4', quality: LOOKS_THE_SAME, codec: 'h264', encodeSpeed: 'balanced',
    evenLoudness: false, colour: 'standard', keepSubtitles: true, keepDetails: false,
  },
  picture: {
    kind: 'picture', format: 'jpg', quality: LOOKS_THE_SAME, profile: 'srgb', background: 'white',
    keepCamera: true, keepPlace: false, keepCopyright: true,
  },
  sound: { kind: 'sound', format: 'mp3', quality: LOOKS_THE_SAME, evenLoudness: false },
  pdf: { kind: 'pdf', format: 'pdf', size: 'original' },
  data: { kind: 'data', format: 'csv' },
  archive: { kind: 'archive', format: 'zip' },
};

const codecs: Record<VideoFormat, readonly VideoCodec[]> = {
  mp4: ['h264', 'h265', 'av1'], mov: ['h264', 'h265'], webm: ['vp9', 'av1'], mkv: ['h264', 'h265', 'av1', 'vp9'],
};
export const codecNames: Record<VideoCodec, string> = { h264: 'H.264', h265: 'H.265', av1: 'AV1', vp9: 'VP9' };
export function codecsFor(format: string): readonly VideoCodec[] { return isVideoFormat(format) ? codecs[format] : []; }

/** Without FFmpeg nothing can be made anyway, so nothing is held back on its account. */
export function canMake(tools: Tools, format: string): boolean {
  return !tools.ffmpeg || (tools.formats as string[]).includes(format);
}
export function canEncode(tools: Tools, codec: VideoCodec): boolean { return !tools.ffmpeg || tools.codecs.includes(codec); }

function fitCodec(choices: VideoChoices, tools: Tools): VideoChoices {
  const fits = codecsFor(choices.format);
  if (!fits.length || (fits.includes(choices.codec) && canEncode(tools, choices.codec))) return choices;
  return { ...choices, codec: fits.find((codec) => canEncode(tools, codec)) ?? fits[0]! };
}

/** Moves off what the installed FFmpeg cannot make, to the first one that it can. */
export function fitToTools(all: AllChoices, tools: Tools): AllChoices {
  const video = canMake(tools, all.video.format) ? all.video
    : { ...all.video, format: [...videoFormats, ...audioFormats].find((format) => canMake(tools, format)) ?? all.video.format };
  const sound = canMake(tools, all.sound.format) ? all.sound
    : { ...all.sound, format: audioFormats.find((format) => canMake(tools, format)) ?? all.sound.format };
  return { ...all, video: fitCodec(video, tools), sound };
}

/** Applies one change and drops what no longer fits it: a size, a rate and a quality say the same thing three ways. */
export function changeChoices<K extends WorkKind>(choices: AllChoices[K], change: Partial<AllChoices[K]>, tools: Tools = noTools): AllChoices[K] {
  let next = { ...choices, ...change } as Choices;
  const soundOnly = next.kind === 'sound' || (next.kind === 'video' && isAudioFormat(next.format));
  if ('quality' in change && 'quality' in next) {
    if (!('totalBytes' in change)) delete next.totalBytes;
    if (next.kind === 'video') delete next.videoRate;
    if (soundOnly && next.kind !== 'picture') delete next.audioRate;
  }
  if ('videoRate' in change && next.kind === 'video') delete next.totalBytes;
  if ('audioRate' in change && soundOnly && 'totalBytes' in next) delete next.totalBytes;
  if ('format' in change && 'quality' in next) {
    if (isLossless(next.format)) delete next.totalBytes;
    if (next.kind === 'video') {
      delete next.videoRate;
      next = fitCodec(next, tools);
    }
  }
  return next as AllChoices[K];
}

/** What a new set of files starts with: the way of saving stays, and sizes meant for the old files go. */
export function choicesForNewFiles(all: AllChoices): AllChoices {
  const { totalBytes: _video, videoRate: _rate, ...video } = all.video;
  const { totalBytes: _picture, longestSide: _side, ...picture } = all.picture;
  const { totalBytes: _sound, ...sound } = all.sound;
  return { ...all, video, picture, sound };
}
