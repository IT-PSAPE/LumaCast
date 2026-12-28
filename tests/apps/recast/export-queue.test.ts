import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MediaToolError } from '@lumacast/media-tools';
import { writeZip } from '../../../apps/recast/main/archive';
import { runExport, type Job, type WorkContext } from '../../../apps/recast/main/export-queue';
import type { OpenFile } from '../../../apps/recast/main/open-files';
import type { ExportEvent } from '../../../apps/recast/shared/api';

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

async function open(name: string, content: string | Buffer = name): Promise<OpenFile> {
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

  it('stores what is packed already as it is, and packs the rest', async () => {
    const noise = randomBytes(2 * 1024 * 1024);
    const indexed = Buffer.concat([Buffer.alloc(100_000, 'index '), noise]);
    const files = [await open('text.txt', 'word '.repeat(600_000)), await open('video.mp4', noise), await open('indexed.mov', indexed), await open('half.bin', Buffer.concat([noise, Buffer.alloc(noise.length)]))];
    const { summary, paths } = await run([{ files, weight: 1, work: writeZip }]);
    expect(summary.failed).toEqual([]);
    const zip = await readFile(paths[0]!);
    const methods: Record<string, number> = {};
    for (let at = zip.indexOf('PK\u0001\u0002'); at >= 0; at = zip.indexOf('PK\u0001\u0002', at + 46)) {
      methods[zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28))] = zip.readUInt16LE(at + 10);
    }
    expect(methods).toEqual({ 'text.txt': 8, 'video.mp4': 0, 'indexed.mov': 0, 'half.bin': 8 });
    expect(zip.includes(indexed)).toBe(true);
  });

  it('is named after a single file and leaves out one that moved', async () => {
    const files = [await open('photo.txt'), await open('gone.txt')];
    await rm(files[1]!.path);
    const { summary } = await run([{ files, weight: 1, work: writeZip }]);
    expect(summary).toMatchObject({ saved: ['photo.txt'], failed: [{ id: 'gone.txt', problem: 'moved' }] });
    expect(await readdir(folder)).toEqual(['photo.zip']);
  });
});
