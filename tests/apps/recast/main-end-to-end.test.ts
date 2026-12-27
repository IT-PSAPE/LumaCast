import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeMedia } from '@lumacast/media-tools';
import { runExport } from '../../../apps/recast/main/export-queue';
import { createInspector } from '../../../apps/recast/main/inspect';
import { planJobs } from '../../../apps/recast/main/jobs';
import { Measures } from '../../../apps/recast/main/measures';
import { OpenFiles } from '../../../apps/recast/main/open-files';
import { PdfReader } from '../../../apps/recast/main/pages';
import { Previews } from '../../../apps/recast/main/previews';
import { Toolbox } from '../../../apps/recast/main/tools';
import { checkExport } from '../../../apps/recast/main/validate';
import type { Choices, FileEdit, FileInfo, PictureChoices, SoundChoices, VideoChoices } from '../../../apps/recast/shared/api';

const tools = new Toolbox();
await tools.find();
const { media, ghostscript } = tools;
const pdfs = new PdfReader();
const previews = new Previews(tools, pdfs);
const measures = new Measures(tools);
const files = new OpenFiles(createInspector(tools, pdfs), (id) => { previews.forget(id); measures.forget(id); });
let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(tmpdir(), 'recast-real-')); });
afterAll(async () => { pdfs.close(); await rm(root, { recursive: true, force: true }); });

async function openFile(name: string, content: string | Buffer): Promise<FileInfo> {
  await writeFile(path.join(root, name), content);
  return openMade(name);
}
async function openMade(name: string): Promise<FileInfo> {
  const { files: [info] } = await files.add([path.join(root, name)]);
  expect(info!.problem).toBeUndefined();
  return info!;
}
let exports = 0;
async function save(list: { info: FileInfo; edit?: FileEdit }[], choices: Choices, stop = new AbortController(), onProgress?: () => void) {
  const folder = path.join(root, `Saved ${++exports}`);
  await mkdir(folder);
  const request = checkExport({ files: list.map(({ info, edit = {} }) => ({ id: info.id, edit })), choices }, (id) => files.get(id)?.info, (asked) => tools.canMake(asked));
  const jobs = planJobs(request, (id) => files.get(id)!, { tools, pdfs, knownCurve: (file, settings, signal) => measures.knownCurve(file, settings, signal) });
  const { summary, paths } = await runExport(jobs, {
    folder, signal: stop.signal, totalBytes: 'totalBytes' in choices ? choices.totalBytes : undefined,
    send: (event) => { if (event.type === 'progress') onProgress?.(); },
  });
  return { summary, paths, names: (await readdir(folder)).sort() };
}

/** A small PDF. Pages without text hold a grey box. */
function pdf(pages: (string | null)[]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (const text of pages) {
    const content = text === null ? '0.5 g 20 20 100 100 re f' : `BT /F1 24 Tf 20 100 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(' ')}] >>`;
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

describe('PDF', () => {
  it('reads pages and text, and shows a page', async () => {
    const info = await openFile('four.pdf', pdf(['One', 'Two', 'Three', 'Four']));
    expect(info).toMatchObject({ pages: 4, hasText: true });
    expect(await openFile('scan.pdf', pdf([null, null]))).toMatchObject({ pages: 2, hasText: false });
    expect(await previews.page(files.get(info.id)!, 2, 300)).toMatch(/^data:image\/jpeg;base64,/);
    expect(await previews.page(files.get(info.id)!, 5, 300)).toBeNull();
  });

  it('saves kept pages as text and pictures, and copies an unchanged file', async () => {
    const info = await openFile('kept.pdf', pdf(['One', 'Two', 'Three']));
    const text = await save([{ info, edit: { pagesOut: [2] } }], { kind: 'pdf', format: 'txt', size: 'original' });
    expect((await readFile(text.paths[0]!, 'utf8')).split('\n\n').map((page) => page.trim())).toEqual(['One', 'Three']);
    expect((await save([{ info, edit: { pagesOut: [2] } }], { kind: 'pdf', format: 'png', size: 'original' })).names)
      .toEqual(['kept-page-1.png', 'kept-page-3.png']);
    const copy = await save([{ info }], { kind: 'pdf', format: 'pdf', size: 'original' });
    expect(await readFile(copy.paths[0]!)).toEqual(await readFile(path.join(root, 'kept.pdf')));
    const none = await save([{ info, edit: { pagesOut: [1, 2, 3] } }], { kind: 'pdf', format: 'txt', size: 'original' });
    expect(none.summary.failed).toMatchObject([{ problem: 'empty-result' }]);
  });

  it.skipIf(!ghostscript)('leaves out scattered pages and measures the size it saves', async () => {
    const info = await openFile('scattered.pdf', pdf(['One', 'Two', 'Three', 'Four', 'Five']));
    const edit = { pagesOut: [2, 4] };
    const saved = await save([{ info, edit }], { kind: 'pdf', format: 'pdf', size: 'smaller' });
    const again = (await files.add([saved.paths[0]!])).files[0]!;
    expect(again.pages).toBe(3);
    const text = await save([{ info: again }], { kind: 'pdf', format: 'txt', size: 'original' });
    expect((await readFile(text.paths[0]!, 'utf8')).replace(/\s+/g, ' ')).toBe('One Three Five');
    const measured = await measures.pdf(files.get(info.id)!, edit, { kind: 'pdf', format: 'pdf', size: 'smaller' });
    expect(Math.abs(measured! - (await stat(saved.paths[0]!)).size)).toBeLessThan(200);
  }, 30_000);
});

describe('data and archives', () => {
  it('converts a table and packs files', async () => {
    const table = await openFile('table.csv', 'a,b\n1,2\n');
    const json = await save([{ info: table, edit: { columnsOut: [0] } }], { kind: 'data', format: 'json' });
    expect(JSON.parse(await readFile(json.paths[0]!, 'utf8'))).toEqual([{ b: '2' }]);
    const zipped = await save([{ info: table }, { info: await openFile('note.txt', 'hello') }], { kind: 'archive', format: 'gz' });
    expect(zipped.names).toEqual(['note.txt.gz', 'table.csv.gz']);
    expect(gunzipSync(await readFile(zipped.paths[1]!)).toString()).toBe('hello');
  });
});

describe('pictures', () => {
  const choices: PictureChoices = { kind: 'picture', format: 'jpg', quality: 80, profile: 'srgb', background: 'white', keepCamera: false, keepPlace: false, keepCopyright: false };
  const noise = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: 'gray', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();

  it('crops and turns, at the size measured', async () => {
    const info = await openFile('noise.png', await noise(400, 300));
    const edit: FileEdit = { crop: { x: 10, y: 20, width: 200, height: 100 }, rotation: 90 };
    const measured = await measures.picture(files.get(info.id)!, edit, choices);
    const saved = await save([{ info, edit }], choices);
    expect(await sharp(saved.paths[0]).metadata()).toMatchObject({ width: 100, height: 200, format: 'jpeg' });
    expect((await stat(saved.paths[0]!)).size).toBe(measured);
    expect(await previews.thumbnail(files.get(info.id)!)).toMatch(/^data:image\//);
  });

  it('enlarges to a longest side that was typed', async () => {
    const saved = await save([{ info: await openFile('small.png', await noise(100, 50)) }], { ...choices, longestSide: 300 });
    expect(await sharp(saved.paths[0]).metadata()).toMatchObject({ width: 300, height: 150 });
  });

  it('says when a format cannot hold a picture', async () => {
    const saved = await save([{ info: await openFile('long.png', await noise(17_000, 2)) }], { ...choices, format: 'webp' });
    expect(saved.summary.failed).toMatchObject([{ problem: 'too-large-for-format' }]);
  });

  it('keeps several pictures within a typed total', async () => {
    const list = [{ info: await openFile('a.png', await noise(400, 400)) }, { info: await openFile('b.png', await noise(200, 200)) }];
    const { paths } = await save(list, { ...choices, totalBytes: 50_000 });
    const sizes = await Promise.all(paths.map(async (file) => (await stat(file)).size));
    expect(sizes[0]! + sizes[1]!).toBeLessThanOrEqual(50_000);
    expect(sizes[0]! + sizes[1]!).toBeGreaterThan(40_000);
    expect((await save(list, { ...choices, format: 'png', totalBytes: 200 })).summary.failed).toEqual([]);
    expect((await save(list, { ...choices, totalBytes: 200 })).summary.failed).toMatchObject([{ problem: 'size-unreachable' }, { problem: 'size-unreachable' }]);
  });
});

describe.skipIf(!media)('video and sound', () => {
  const choices: VideoChoices = {
    kind: 'video', format: 'mp4', quality: 70, codec: 'h264', encodeSpeed: 'faster', evenLoudness: false,
    colour: 'standard', keepSubtitles: true, keepDetails: false,
  };
  const sound: SoundChoices = { kind: 'sound', format: 'mp3', quality: 70, evenLoudness: false };
  let clip: FileInfo;
  let tone: FileInfo;
  beforeAll(async () => {
    const make = (...args: string[]) => execFileSync(media!.ffmpeg, ['-v', 'error', '-nostdin', ...args], { cwd: root });
    make('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=4', '-f', 'lavfi', '-i', 'sine=440:d=4', '-f', 'lavfi', '-i', 'sine=880:d=4',
      '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-q:v', '2', '-c:a', 'aac', 'clip.mp4');
    make('-f', 'lavfi', '-i', 'sine=440:d=4', 'tone.wav');
    await copyFile(path.join(root, 'clip.mp4'), path.join(root, 'second.mp4'));
    for (const name of ['third.mp4', 'fourth.mp4']) await copyFile(path.join(root, 'clip.mp4'), path.join(root, name));
    clip = await openMade('clip.mp4');
    tone = await openMade('tone.wav');
  }, 30_000);

  it('describes them and draws strips, stills and waves', async () => {
    expect(clip).toMatchObject({ kind: 'video', width: 640, height: 360, hasAudio: true, audioTracks: 2, playable: false });
    expect(tone).toMatchObject({ kind: 'sound', playable: true });
    const file = files.get(clip.id)!;
    expect((await previews.strip(file, 0, 4, 5))!.frames).toHaveLength(5);
    expect(await previews.picture(file, 200, 1)).toMatch(/^data:image\/jpeg/);
    const wave = await previews.wave(files.get(tone.id)!, 1, 3, 50);
    expect(wave!.peaks).toHaveLength(50);
    expect(Math.min(...wave!.peaks)).toBeGreaterThan(0.05);
    expect((await previews.wave(files.get(tone.id)!, 1, 1.1, 400))!.peaks).toHaveLength(400);
  }, 30_000);

  it('trims and crops a video, keeping every sound track', async () => {
    const { paths, summary } = await save([{ info: clip, edit: { start: 1, end: 3, crop: { x: 0, y: 0, width: 360, height: 360 } } }], choices);
    expect(summary.failed).toEqual([]);
    const made = await probeMedia(media!, paths[0]!);
    expect(made.video).toMatchObject({ width: 360, height: 360 });
    expect(made.audioTracks).toBe(2);
    expect(made.duration).toBeCloseTo(2, 0);
  }, 60_000);

  it('measures a curve once and lets a newer ask replace an older one', async () => {
    const file = files.get(clip.id)!;
    const older = measures.curve(file, { start: 1 }, choices);
    const newer = measures.curve(file, {}, choices);
    expect(await older).toBeNull();
    const curve = await newer;
    expect(curve!.points.length).toBeGreaterThan(1);
    expect(await measures.curve(file, {}, { ...choices, quality: 20 })).toBe(curve);
  }, 60_000);

  it('keeps two videos within a typed total', async () => {
    const totalBytes = 900_000;
    const { paths, summary } = await save([{ info: clip, edit: { start: 2 } }, { info: await openMade('second.mp4') }], { ...choices, totalBytes });
    expect(summary.failed).toEqual([]);
    const sizes = await Promise.all(paths.map(async (file) => (await stat(file)).size));
    expect(sizes[0]!).toBeLessThan(sizes[1]!);
    expect(sizes[0]! + sizes[1]!).toBeLessThanOrEqual(totalBytes);
    expect(sizes[0]! + sizes[1]!).toBeGreaterThan(totalBytes * 0.85);
  }, 60_000);

  it('exports a queue of videos that are each cut in their own way', async () => {
    const cuts = [{ start: 1, end: 2 }];
    const { summary, paths, names } = await save([{ info: clip, edit: { cuts } }, { info: await openMade('fourth.mp4'), edit: { cuts, separate: true } }, { info: await openMade('third.mp4'), edit: { start: 1 } }], choices);
    expect(summary).toMatchObject({ failed: [], left: [] });
    expect(names).toEqual(['clip.mp4', 'fourth-part-1.mp4', 'fourth-part-2.mp4', 'third.mp4']);
    const lengths = await Promise.all(paths.map(async (file) => (await probeMedia(media!, file)).duration!));
    const all = clip.duration!;
    for (const [index, length] of [all - 1, 1, all - 2, all - 1].entries()) expect(Math.abs(lengths[index]! - length)).toBeLessThan(0.1);
  }, 60_000);

  it('keeps separate parts together within a typed size, and leaves nothing of a file that was stopped', async () => {
    const edit = { cuts: [{ start: 1, end: 1 }], separate: true };
    const { paths } = await save([{ info: clip, edit }], { ...choices, totalBytes: 225_000 });
    const sizes = await Promise.all(paths.map(async (file) => (await stat(file)).size));
    expect(sizes).toHaveLength(2);
    expect(sizes[0]! + sizes[1]!).toBeLessThanOrEqual(225_000);
    expect(sizes[0]! + sizes[1]!).toBeGreaterThan(225_000 * 0.85);
    const stop = new AbortController();
    const stopped = await save([{ info: clip, edit }], choices, stop, () => stop.abort());
    expect([stopped.summary.stopped, stopped.names]).toEqual([true, []]);
  }, 60_000);

  it('saves sound, and the sound of a video', async () => {
    const { names, summary } = await save([{ info: tone, edit: { start: 1, title: 'Tone' } }], sound);
    expect([names, summary.failed]).toEqual([['tone.mp3'], []]);
    expect((await save([{ info: clip }], { ...choices, format: 'mp3' })).names).toEqual(['clip.mp3']);
  }, 30_000);

  it('keeps a cover unless it is turned off, at the size the window counts', async () => {
    const make = (...args: string[]) => execFileSync(media!.ffmpeg, ['-v', 'error', '-nostdin', ...args], { cwd: root });
    make('-f', 'lavfi', '-i', 'testsrc2=s=600x600', '-frames:v', '1', 'cover.png');
    make('-i', 'tone.wav', '-i', 'cover.png', '-map', '0', '-map', '1', '-c:a', 'libmp3lame', '-c:v', 'copy', '-disposition:v', 'attached_pic', 'song.mp3');
    const song = await openMade('song.mp3');
    expect(song).toMatchObject({ kind: 'sound', hasCover: true });
    const kept = await save([{ info: song }], sound);
    const plain = await save([{ info: song, edit: { keepCover: false } }], sound);
    const size = async ({ paths }: typeof kept) => (await stat(paths[0]!)).size;
    expect(Math.abs(await size(kept) - await size(plain) - song.coverBytes!)).toBeLessThan(1000);
    expect(song.coverBytes).toBeGreaterThan(5000);
  }, 30_000);

  it('stops at once and leaves nothing behind', async () => {
    const stop = new AbortController();
    const { summary, names } = await save([{ info: clip }], { ...choices, encodeSpeed: 'smaller' }, stop, () => stop.abort(new Error('stopped')));
    expect(summary).toMatchObject({ stopped: true, saved: [], left: [clip.id] });
    expect(names).toEqual([]);
  }, 30_000);
});
