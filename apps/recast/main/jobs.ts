import { writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { isVideoFormat, outputSize, type QualityCurve, type VideoExport } from '@lumacast/media-model';
import { convertImage, convertMedia, measureVideo, PictureError, safeName, type PictureProblem } from '@lumacast/media-tools';
import sharp from 'sharp';
import type { Choices, DataChoices, ExportProblem, ExportRequest, FileEdit, FileInfo, PdfChoices, PictureChoices, SoundChoices, VideoChoices } from '../shared/api';
import type { DataFormat } from '../shared/kinds';
import { secondsOfEdit, separateParts } from '../shared/parts';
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
      : open.map((file) => ({ files: [file], weight: file.info.bytes || 1, room: 1 / together, work: writeGzip }));
  }
  return files.map(({ id, edit }) => {
    const file = find(id);
    return {
      files: [file], weight: expectedWork(file, edit, choices), sizeWeight: sizeWeight(file.info, edit), soundBytes: soundBytes(file, edit, choices),
      room: roomFor(file.info, edit, choices),
      work: (context) => convert(file, edit, choices, tools, context),
    };
  });
}

const cores = availableParallelism();
/** sharp and zlib work on the four threads Node has for files too, so one of those stays free. */
const together = Math.min(3, cores);
/** FFmpeg makes a sound on about one core. */
const soundsTogether = Math.min(4, cores);
/** Of all pictures being made at once: as many as the largest one Recast opens. */
const mostPixels = 100_000_000;

/** How much of the computer one file keeps busy. Pictures and sound are made on one core each; video takes them all. */
export function roomFor({ width = 1, height = 1 }: FileInfo, { crop, rotation }: FileEdit, choices: Choices): number {
  if (choices.kind === 'picture') {
    // The one picture format that spreads over the cores by itself, except on Linux, where sharp keeps to one thread.
    if (choices.format === 'avif' && sharp.concurrency() > 1) return 1;
    const result = outputSize({ width, height }, { crop, rotation });
    const enlarged = choices.longestSide === undefined ? 1 : Math.max(1, choices.longestSide / Math.max(result.width, result.height));
    return Math.min(1, Math.max(1 / together, width * height / mostPixels, result.width * result.height * enlarged ** 2 / mostPixels));
  }
  return choices.kind === 'sound' || (choices.kind === 'video' && !isVideoFormat(choices.format)) ? 1 / soundsTogether : 1;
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
    case 'sound': return convertPlayable(file, edit, choices, stem, tools, context);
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
  file: OpenFile, edit: FileEdit, choices: VideoChoices | SoundChoices, stem: string,
  { tools, knownCurve }: JobTools, { folder, bytes, signal, onProgress }: WorkContext,
): Promise<Produced[]> {
  const { media: engine } = tools;
  const { tracks } = file;
  if (!engine || !tracks) throw new ExportError('needs-ffmpeg');
  const { info: media } = tracks;
  const settings = mediaExport(edit, choices, bytes);
  if (settings.kind === 'audio' && !media.audio) throw new ExportError('empty-result');
  let curve = settings.kind === 'video' ? await knownCurve(file, settings, signal) : undefined;
  const extension = choices.format;
  const parts = separateParts(edit, media.duration ?? 0);
  if (!parts.length) {
    const destination = path.join(folder, `output.${extension}`);
    await convertMedia(engine, file.path, destination, media, settings, { curve, tracks, signal, onProgress });
    return [{ file: destination, stem, extension }];
  }
  // Measured once over all of them, so the parts look alike and nobody waits for it again at each.
  const measuring = settings.kind === 'video' && !curve && settings.target.by !== 'rate' ? 0.1 : 0;
  if (measuring && settings.kind === 'video') curve = await measureVideo(engine, file.path, media, settings, { signal, onProgress: (fraction) => onProgress?.(fraction * measuring) });
  const all = secondsOfEdit(edit, media.duration!);
  const made: Produced[] = [];
  let before = 0;
  for (const [index, part] of parts.entries()) {
    const share = secondsOfEdit({ ...part, speed: edit.speed }, media.duration!) / all;
    const destination = path.join(folder, `output-${index + 1}.${extension}`);
    const own = mediaExport({ ...edit, ...part, cuts: undefined }, choices, bytes === undefined ? undefined : Math.floor(bytes * share));
    const reached = before;
    await convertMedia(engine, file.path, destination, media, own, {
      curve, tracks, signal, onProgress: (fraction) => onProgress?.(measuring + (1 - measuring) * (reached + share * fraction)),
    });
    before += share;
    made.push({ file: destination, stem: `${stem}-part-${index + 1}`, extension });
  }
  return made;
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
    await tools.ready;
    signal.throwIfAborted();
    return [{ file: await writePdf(tools.ghostscript, file.path, folder, pages, kept, size, work), stem, extension: 'pdf' }];
  }
  if (format === 'txt') {
    await pdfs.use(file.path, (document) => writePdfText(document, destination, kept, work), signal);
    return [{ file: destination, stem, extension: 'txt' }];
  }
  const pictures = await pdfs.use(file.path, (document) => writePagePictures(document, folder, kept, work), signal);
  return pictures.map(({ file: picture, page }) => ({ file: picture, stem: `${stem}-page-${page}`, extension: 'png' }));
}
