import { mkdir, mkdtemp, rename, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInspector } from '../../../apps/recast/main/inspect';
import { mediaResponse } from '../../../apps/recast/main/media-response';
import { OpenFiles } from '../../../apps/recast/main/open-files';
import { PdfReader } from '../../../apps/recast/main/pages';
import { Toolbox } from '../../../apps/recast/main/tools';

let folder: string;
let pdfs: PdfReader;
beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), 'recast-intake-')); pdfs = new PdfReader(); });
afterEach(async () => { pdfs.close(); await rm(folder, { recursive: true, force: true }); });

const at = (name: string) => path.join(folder, name);
async function make(name: string, content: string | Buffer = 'content') { await writeFile(at(name), content); return at(name); }
const plain = () => new OpenFiles(async () => ({ info: {} }), () => undefined);

describe('opening files', () => {
  it('counts folders, names unreadable files and reports files already open', async () => {
    const files = plain();
    const one = await make('one.csv');
    await mkdir(at('folder'));
    await symlink(one, at('link.csv'));
    const first = await files.add([one, at('folder'), at('gone.csv'), at('link.csv')]);
    expect(first).toMatchObject({ folders: 1, unreadable: ['gone.csv'], alreadyOpen: [], tooMany: 0 });
    expect(first.files.map((file) => file.name)).toEqual(['one.csv']);
    // The window may have turned the file away before, so it needs more than an id.
    expect((await files.add([at('link.csv'), one])).alreadyOpen).toEqual([first.files[0]]);
  });

  it('reads an open file again when it changed since', async () => {
    const files = new OpenFiles(createInspector(new Toolbox(), pdfs), () => undefined);
    const { files: [broken] } = await files.add([await make('table.csv', 'a,b\n1')]);
    expect(broken!.problem).toMatchObject({ code: 'uneven-rows' });
    const { files: added, alreadyOpen: [mended] } = await files.add([await make('table.csv', 'a,b\n1,2')]);
    expect(added).toEqual([]);
    expect(mended).toMatchObject({ id: broken!.id, bytes: 7, rows: 1, columns: 2, problem: undefined });
    expect(await files.recheck()).toEqual([]);
  });

  it('waits for the search for FFmpeg only with a file that needs it', async () => {
    const tools = new Toolbox();
    let found!: () => void;
    tools.ready = new Promise((resolve) => { found = resolve; });
    const files = new OpenFiles(createInspector(tools, pdfs), () => undefined);
    expect((await files.add([await make('table.csv', 'a,b\n1,2')])).files[0]).toMatchObject({ rows: 1 });
    let opened = false;
    const video = files.add([await make('clip.mp4')]).then((intake) => { opened = true; return intake; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(opened).toBe(false);
    found();
    expect((await video).files[0]!.problem).toEqual({ code: 'needs-ffmpeg' });
  });

  it('keeps nothing open from a page that is gone', async () => {
    const files = plain();
    const reading = files.add(await Promise.all(['a.txt', 'b.txt'].map((name) => make(name))));
    await files.clear();
    const { files: infos } = await reading;
    expect(infos.map((info) => files.get(info.id))).toEqual([undefined, undefined]);
  });

  it('opens 200 files and counts the rest', async () => {
    const files = plain();
    const paths = await Promise.all(Array.from({ length: 203 }, (_, index) => make(`${index}.txt`)));
    // Two drops at once must not pass the limit together.
    const [first, second] = await Promise.all([files.add(paths.slice(0, 150)), files.add(paths.slice(150))]);
    expect(first.files.length + second.files.length).toBe(200);
    expect(second.tooMany).toBe(3);
    // Files chosen to replace the open ones have the whole limit to themselves.
    const others = await Promise.all(Array.from({ length: 201 }, (_, index) => make(`other-${index}.txt`)));
    const replacing = await files.add(others, true);
    expect([replacing.files.length, replacing.tooMany]).toEqual([200, 1]);
  });

  it('gives HEIC and unknown files the kind other', async () => {
    const { files } = await plain().add([await make('photo.HEIC'), await make('notes')]);
    expect(files.map((file) => file.kind)).toEqual(['other', 'other']);
  });

  it('never sends a path to the window', async () => {
    const intake = await plain().add([await make('one.csv'), at('gone.csv')]);
    expect(JSON.stringify(intake)).not.toContain(folder);
  });
});

describe('files that move', () => {
  it('marks a moved or changed file and recovers when it is back', async () => {
    const files = plain();
    const one = await make('one.txt');
    const { files: [info] } = await files.add([one]);
    expect(await files.recheck()).toEqual([]);
    await rename(one, at('elsewhere.txt'));
    expect(await files.recheck()).toMatchObject([{ id: info!.id, problem: { code: 'moved' } }]);
    expect(await files.recheck()).toEqual([]);
    await rename(at('elsewhere.txt'), one);
    const [back] = await files.recheck();
    expect(back!.problem).toBeUndefined();
    await utimes(one, new Date(), new Date(1_000_000));
    expect(await files.recheck()).toMatchObject([{ problem: { code: 'moved' } }]);
  });

  it('keeps the id when pointed at the file again, and refuses one that is open', async () => {
    const files = plain();
    const { files: [one, two] } = await files.add([await make('one.txt'), await make('two.txt')]);
    await rename(at('one.txt'), at('new.txt'));
    await files.recheck();
    expect(await files.relink(one!.id, at('two.txt'))).toBeNull();
    const found = await files.relink(one!.id, at('new.txt'));
    expect(found).toMatchObject({ id: one!.id, name: 'new.txt' });
    expect(found!.problem).toBeUndefined();
    expect(files.get(two!.id)).toBeDefined();
  });

  it('ends work for a removed file', async () => {
    const closed = vi.fn();
    const files = new OpenFiles(async () => ({ info: {} }), closed);
    const { files: [one] } = await files.add([await make('one.txt')]);
    const { signal } = files.get(one!.id)!.closed;
    files.remove([one!.id]);
    expect(signal.aborted).toBe(true);
    expect(closed).toHaveBeenCalledWith(one!.id);
  });
});

describe('what is wrong with a file', () => {
  it('gives each problem its code', async () => {
    const files = new OpenFiles(createInspector(new Toolbox(), pdfs), () => undefined);
    const big = await make('big.pdf');
    await truncate(big, 128 * 1024 * 1024 + 1);
    const { files: infos } = await files.add([
      await make('broken.png'), await make('broken.pdf'), big, await make('uneven.csv', 'a,b\n1'), await make('list.json', '[1]'),
      await make('clip.mp4'), await make('good.png', await sharp({ create: { width: 30, height: 20, channels: 3, background: 'red' } }).png().toBuffer()),
      await make('good.csv', 'a,b\n1,2\n3,4'),
    ]);
    const byName = Object.fromEntries(infos.map((info) => [info.name, info]));
    expect(byName['broken.png']!.problem).toEqual({ code: 'damaged-picture' });
    expect(byName['broken.pdf']!.problem).toEqual({ code: 'locked-pdf' });
    expect(byName['big.pdf']!.problem).toEqual({ code: 'pdf-too-large' });
    expect(byName['uneven.csv']!.problem).toEqual({ code: 'uneven-rows', row: 2, values: 1, expected: 2 });
    expect(byName['list.json']!.problem).toEqual({ code: 'not-a-table' });
    expect(byName['clip.mp4']!.problem).toEqual({ code: 'needs-ffmpeg' });
    expect(byName['good.png']).toMatchObject({ width: 30, height: 20, problem: undefined });
    expect(byName['good.csv']).toMatchObject({ rows: 2, columns: 2 });
  });

  it('reads waiting files again once FFmpeg is there', async () => {
    let ready = false;
    const files = new OpenFiles(async () => {
      if (!ready) throw new (await import('../../../apps/recast/main/problems')).FileError({ code: 'needs-ffmpeg' });
      return { info: { duration: 3 } };
    }, () => undefined);
    await files.add([await make('clip.mp4')]);
    ready = true;
    const [clip] = await files.reread('needs-ffmpeg');
    expect(clip).toMatchObject({ duration: 3 });
    expect(clip!.problem).toBeUndefined();
  });
});

describe('the player address', () => {
  it('serves parts of an open file and nothing else', async () => {
    const files = plain();
    const { files: [sound, text] } = await files.add([await make('sound.mp3', '0123456789'), await make('notes.txt')]);
    const ask = (id: string, range?: string) => mediaResponse(new Request(`recast-media://preview/${id}`, range ? { headers: { range } } : {}), files, 'http://localhost:5173');
    const part = await ask(sound!.id, 'bytes=2-4');
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 2-4/10', '234']);
    expect(await (await ask(sound!.id, 'bytes=-3')).text()).toBe('789');
    expect((await ask(sound!.id, 'bytes=20-')).status).toBe(416);
    expect((await ask(text!.id)).status).toBe(404);
    expect((await ask('unknown')).status).toBe(404);
    for (const response of [part, await ask('unknown'), await ask(sound!.id, 'bytes=20-')]) {
      expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    }
  });
});
