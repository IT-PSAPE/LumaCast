export const categories = {
  image: { label: 'Images', inputs: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tif', 'tiff', 'gif', 'svg'] },
  video: { label: 'Video', inputs: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mpeg', 'mpg', 'ts', 'm2ts', 'flv', 'wmv', '3gp', 'mxf', 'ogv'] },
  audio: { label: 'Audio', inputs: ['mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg', 'opus', 'aiff', 'aif', 'alac', 'wma', 'ape', 'caf', 'ac3', 'amr', 'wv', 'tta'] },
  pdf: { label: 'PDF documents', inputs: ['pdf'] },
  data: { label: 'Data files', inputs: ['csv', 'tsv', 'json'] },
  archive: { label: 'Any file', inputs: [] },
} as const;

export type Category = keyof typeof categories;
export type Mode = 'convert' | 'compress' | 'edit' | 'archive';
export type Tool = 'media' | 'ghostscript';
export type Tools = Record<Tool, boolean>;

export const formats = {
  jpg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF', tiff: 'TIFF',
  mp4: 'MP4', webm: 'WebM', mov: 'MOV', mkv: 'MKV',
  mp3: 'MP3', wav: 'WAV', m4a: 'M4A', flac: 'FLAC', ogg: 'OGG', opus: 'Opus', aiff: 'AIFF',
  pdf: 'PDF', txt: 'Text', json: 'JSON', csv: 'CSV', tsv: 'TSV',
  zip: 'ZIP', gz: 'GZIP',
} as const;

export type Format = keyof typeof formats;

const imageFormats = ['jpg', 'png', 'webp', 'avif', 'tiff'] as const;
const videoFormats = ['mp4', 'webm', 'mov', 'mkv'] as const;
const audioFormats = ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'opus', 'aiff'] as const;
const compressedImages = ['webp', 'jpg', 'avif', 'png'] as const;
const compressedAudio = ['mp3', 'm4a', 'opus', 'ogg', 'flac'] as const;

export function categoryFor(extension: string): Category {
  return (Object.keys(categories) as Category[]).find((key) =>
    (categories[key].inputs as readonly string[]).includes(extension)) ?? 'archive';
}

export function toolFor(category: Category, mode: Mode): Tool | undefined {
  if (mode === 'archive') return undefined;
  if (category === 'audio' || category === 'video') return 'media';
  if (category === 'pdf' && mode !== 'convert') return 'ghostscript';
  return undefined;
}

export function outputFormats(category: Category, mode: Mode): readonly Format[] {
  if (mode === 'archive') return ['zip', 'gz'];
  if (category === 'image') return mode === 'compress' ? compressedImages : imageFormats;
  if (category === 'video') return mode === 'convert' ? [...videoFormats, ...audioFormats] : videoFormats;
  if (category === 'audio') return mode === 'compress' ? compressedAudio : audioFormats;
  if (category === 'pdf') return mode === 'convert' ? ['png', 'txt'] : ['pdf'];
  if (category === 'data' && mode === 'convert') return ['json', 'csv', 'tsv'];
  return [];
}

export function defaultFormat(category: Category, mode: Mode, extension: string): Format | undefined {
  const choices = outputFormats(category, mode);
  if (mode === 'compress') return choices[0];
  const same = extension === 'jpeg' ? 'jpg' : extension === 'tif' ? 'tiff' : extension === 'aif' ? 'aiff' : extension;
  if (mode === 'convert') return choices.find((choice) => choice !== same);
  return choices.find((choice) => choice === same) ?? choices[0];
}
