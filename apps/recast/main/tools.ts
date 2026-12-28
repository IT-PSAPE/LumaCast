import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { isVideoFormat } from '@lumacast/media-model';
import { availableCodecs, availableFormats, findMediaEngine, type MediaEngine } from '@lumacast/media-tools';
import type { Choices, Tools } from '../shared/api';

export const installPages: Record<'ffmpeg' | 'ghostscript', string> = {
  ffmpeg: 'https://ffmpeg.org/download.html',
  ghostscript: 'https://ghostscript.com/releases/gsdnld.html',
};

async function findGhostscript(): Promise<string | undefined> {
  const names = process.platform === 'win32' ? ['gswin64c.exe', 'gswin32c.exe', 'gs.exe'] : ['gs'];
  const folders = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'] : []),
  ].filter(path.isAbsolute);
  for (const folder of new Set(folders)) {
    for (const name of names) {
      const executable = path.join(folder, name);
      try {
        await access(executable, constants.X_OK);
        return executable;
      } catch { /* Try the next place. */ }
    }
  }
  return undefined;
}

/** The programs Recast uses when they are installed. Read `media` and `ghostscript` each time: `find` replaces them. */
export class Toolbox {
  media?: MediaEngine;
  ghostscript?: string;
  /** Ends once the last search has. Wait for it before saying that something is missing. */
  ready: Promise<void> = Promise.resolve();

  /** A search that starts while another runs has the last word. */
  find(): Promise<void> {
    const before = this.ready;
    this.ready = Promise.all([findMediaEngine(), findGhostscript(), before]).then(([media, ghostscript]) => {
      this.media = media;
      this.ghostscript = ghostscript;
    });
    return this.ready;
  }

  get available(): Tools {
    return {
      ffmpeg: !!this.media, ghostscript: !!this.ghostscript,
      formats: this.media ? [...availableFormats(this.media)] : [], codecs: this.media ? [...availableCodecs(this.media)] : [],
    };
  }

  /**
   * Whether this FFmpeg writes the format and codec, and the two go together. Without FFmpeg the answer
   * is yes: each file then fails by itself with 'needs-ffmpeg', which the window can explain.
   */
  canMake(choices: Choices): boolean {
    if (!this.media || (choices.kind !== 'video' && choices.kind !== 'sound')) return true;
    if (!availableFormats(this.media).includes(choices.format)) return false;
    return choices.kind !== 'video' || !isVideoFormat(choices.format) || availableCodecs(this.media, choices.format).includes(choices.codec);
  }
}
