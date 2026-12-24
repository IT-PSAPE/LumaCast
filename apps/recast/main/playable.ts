import type { MediaInfo } from '@lumacast/media-model';

/** Containers the window's player opens, with the type to serve them as. */
export const playerTypes: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
};
const pictureCodecs = new Set(['h264', 'vp8', 'vp9', 'av1', ...(process.platform === 'darwin' ? ['hevc'] : [])]);
const soundCodecs = new Set(['mp3', 'aac', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8']);

export function isPlayable(extension: string, { video, audio }: MediaInfo): boolean {
  if (!Object.hasOwn(playerTypes, extension)) return false;
  if (!video) return !!audio && soundCodecs.has(audio.codec);
  return pictureCodecs.has(video.codec) && (video.codec !== 'h264' || video.bitDepth === 8);
}
