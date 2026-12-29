import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isVideoFormat, type QualityCurve, type VideoExport } from '@lumacast/media-model';
import { measureImage, measureVideo } from '@lumacast/media-tools';
import type { FileEdit, PdfChoices, PictureChoices, VideoChoices } from '../shared/api';
import type { OpenFile } from './open-files';
import { keptPages, writePdf } from './pages';
import { imageExport, mediaExport } from './settings';
import type { Toolbox } from './tools';
import { Cache, Lane } from './work';

function keyFor(file: OpenFile, settings: unknown): string { return `${file.id}:${JSON.stringify(settings)}`; }

/** The settings that change the picture data. Quality and sound do not move the curve. */
function curveSettings({ format, trim, speed, framing, resolution, framesPerSecond, codec, encodeSpeed, colour, apart }: VideoExport) {
  return { format, trim, speed, framing, resolution, framesPerSecond, codec, encodeSpeed, colour, apart };
}

interface Running { key: string; stop: AbortController; result: Promise<unknown> }

/** Sizes worked out ahead of an export. A newer ask for the same file ends the older one. */
export class Measures {
  private readonly cache = new Cache(4 * 1024 * 1024);
  private readonly running = new Map<string, Running>();
  /** Trial encodes use every core, so one at a time. */
  private readonly videos = new Lane(1);
  private readonly others = new Lane(2);

  constructor(private readonly tools: Toolbox) {}

  forget(id: string) {
    this.running.get(id)?.stop.abort(new Error('The file was removed.'));
    this.running.delete(id);
    this.cache.drop(`${id}:`);
  }

  /** Null when a newer ask took over, the file was removed, or it cannot be measured. */
  private async latest<T>(file: OpenFile, settings: unknown, lane: Lane, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const key = keyFor(file, settings);
    let current = this.running.get(file.id);
    if (current?.key !== key) {
      if (current) {
        current.stop.abort(new Error('Newer settings were chosen.'));
        // Asked for again before it has ended, it must start over.
        this.cache.drop(current.key);
      }
      const stop = new AbortController();
      const result = this.cache.get(key, () => lane.run(() => work(stop.signal), stop.signal), () => key.length + 500);
      current = { key, stop, result };
      this.running.set(file.id, current);
      const done = () => { if (this.running.get(file.id)?.stop === stop) this.running.delete(file.id); };
      result.then(done, done);
    }
    const { stop } = current;
    try { return await current.result as T; }
    catch (error) {
      if (!stop.signal.aborted) console.warn('[recast] a file could not be measured', error instanceof Error ? error.name : '');
      return null;
    }
  }

  async curve(file: OpenFile, edit: FileEdit, choices: VideoChoices): Promise<QualityCurve | null> {
    const engine = this.tools.media;
    const media = file.tracks?.info;
    if (!engine || !media?.video || file.info.problem || !isVideoFormat(choices.format)) return null;
    const settings = mediaExport(edit, choices);
    if (settings.kind !== 'video') return null;
    return this.latest(file, curveSettings(settings), this.videos, (signal) => measureVideo(engine, file.path, media, settings, { signal }));
  }

  /** The curve the window asked for with these settings, so an export need not measure again. */
  async knownCurve(file: OpenFile, settings: VideoExport, signal: AbortSignal): Promise<QualityCurve | undefined> {
    const known = this.cache.peek<QualityCurve>(keyFor(file, curveSettings(settings)));
    if (!known) return undefined;
    return new Promise((resolve, reject) => {
      const stop = () => reject(signal.reason as Error);
      signal.addEventListener('abort', stop, { once: true });
      known.then(resolve, () => resolve(undefined)).finally(() => signal.removeEventListener('abort', stop));
    });
  }

  async picture(file: OpenFile, edit: FileEdit, choices: PictureChoices): Promise<number | null> {
    if (file.info.kind !== 'picture' || file.info.problem) return null;
    const settings = imageExport(edit, choices, choices.totalBytes);
    return this.latest(file, settings, this.others, async (signal) => (await measureImage(file.path, settings, signal)).bytes);
  }

  async pdf(file: OpenFile, edit: FileEdit, { format, size }: PdfChoices): Promise<number | null> {
    if (file.info.kind !== 'pdf' || file.info.problem || format !== 'pdf') return null;
    const pages = file.info.pages ?? 0;
    const kept = keptPages(pages, edit.pagesOut);
    if (kept.length === 0) return null;
    if (size === 'original' && kept.length === pages) return file.info.bytes;
    const { ghostscript } = this.tools;
    if (!ghostscript) return null;
    return this.latest(file, { kept, size }, this.others, async (signal) => {
      const folder = await mkdtemp(path.join(tmpdir(), 'recast-'));
      try { return (await stat(await writePdf(ghostscript, file.path, folder, pages, kept, size, { signal }))).size; }
      finally { await rm(folder, { recursive: true, force: true }); }
    });
  }
}
