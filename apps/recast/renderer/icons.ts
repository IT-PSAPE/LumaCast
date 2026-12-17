import { ArrowsLeftRight, ArrowsInSimple, Crop, File, FileArchive, FileCsv, FilePdf, FilmStrip, Image, MusicNotes } from '@phosphor-icons/react';
import type { Category, Mode } from '../shared/formats';

export const modes = {
  convert: { icon: ArrowsLeftRight, label: 'Convert', title: 'Convert files', description: 'Change the format of your images, media, PDFs, and data.' },
  compress: { icon: ArrowsInSimple, label: 'Compress', title: 'Compress files', description: 'Tune the quality and size of images, media, and PDFs.' },
  edit: { icon: Crop, label: 'Edit', title: 'Edit files', description: 'Crop, resize, or rotate images, trim media, and extract PDF pages.' },
  archive: { icon: FileArchive, label: 'Archive', title: 'Create an archive', description: 'Bundle files into one ZIP, or create a separate GZIP for each.' },
} satisfies Record<Mode, { icon: typeof File; label: string; title: string; description: string }>;

export const categoryIcons = {
  image: Image, video: FilmStrip, audio: MusicNotes, pdf: FilePdf, data: FileCsv, archive: FileArchive,
} satisfies Record<Category, typeof File>;
