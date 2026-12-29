import { coverBytes, inspectImage, PictureError, readTracks } from '@lumacast/media-tools';
import type { DataFormat } from '../shared/kinds';
import { readTable } from './data';
import type { Inspect, OpenFile } from './open-files';
import { inspectPdf, type PdfReader } from './pages';
import { isPlayable } from './playable';
import { errorCode, FileError } from './problems';
import type { Toolbox } from './tools';

/** Reads what the window shows about a file. Throws a FileError when it cannot be used. */
export function createInspector(tools: Toolbox, pdfs: PdfReader): Inspect {
  return async (file) => {
    const { signal } = file.closed;
    switch (file.info.kind) {
      case 'picture': return { info: await inspectPicture(file) };
      case 'pdf': return { info: await pdfs.use(file.path, inspectPdf, signal) };
      case 'data': {
        const table = await readTable(file.path, file.info.extension as DataFormat, signal);
        return { info: { rows: table.rows.length, columns: table.columns.length } };
      }
      case 'video':
      case 'sound': return inspectMedia(file, tools);
      case 'other': return { info: {} };
    }
  };
}

async function inspectPicture(file: OpenFile) {
  try {
    const { width, height, detail, pages } = await inspectImage(file.path);
    return { width, height, detail, pages: detail === 'first-page' ? pages : undefined };
  } catch (error) {
    if (!(error instanceof PictureError)) throw error;
    throw new FileError({ code: error.code === 'too-large' ? 'picture-too-large' : 'damaged-picture' });
  }
}

async function inspectMedia(file: OpenFile, tools: Toolbox) {
  await tools.ready;
  if (!tools.media) throw new FileError({ code: 'needs-ffmpeg' });
  const tracks = await readTracks(tools.media, file.path, file.closed.signal).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') throw error;
    throw new FileError({ code: 'nothing-to-play' });
  });
  const { info: media } = tracks;
  const { video, audio, audioTracks, soundLeftOut, pictureLeftOut, duration, subtitles, hasCover, title, artist } = media;
  if (!audio && (!video || file.info.kind === 'sound')) throw new FileError({ code: 'nothing-to-play' });
  const kind = video && file.info.kind === 'video' ? 'video' as const : 'sound' as const;
  return {
    tracks,
    info: {
      kind, duration, hasAudio: !!audio, audio, audioTracks, soundLeftOut, pictureLeftOut: file.info.kind === 'video' && !!pictureLeftOut || undefined, hasSubtitles: subtitles > 0, hasCover,
      coverBytes: hasCover ? await coverBytes(tools.media, file.path, tracks, file.closed.signal) : undefined, title, artist,
      ...(kind === 'video' ? { width: video!.width, height: video!.height, hdr: video!.hdr, framesPerSecond: video!.framesPerSecond } : {}),
      playable: isPlayable(file.info.extension, kind === 'video' ? media : { ...media, video: undefined }),
    },
  };
}
