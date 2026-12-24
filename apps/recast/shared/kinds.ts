import { audioFormats, imageFormats, videoFormats, type MediaFormat } from '@lumacast/media-model';

export type Kind = 'picture' | 'video' | 'sound' | 'pdf' | 'data' | 'other';
export const pdfFormats = ['pdf', 'png', 'txt'] as const;
export const dataFormats = ['csv', 'tsv', 'json'] as const;
export const archiveFormats = ['zip', 'gz'] as const;
export type PdfFormat = (typeof pdfFormats)[number];
export type DataFormat = (typeof dataFormats)[number];
export type ArchiveFormat = (typeof archiveFormats)[number];
export type Format = MediaFormat | PdfFormat | DataFormat | ArchiveFormat;

export const inputs: Record<Exclude<Kind, 'other'>, readonly string[]> = {
  picture: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tif', 'tiff', 'gif', 'svg'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mpeg', 'mpg', 'ts', 'mts', 'm2ts', 'flv', 'wmv', '3gp', 'mxf', 'ogv'],
  sound: ['mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg', 'opus', 'aiff', 'aif', 'alac', 'wma', 'ape', 'caf', 'ac3', 'amr', 'wv', 'tta'],
  pdf: ['pdf'],
  data: ['csv', 'tsv', 'json'],
};

export const outputs = { picture: imageFormats, video: [...videoFormats, ...audioFormats], sound: audioFormats, pdf: pdfFormats, data: dataFormats, archive: archiveFormats } as const;

export function kindFor(extension: string): Kind {
  return (Object.keys(inputs) as (keyof typeof inputs)[]).find((kind) => inputs[kind].includes(extension)) ?? 'other';
}
