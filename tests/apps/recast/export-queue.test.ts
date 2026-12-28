import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaToolError } from '@lumacast/media-tools';
import { writeZip } from '../../../apps/recast/main/archive';
import { runExport, type Job, type WorkContext } from '../../../apps/recast/main/export-queue';
import { roomFor } from '../../../apps/recast/main/jobs';
import type { OpenFile } from '../../../apps/recast/main/open-files';
import type { ExportEvent, FileInfo, PictureChoices, VideoChoices } from '../../../apps/recast/shared/api';

let root: string;
let folder: string;
let events: ExportEvent[];
let stop: AbortController;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'recast-export-'));
  folder = path.join(root, 'Saved');
  await mkdir(folder);
  events = [];
  stop = new AbortController();
});
afterEach(async () => { await chmod(folder, 0o755).catch(() => undefined); await rm(root, { recursive: true, force: true }); });

async function open(name: string, content = name): Promise<OpenFile> {
  const file = path.join(root, name);
  await writeFile(file, content);
  const { size, mtimeMs } = await stat(file);
  return { id: name, path: file, modified: mtimeMs, closed: new AbortController(), info: { id: name, name, bytes: size, extension: 'txt', kind: 'other', playable: false } };
}
function write(bytes: number | ((context: WorkContext) => number), stem = 'result'): Job['work'] {
  return async (context) => {
    const file = path.join(context.folder, 'output.txt');
    context.onProgress(0.5);
    await writeFile(file, Buffer.alloc(typeof bytes === 'number' ? bytes : bytes(context), 1));
    return [{ file, stem, extension: 'txt' }];
  };
}
const run = (jobs: Job[], totalBytes?: number, now?: () => number) =>
  runExport(jobs, { folder, totalBytes, signal: stop.signal, send: (event) => events.push(event), now });

describe('export queue', () => {
  it('saves without replacing and leaves nothing else behind', async () => {
    await writeFile(path.join(folder, 'result.txt'), 'mine');
    const { summary, paths } = await run([{ files: [await open('a')], weight: 1, work: write(5) }]);
    expect(summary).toEqual({ saved: ['a'], failed: [], left: [], stopped: false, folder: 'Saved' });
    expect(paths).toEqual([path.join(folder, 'result (2).txt')]);
    expect(await readFile(path.join(folder, 'result.txt'), 'utf8')).toBe('mine');
    expect((await readdir(folder)).sort()).toEqual(['result (2).txt', 'result.txt']);
    expect(events.map((event) => event.type)).toEqual(['started', 'progress', 'saved', 'progress']);
    expect(events.at(-1)).toMatchObject({ fraction: 1 });
  });

  it('goes on after a failure and names each reason', async () => {
    const failing = (error: unknown): Job['work'] => () => Promise.reject(error as Error);
    const moved = await open('moved');
    await rm(moved.path);
    const { summary } = await run([
      { files: [await open('full')], weight: 1, work: failing(Object.assign(new Error('write'), { code: 'ENOSPC' })) },
      { files: [await open('slow')], weight: 1, work: failing(new MediaToolError('took-too-long', '')) },
      { files: [await open('small')], weight: 1, work: failing(new MediaToolError('size-unreachable', '')) },
      { files: [moved], weight: 1, work: write(1) },
      { files: [await open('empty')], weight: 1, work: write(0) },
      { files: [await open('odd')], weight: 1, work: failing(new Error(`Could not read ${path.join(root, 'odd')} or /Users/someone/else.txt`)) },
      { files: [await open('good')], weight: 1, work: write(3) },
    ]);
    expect(summary.saved).toEqual(['good']);
    expect(Object.fromEntries(summary.failed.map((entry) => [entry.id, entry.problem]))).toEqual({
      full: 'disk-full', slow: 'took-too-long', small: 'size-unreachable', moved: 'moved', empty: 'empty-result', odd: 'other',
    });
    const { detail } = summary.failed.at(-1)!;
    expect(detail).toContain('odd');
    expect(detail).not.toContain(root);
    expect(detail).not.toContain('/Users/');
  });

  it('notices a source that goes away while it is read', async () => {
    const file = await open('a');
    const { summary } = await run([{ files: [file], weight: 1, work: async () => { await rm(file.path); throw new Error('read'); } }]);
    expect(summary.failed).toEqual([{ id: 'a', problem: 'moved', detail: undefined }]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a folder that cannot be written to', async () => {
    await chmod(folder, 0o555);
    const { summary } = await run([{ files: [await open('a')], weight: 1, work: write(1) }]);
    expect(summary.failed).toMatchObject([{ problem: 'folder' }]);
  });

  it('fails instead of saving anywhere else when the folder is gone', async () => {
    await rm(folder, { recursive: true });
    const { summary } = await run([{ files: [await open('a')], weight: 1, work: write(1) }]);
    expect(summary).toMatchObject({ saved: [], failed: [{ id: 'a', problem: 'folder' }] });
    await expect(stat(folder)).rejects.toThrow();
  });

  it('is not stopped when nothing is left', async () => {
    const jobs = [{ files: [await open('a')], weight: 1, work: write(1) }];
    const { summary } = await runExport(jobs, { folder, signal: stop.signal, send: (event) => { if (event.type === 'saved') stop.abort(); } });
    expect(summary).toMatchObject({ saved: ['a'], left: [], stopped: false });
  });

  it('keeps finished files when stopped', async () => {
    const { summary } = await run([
      { files: [await open('a')], weight: 1, work: write(1, 'a') },
      { files: [await open('b')], weight: 1, work: ({ signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
        stop.abort(new Error('stopped'));
      }) },
      { files: [await open('c')], weight: 1, work: write(1, 'c') },
    ]);
    expect(summary).toMatchObject({ saved: ['a'], failed: [], left: ['b', 'c'], stopped: true });
    expect(await readdir(folder)).toEqual(['a.txt']);
  });

  describe('several at once', () => {
    /** Writes when it is let go, and says how many were busy together. */
    let busy: string[];
    let most: number;
    let letGo: Map<string, () => void>;
    beforeEach(() => { busy = []; most = 0; letGo = new Map(); });
    const held = (id: string, stem = id): Job['work'] => async (context) => {
      busy.push(id);
      most = Math.max(most, busy.length);
      await new Promise<void>((resolve, reject) => {
        letGo.set(id, resolve);
        context.signal.addEventListener('abort', () => reject(context.signal.reason as Error));
      });
      busy.splice(busy.indexOf(id), 1);
      return write(1, stem)(context);
    };
    const until = (check: () => boolean) => vi.waitFor(() => { expect(check()).toBe(true); });

    it('runs as many as there is room for and reports them in the order they were given', async () => {
      const jobs = await Promise.all(['a', 'b', 'c', 'd'].map(async (id): Promise<Job> => ({ files: [await open(id)], weight: 1, room: 1 / 3, work: held(id) })));
      const done = run(jobs);
      await until(() => busy.length === 3);
      letGo.get('c')!();
      await until(() => busy.includes('d'));
      for (const id of ['d', 'b', 'a']) letGo.get(id)!();
      const { summary, paths } = await done;
      expect(most).toBe(3);
      expect(summary).toMatchObject({ saved: ['a', 'b', 'c', 'd'], failed: [], left: [] });
      expect(paths.map((file) => path.basename(file))).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
      expect((await readdir(folder)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
      const fractions = events.flatMap((event) => event.type === 'progress' ? event.fraction : []);
      expect(fractions).toEqual([...fractions].sort((one, other) => one - other));
      expect(fractions.at(-1)).toBe(1);
    });

    it('keeps a large file, and any file of a typed size, to itself', async () => {
      const jobs = async (rooms: number[]) => Promise.all(rooms.map(async (room, index): Promise<Job> => ({
        files: [await open(`${index}`)], weight: 1, room,
        work: async (context) => { busy.push('x'); most = Math.max(most, busy.length); await new Promise((resolve) => setTimeout(resolve, 5)); busy.pop(); return write(1)(context); },
      })));
      await run(await jobs([0.3, 1, 0.3]));
      expect(most).toBe(1);
      await run(await jobs([0.3, 0.3, 0.3]), 1000);
      expect(most).toBe(1);
    });

    it('gives the first of two files with one name the plain name', async () => {
      const jobs: Job[] = [
        { files: [await open('Beach.png')], weight: 1, room: 0.3, work: held('first', 'Beach') },
        { files: [await open('beach (2).gif')], weight: 1, room: 0.3, work: held('second', 'Beach') },
      ];
      const done = run(jobs);
      await until(() => letGo.has('first'));
      expect(busy).toEqual(['first']);
      letGo.get('first')!();
      await until(() => letGo.has('second'));
      letGo.get('second')!();
      expect((await done).paths.map((file) => path.basename(file))).toEqual(['Beach.txt', 'Beach (2).txt']);
    });

    it('stops all of them, and leaves nothing of the ones that were not finished', async () => {
      const jobs = await Promise.all(['a', 'b', 'c', 'd', 'e'].map(async (id): Promise<Job> => ({ files: [await open(id)], weight: 1, room: 1 / 3, work: held(id) })));
      const done = run(jobs);
      await until(() => busy.length === 3);
      letGo.get('b')!();
      await until(() => busy.includes('d'));
      stop.abort(new Error('stopped'));
      const { summary } = await done;
      expect(summary).toMatchObject({ saved: ['b'], failed: [], left: ['a', 'c', 'd', 'e'], stopped: true });
      expect(await readdir(folder)).toEqual(['b.txt']);
    });

    it('fails every file by itself', async () => {
      const failing: Job['work'] = () => Promise.reject(new MediaToolError('took-too-long', ''));
      const { summary } = await run(await Promise.all(['a', 'b', 'c'].map(async (id): Promise<Job> => ({ files: [await open(id)], weight: 1, room: 1 / 3, work: id === 'b' ? failing : write(1, id) }))));
      expect(summary).toMatchObject({ saved: ['a', 'c'], failed: [{ id: 'b', problem: 'took-too-long' }] });
      expect((await readdir(folder)).sort()).toEqual(['a.txt', 'c.txt']);
    });
  });

  it('shares a typed size and passes on what a file did not use', async () => {
    const shares: number[] = [];
    const using = (part: number) => write(({ bytes }) => { shares.push(bytes!); return Math.floor(bytes! * part); });
    await run([
      { files: [await open('a')], weight: 1, sizeWeight: 1, work: using(0.5) },
      { files: [await open('b')], weight: 1, sizeWeight: 1, work: using(1) },
      { files: [await open('c')], weight: 1, sizeWeight: 2, work: using(1) },
    ], 4000);
    expect(shares[0]).toBe(1000);
    expect(shares[1]).toBeCloseTo(3500 / 3, -1);
    expect(500 + shares[1]! + shares[2]!).toBeLessThanOrEqual(4000);
    expect(500 + shares[1]! + shares[2]!).toBeGreaterThan(3990);
  });

  it('gives a file with more sound tracks more of a typed size', async () => {
    const shares: number[] = [];
    const work = write(({ bytes }) => { shares.push(bytes!); return bytes!; });
    await run([
      { files: [await open('a')], weight: 1, sizeWeight: 1, soundBytes: 300, work },
      { files: [await open('b')], weight: 1, sizeWeight: 1, soundBytes: 100, work },
    ], 2000);
    expect(shares).toEqual([1100, 900]);
  });

  it('counts down steadily', async () => {
    let time = 0;
    const work = (seconds: number): Job['work'] => async (context) => {
      for (let step = 1; step <= 20; step++) { time += seconds * 50; context.onProgress(step / 20); }
      return write(1)(context);
    };
    // The second file is twice as slow as its weight says.
    await run([{ files: [await open('a')], weight: 10, work: work(10) }, { files: [await open('b')], weight: 10, work: work(20) }], undefined, () => time);
    const reports = events.filter((event) => event.type === 'progress');
    expect(reports[0]!.secondsLeft).toBeUndefined();
    const known = reports.map((report) => report.secondsLeft).filter((left) => left !== undefined);
    expect(known.at(-1)).toBe(0);
    for (const [index, left] of known.slice(1, -1).entries()) expect(Math.abs(left - known[index]!)).toBeLessThanOrEqual(3);
    for (const [index, report] of reports.slice(1).entries()) expect(report.fraction).toBeGreaterThanOrEqual(reports[index]!.fraction);
  });
});

describe('room for a file', () => {
  const picture: PictureChoices = { kind: 'picture', format: 'jpg', quality: 80, profile: 'srgb', background: 'white', keepCamera: false, keepPlace: false, keepCopyright: false };
  const info = (width: number, height: number): FileInfo => ({ id: 'a', name: 'a', bytes: 1, extension: 'png', kind: 'picture', playable: false, width, height });

  it('goes by the pixels of a large picture, before or after it is made larger', () => {
    expect(roomFor(info(10_000, 10_000), {}, picture)).toBe(1);
    expect(roomFor(info(10_000, 6000), {}, picture)).toBeCloseTo(0.6);
    expect(roomFor(info(100, 100), {}, picture)).toBeLessThanOrEqual(1);
    expect(roomFor(info(100, 60), {}, { ...picture, longestSide: 10_000 })).toBeCloseTo(0.6);
    expect(roomFor(info(10_000, 6000), { crop: { x: 0, y: 0, width: 10, height: 10 } }, picture)).toBeCloseTo(0.6);
  });

  it('gives a video all of it, and its sound alone a part', () => {
    const video: VideoChoices = { kind: 'video', format: 'mp4', quality: 70, codec: 'h264', encodeSpeed: 'faster', evenLoudness: false, colour: 'standard', keepSubtitles: true, keepDetails: false };
    expect(roomFor(info(640, 360), {}, video)).toBe(1);
    expect(roomFor(info(640, 360), {}, { ...video, format: 'mp3' })).toBe(1 / Math.min(4, availableParallelism()));
  });
});

describe('ZIP', () => {
  it('packs every file once and tells apart equal names', async () => {
    const files = [await open('a.txt', 'one'), await open('b.txt', 'two')];
    files[1]!.info.name = 'A.txt';
    const { summary } = await run([{ files, weight: 1, work: writeZip }]);
    expect(summary.saved).toEqual(['a.txt', 'b.txt']);
    expect(await readdir(folder)).toEqual(['Recast archive.zip']);
    const zip = (await readFile(path.join(folder, 'Recast archive.zip'))).toString('latin1');
    expect(zip).toContain('A (2).txt');
    const saved = events.filter((event) => event.type === 'saved');
    expect(saved.map((event) => event.files)).toEqual([1, 0]);
  });

  it('is named after a single file and leaves out one that moved', async () => {
    const files = [await open('photo.txt'), await open('gone.txt')];
    await rm(files[1]!.path);
    const { summary } = await run([{ files, weight: 1, work: writeZip }]);
    expect(summary).toMatchObject({ saved: ['photo.txt'], failed: [{ id: 'gone.txt', problem: 'moved' }] });
    expect(await readdir(folder)).toEqual(['photo.zip']);
  });
});
