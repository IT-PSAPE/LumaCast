import { audioBytes, isAudioFormat, isLossless, isVideoFormat, LOOKS_THE_SAME, outputSize, rateForQuality, type ImageExport, type MediaExport, type Target } from '@lumacast/media-model';
import type { Choices, FileEdit, FileInfo, PictureChoices, SoundChoices, VideoChoices } from '../shared/api';
import { secondsOfEdit, splitApart, trimOfEdit } from '../shared/parts';
import type { OpenFile } from './open-files';

/** Turns the choices for every file and the changes to one into what the media tools take. `bytes` is this file's part of a typed size. */
export function mediaExport(edit: FileEdit, choices: VideoChoices | SoundChoices, bytes?: number): MediaExport {
  const { format, quality, audioRate, channels, evenLoudness } = choices;
  // Lossless formats have no quality to give up for a size.
  const target = (rate?: number): Target => bytes !== undefined && !isLossless(format) ? { by: 'size', bytes }
    : rate !== undefined ? { by: 'rate', kilobitsPerSecond: rate } : { by: 'quality', quality };
  const shared = {
    trim: trimOfEdit(edit),
    speed: edit.speed,
    sound: { gain: edit.gain, fadeIn: edit.fadeIn, fadeOut: edit.fadeOut },
  };
  const audio = { kilobitsPerSecond: audioRate, channels, evenLoudness, sampleRate: choices.kind === 'sound' ? choices.sampleRate : undefined };
  if (choices.kind === 'video' && isVideoFormat(format)) {
    const { resolution, framesPerSecond, codec, encodeSpeed, colour, keepSubtitles, keepDetails } = choices;
    return {
      kind: 'video', format, target: target(choices.videoRate), ...shared, audio,
      framing: { crop: edit.crop, rotation: edit.rotation, mirrored: edit.mirrored },
      resolution, framesPerSecond, codec, encodeSpeed, colour, keepSubtitles, keepDetails, apart: splitApart(edit) || undefined,
    };
  }
  if (!isAudioFormat(format)) throw new Error('Not a sound format.');
  return { kind: 'audio', format, target: target(audioRate), ...shared, audio, title: edit.title, artist: edit.artist, keepCover: edit.keepCover !== false };
}

export function imageExport(edit: FileEdit, choices: PictureChoices, bytes?: number): ImageExport {
  const { format, quality, longestSide, profile, background, keepCamera, keepPlace, keepCopyright } = choices;
  return {
    kind: 'image', format, target: bytes === undefined || isLossless(format) ? { by: 'quality', quality } : { by: 'size', bytes },
    framing: { crop: edit.crop, rotation: edit.rotation, mirrored: edit.mirrored },
    light: edit.light, contrast: edit.contrast, saturation: edit.saturation,
    longestSide, enlarge: longestSide !== undefined, profile, background, keepCamera, keepPlace, keepCopyright,
  };
}

/** What a file's part of a typed size is worked out from: length for video and sound, pixels for pictures. */
export function sizeWeight(info: FileInfo, edit: FileEdit): number {
  if (info.kind === 'picture') {
    const { width, height } = outputSize({ width: info.width ?? 1, height: info.height ?? 1 }, { crop: edit.crop });
    return Math.max(1, width * height);
  }
  return Math.max(0.001, secondsOfEdit(edit, info.duration ?? 1));
}

/** About what the sound tracks of a video take. A recording with four tracks needs more of a typed size than one with one. */
export function soundBytes(file: OpenFile, edit: FileEdit, choices: Choices): number {
  if (choices.kind !== 'video' || !isVideoFormat(choices.format)) return 0;
  const rate = choices.audioRate ?? rateForQuality(LOOKS_THE_SAME, choices.format);
  return (file.tracks?.info.audioTracks ?? 0) * audioBytes(rate, sizeWeight(file.info, edit));
}
