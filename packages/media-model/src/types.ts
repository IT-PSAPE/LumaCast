import type { AudioFormat, ImageFormat, VideoFormat } from './formats';

/** A region of the upright source picture, in source pixels, before rotation and mirroring. */
export interface Crop { x: number; y: number; width: number; height: number }

export type Rotation = 0 | 90 | 180 | 270;

/** A stretch of a file, in seconds. */
export interface Part { start: number; end: number }

/** What is kept of a file, in seconds of the source. `end` left out means the end of the file. */
export interface Trim {
  start: number;
  end?: number;
  /** Stretches between the two that are left out as well, in order. One without any length only divides what is kept. */
  cuts?: readonly Part[];
}

/** Order of work: crop, then rotate clockwise, then mirror left to right. */
export interface Framing { crop?: Crop; rotation?: Rotation; mirrored?: boolean }

export interface VideoStreamInfo {
  /** Size as shown: square pixels, after the file's own rotation. Crops use this size. */
  width: number;
  height: number;
  codec: string;
  framesPerSecond?: number;
  /** For video with an uneven rate: the most frames it shows in a second, where `framesPerSecond` is the average. */
  fastestFrames?: number;
  bitsPerSecond?: number;
  /** HDR transfer (PQ or HLG). */
  hdr: boolean;
  bitDepth: number;
  interlaced?: boolean;
  /** Stored as RGB, as some screen recorders do. */
  rgb?: boolean;
}

export interface AudioStreamInfo { codec: string; channels: number; sampleRate: number; bitsPerSecond?: number }

export interface MediaInfo {
  bytes: number;
  duration?: number;
  video?: VideoStreamInfo;
  /** The first sound track. */
  audio?: AudioStreamInfo;
  /** Sound tracks in the file. Video keeps all of them; a sound format takes the first. */
  audioTracks: number;
  /** Sound tracks nothing here can read, such as spatial sound from an iPhone. Exports go without them. */
  soundLeftOut?: number;
  /** Codec of a picture nothing here can read. `video` is then left out, so the file can only become sound. */
  pictureLeftOut?: string;
  /** Text subtitle tracks. */
  subtitles: number;
  hasCover: boolean;
  title?: string;
  artist?: string;
}

export type VideoCodec = 'h264' | 'h265' | 'av1' | 'vp9';
export type EncodeSpeed = 'faster' | 'balanced' | 'smaller';

/** Changes that belong to one sound, or to the sound of one video. */
export interface SoundEdit {
  /** Volume change in dB. */
  gain?: number;
  /** Seconds. */
  fadeIn?: number;
  fadeOut?: number;
}

export interface AudioSettings {
  /** kbps. Left out, `quality` decides. */
  kilobitsPerSecond?: number;
  sampleRate?: number;
  channels?: 1 | 2;
  /** EBU R128 loudness, -16 LUFS. */
  evenLoudness?: boolean;
}

/** Every export aims at a quality, a size or a data rate. Quality is 1 to 100; see `LOOKS_THE_SAME`. */
export type Target =
  | { by: 'quality'; quality: number }
  | { by: 'size'; bytes: number }
  | { by: 'rate'; kilobitsPerSecond: number };

export interface VideoExport {
  kind: 'video';
  format: VideoFormat;
  target: Target;
  trim: Trim;
  framing: Framing;
  /** 0.25 to 4. Pitch is kept. */
  speed?: number;
  /** Lines of the result, for example 1080 for 1080p: the shorter side, so upright video keeps its detail too. Never enlarges. */
  resolution?: number;
  framesPerSecond?: number;
  codec?: VideoCodec;
  encodeSpeed?: EncodeSpeed;
  /** `standard` turns HDR into ordinary colour; `keep` leaves it. */
  colour?: 'standard' | 'keep';
  keepSubtitles?: boolean;
  /** Date, camera and place. Removed unless true. */
  keepDetails?: boolean;
  /** Only for measuring: what is kept is going to be encoded in several pieces, so its picture is never copied. */
  apart?: boolean;
  audio: AudioSettings;
  sound: SoundEdit;
}

export interface AudioExport {
  kind: 'audio';
  format: AudioFormat;
  target: Target;
  trim: Trim;
  speed?: number;
  audio: AudioSettings;
  sound: SoundEdit;
  title?: string;
  artist?: string;
  keepCover?: boolean;
}

export interface ImageExport {
  kind: 'image';
  format: ImageFormat;
  target: Exclude<Target, { by: 'rate' }>;
  framing: Framing;
  /** Longest side of the result. Never enlarges past the source unless `enlarge` is on. */
  longestSide?: number;
  enlarge?: boolean;
  /** -100 to 100. */
  light?: number;
  contrast?: number;
  saturation?: number;
  profile?: 'srgb' | 'p3' | 'keep';
  /** What shows through clear areas when the format has no transparency. */
  background?: 'white' | 'black';
  keepCamera?: boolean;
  keepPlace?: boolean;
  keepCopyright?: boolean;
}

export type MediaExport = VideoExport | AudioExport;

/**
 * What a short trial encode measured. `level` is the encoder's own scale (CRF or a quality number);
 * `score` is VMAF, 0 to 100, when the FFmpeg in use can measure it.
 */
export interface CurvePoint { level: number; bitsPerSecond: number; score?: number }

/** Size against quality for one source, codec and picture size. Lets a slider answer without encoding again. */
export interface QualityCurve {
  encoder: string;
  /** Best quality first. */
  points: CurvePoint[];
  /** False when the figures come from a rule of thumb instead of trial encodes. */
  measured: boolean;
  /** The source is already about as small as this quality allows. */
  alreadySmall?: boolean;
}
