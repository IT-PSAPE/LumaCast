export const videoFormats = ['mp4', 'mov', 'webm', 'mkv'] as const;
export const audioFormats = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aiff'] as const;
export const imageFormats = ['jpg', 'png', 'webp', 'avif', 'tiff'] as const;

export type VideoFormat = (typeof videoFormats)[number];
export type AudioFormat = (typeof audioFormats)[number];
export type ImageFormat = (typeof imageFormats)[number];
export type MediaFormat = VideoFormat | AudioFormat | ImageFormat;

export const formatNames: Record<MediaFormat, string> = {
  mp4: 'MP4', mov: 'MOV', webm: 'WebM', mkv: 'MKV',
  mp3: 'MP3', m4a: 'M4A', wav: 'WAV', flac: 'FLAC', ogg: 'OGG', opus: 'Opus', aiff: 'AIFF',
  jpg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF', tiff: 'TIFF',
};

const lossless: ReadonlySet<string> = new Set(['wav', 'flac', 'aiff', 'png', 'tiff']);

/** Keeps every detail, so there is no quality to choose. */
export function isLossless(format: string): boolean { return lossless.has(format); }

const withCover = new Set<string>(['mp3', 'm4a', 'flac', 'aiff']);
/** Sound formats that can carry a cover picture. */
export function holdsCover(format: string): boolean { return withCover.has(format); }
export function isVideoFormat(format: string): format is VideoFormat { return (videoFormats as readonly string[]).includes(format); }
export function isAudioFormat(format: string): format is AudioFormat { return (audioFormats as readonly string[]).includes(format); }
export function isImageFormat(format: string): format is ImageFormat { return (imageFormats as readonly string[]).includes(format); }
