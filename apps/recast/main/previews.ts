import { filmStrip, imagePreview, stillFrame, waveform, type MediaEngine } from '@lumacast/media-tools';
import type { Strip, TablePreview, Wave } from '../shared/api';
import type { DataFormat } from '../shared/kinds';
import { previewTable, readTable } from './data';
import type { OpenFile } from './open-files';
import { pagePicture, type PdfReader } from './pages';
import type { Toolbox } from './tools';
import { Cache, Lane } from './work';

const cacheBytes = 192 * 1024 * 1024;
const thumbnailEdge = 320;
const stripHeight = 96;
/** Points kept for a whole file: 20 a second, up to this many. */
const wavePoints = 60_000;

function dataUrl(type: string, bytes: Uint8Array): string {
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}

/** The loudest point in each step, so a short sound never disappears when many points share a pixel. */
export function sliceWave(peaks: ArrayLike<number>, length: number, start: number, end: number, points: number): number[] {
  return Array.from({ length: points }, (_, index) => {
    const from = Math.floor((start + (end - start) * index / points) / length * peaks.length);
    const to = Math.max(from + 1, Math.ceil((start + (end - start) * (index + 1) / points) / length * peaks.length));
    let peak = 0;
    for (let at = from; at < to && at < peaks.length; at++) peak = Math.max(peak, peaks[at]!);
    return peak;
  });
}

/** Pictures, strips and waves for the window. Everything is remembered, and few tools run at once. */
export class Previews {
  private readonly cache = new Cache(cacheBytes);
  /** Apart from the pictures, which would push them out: the sound of a long recording takes many seconds to read. */
  private readonly waveCache = new Cache(32 * 1024 * 1024);
  private readonly waves = new Lane(2);
  // Thumbnails of a large drop must not hold up the file someone is looking at.
  private readonly thumbnails = new Lane(2);
  private readonly details = new Lane(2);

  constructor(private readonly tools: Toolbox, private readonly pdfs: PdfReader) {}

  forget(id: string) {
    this.cache.drop(`${id}:`);
    this.waveCache.drop(`${id}:`);
  }

  private remember<T>(file: OpenFile, what: string, lane: Lane, make: () => Promise<T>, sizeOf: (value: T) => number): Promise<T> {
    return this.cache.get(`${file.id}:${what}`, () => lane.run(make, file.closed.signal), sizeOf);
  }

  private engineFor(file: OpenFile, kind: 'video' | 'sound'): MediaEngine | undefined {
    const fits = kind === 'video' ? file.info.kind === 'video' : file.info.hasAudio;
    return fits && !file.info.problem ? this.tools.media : undefined;
  }

  thumbnail(file: OpenFile): Promise<string | null> {
    if (file.info.kind === 'pdf') return this.page(file, 1, thumbnailEdge, this.thumbnails);
    // The first second is often black.
    const at = file.info.duration ? Math.min(file.info.duration / 10, 60) : 0;
    return this.picture(file, thumbnailEdge, at, this.thumbnails);
  }

  async picture(file: OpenFile, edge: number, at = 0, lane = this.details): Promise<string | null> {
    if (file.info.problem) return null;
    if (file.info.kind === 'picture') {
      return this.remember(file, `picture:${edge}`, lane, async () => {
        const { data, type } = await imagePreview(file.path, edge);
        return dataUrl(type, data);
      }, (text) => text.length);
    }
    const engine = this.engineFor(file, 'video');
    if (!engine) return null;
    return this.remember(file, `still:${edge}:${at}`, lane,
      async () => dataUrl('image/jpeg', await stillFrame(engine, file.path, at, edge, { signal: file.closed.signal, video: file.tracks?.info.video })), (text) => text.length);
  }

  async strip(file: OpenFile, start: number, end: number, count: number): Promise<Strip | null> {
    const engine = this.engineFor(file, 'video');
    if (!engine) return null;
    return this.remember(file, `strip:${start}:${end}:${count}`, this.details, async () => {
      const frames = await filmStrip(engine, file.path, { start, end, count, height: stripHeight },
        { signal: file.closed.signal, video: file.tracks?.info.video });
      return { frames: frames.map((frame) => dataUrl('image/jpeg', frame)) };
    }, ({ frames }) => frames.reduce((sum, frame) => sum + frame.length, 0));
  }

  async wave(file: OpenFile, start: number, end: number, points: number): Promise<Wave | null> {
    const engine = this.engineFor(file, 'sound');
    if (!engine) return null;
    const { signal } = file.closed;
    const read = (from: number, to: number, count: number) => this.waveCache.get(`${file.id}:${from}:${to}:${count}`,
      () => this.waves.run(() => waveform(engine, file.path, { start: from, end: to, points: count }, { signal }), signal), (peaks) => peaks.length * 8);
    const length = file.info.duration;
    if (!length) return { peaks: await read(start, end, points) };
    const whole = Math.min(wavePoints, Math.max(200, Math.ceil(length * 20)));
    if (points / (end - start) > whole / length) return { peaks: await read(start, end, points) };
    return { peaks: sliceWave(await read(0, length, whole), length, start, end, points) };
  }

  async page(file: OpenFile, page: number, edge: number, lane = this.details): Promise<string | null> {
    if (file.info.kind !== 'pdf' || file.info.problem || page > (file.info.pages ?? 0)) return null;
    return this.remember(file, `page:${page}:${edge}`, lane, () => this.pdfs.use(file.path,
      async (document) => dataUrl('image/jpeg', await pagePicture(document, page, edge, 'jpeg')), file.closed.signal), (text) => text.length);
  }

  async table(file: OpenFile): Promise<TablePreview | null> {
    if (file.info.kind !== 'data' || file.info.problem) return null;
    return this.remember(file, 'table', this.details,
      async () => previewTable(await readTable(file.path, file.info.extension as DataFormat, file.closed.signal)),
      ({ rows }) => rows.reduce((sum, row) => sum + row.reduce((length, cell) => length + cell.length * 2, 0), 0));
  }
}
