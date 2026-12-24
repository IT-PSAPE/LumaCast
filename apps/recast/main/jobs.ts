import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isVideoFormat, type QualityCurve, type VideoExport } from '@lumacast/media-model';
import { convertImage, convertMedia, PictureError, safeName, type PictureProblem } from '@lumacast/media-tools';
import type { Choices, DataChoices, ExportProblem, ExportRequest, FileEdit, PdfChoices, PictureChoices, SoundChoices, VideoChoices } from '../shared/api';
import type { DataFormat } from '../shared/kinds';
import { writeGzip, writeZip } from './archive';
import { readTable, writeTable } from './data';
import type { Job, Produced, WorkContext } from './export-queue';
import type { OpenFile } from './open-files';
import { keptPages, writePagePictures, writePdf, writePdfText, type PdfReader } from './pages';
import { ExportError } from './problems';
import { imageExport, mediaExport, sizeWeight, soundBytes } from './settings';
import type { Toolbox } from './tools';

export interface JobTools {
  tools: Toolbox;
  pdfs: PdfReader;
  /** What the window already measured for these settings. */
  knownCurve: (file: OpenFile, settings: VideoExport, signal: AbortSignal) => Promise<QualityCurve | undefined>;
}

/** One job for each file, or one for a whole ZIP. */
export function planJobs({ files, choices }: ExportRequest, find: (id: string) => OpenFile, tools: JobTools): Job[] {
  if (choices.kind === 'archive') {
    const open = files.map(({ id }) => find(id));
    return choices.format === 'zip' ? [{ files: open, weight: 1, work: writeZip }]
      : open.map((file) => ({ files: [file], weight: file.info.bytes || 1, work: writeGzip }));
  }
  return files.map(({ id, edit }) => {
    const file = find(id);
    return {
      files: [file], weight: expectedWork(file, edit, choices), sizeWeight: sizeWeight(file.info, edit), soundBytes: soundBytes(file, edit, choices),
      work: (context) => convert(file, edit, choices, tools, context),
    };
  });
}

function expectedWork(file: OpenFile, edit: FileEdit, choices: Choices): number {
  const { width = 1, height = 1, bytes } = file.info;
  switch (choices.kind) {
    case 'video': return sizeWeight(file.info, edit) * (isVideoFormat(choices.format) ? Math.max(1, width * height / 100_000) : 1);
    case 'picture':
    case 'sound': return sizeWeight(file.info, edit);
    default: return bytes || 1;
  }
}

async function convert(file: OpenFile, edit: FileEdit, choices: Choices, tools: JobTools, context: WorkContext): Promise<Produced[]> {
  const problem = file.info.problem?.code;
  if (problem) throw new ExportError(problem === 'needs-ffmpeg' || problem === 'moved' ? problem : 'other');
  const stem = safeName(path.parse(file.info.name).name);
  const destination = path.join(context.folder, `output.${choices.format}`);
  const single = [{ file: destination, stem, extension: choices.format }];
  switch (choices.kind) {
    case 'video':
    case 'sound':
      await convertPlayable(file, edit, choices, destination, tools, context);
      return single;
    case 'picture':
      await convertPicture(file, edit, choices, destination, context);
      return single;
    case 'data':
      await convertTable(file, edit, choices, destination, context.signal);
      return single;
    case 'pdf': return convertPdf(file, edit, choices, destination, stem, tools, context);
    case 'archive': throw new Error('Archives have their own work.');
  }
}

async function convertPlayable(
  file: OpenFile, edit: FileEdit, choices: VideoChoices | SoundChoices, destination: string,
  { tools, knownCurve }: JobTools, { bytes, signal, onProgress }: WorkContext,
) {
  if (!tools.media || !file.media) throw new ExportError('needs-ffmpeg');
  const settings = mediaExport(edit, choices, bytes);
  if (settings.kind === 'audio' && !file.media.audio) throw new ExportError('empty-result');
  const curve = settings.kind === 'video' ? await knownCurve(file, settings, signal) : undefined;
  await convertMedia(tools.media, file.path, destination, file.media, settings, { curve, signal, onProgress });
}

const pictureProblems: Record<PictureProblem, ExportProblem> = {
  damaged: 'other', 'too-large': 'other', 'enlarged-too-far': 'other',
  'result-too-large': 'too-large-for-format', 'size-unreachable': 'size-unreachable',
};

async function convertPicture(file: OpenFile, edit: FileEdit, choices: PictureChoices, destination: string, { bytes, bytesLeft, signal }: WorkContext) {
  try { await convertImage(file.path, destination, imageExport(edit, choices, bytes), signal); }
  catch (error) {
    if (!(error instanceof PictureError)) throw error;
    // Over its own part, but the files after it can still make up for that.
    const smallest = error.code === 'size-unreachable' ? error.smallestBytes : undefined;
    if (smallest === undefined || bytesLeft === undefined || smallest > bytesLeft) {
      throw new ExportError(pictureProblems[error.code], error.message, { cause: error });
    }
    await convertImage(file.path, destination, imageExport(edit, choices, smallest), signal);
  }
}

async function convertTable(file: OpenFile, edit: FileEdit, { format }: DataChoices, destination: string, signal: AbortSignal) {
  if (file.info.columns !== undefined && edit.columnsOut?.length === file.info.columns) throw new ExportError('empty-result');
  const input = file.info.extension as DataFormat;
  await writeFile(destination, writeTable(await readTable(file.path, input, signal), input, format, edit), { signal });
}

async function convertPdf(
  file: OpenFile, edit: FileEdit, { format, size }: PdfChoices, destination: string, stem: string,
  { tools, pdfs }: JobTools, { folder, signal, onProgress }: WorkContext,
): Promise<Produced[]> {
  const pages = file.info.pages ?? 0;
  const kept = keptPages(pages, edit.pagesOut);
  const work = { signal, onProgress };
  if (format === 'pdf') {
    return [{ file: await writePdf(tools.ghostscript, file.path, folder, pages, kept, size, work), stem, extension: 'pdf' }];
  }
  if (format === 'txt') {
    await pdfs.use(file.path, (document) => writePdfText(document, destination, kept, work), signal);
    return [{ file: destination, stem, extension: 'txt' }];
  }
  const pictures = await pdfs.use(file.path, (document) => writePagePictures(document, folder, kept, work), signal);
  return pictures.map(({ file: picture, page }) => ({ file: picture, stem: `${stem}-page-${page}`, extension: 'png' }));
}
