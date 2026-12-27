import { mkdir, rm, writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import type { PhotoEngine } from '@lumacast/photo-imaging';
import type { RenderStats } from '@lumacast/photo-model';
import sharp from 'sharp';
import { inputSchema } from '../../../apps/flux/main/assistant/chat-tools';
import { createTools } from '../../../apps/flux/main/mcp/tools';
import { at, fakeEngine, Library } from '../../packages/photo-library/support';

const stats: RenderStats = { mean: 0.41234, median: 0.4, low: 0.02, high: 0.97, contrast: 0.22, blackShare: 0.013, whiteShare: 0.002, saturation: 0.3, warmth: 1.26, tint: -0.4 };
const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#888' } }).jpeg().toBuffer();

async function assistant({ waitMs, ...engine }: Partial<PhotoEngine> & { waitMs?: number } = {}) {
  const library = await Library.create({ stats: async () => stats, encode: async () => picture, ...engine });
  for (let n = 1; n <= 3; n++) await library.shot(`open/Gala/${n}.jpg`, { taken: at(n * 60), measures: { sharpness: n === 3 ? 5 : 80, fingerprint: String(n).repeat(16), faces: [{ x: 0.4, y: 0.3, width: 0.1, height: 0.15, confidence: 1, sharpness: n === 3 ? 5 : 80 }] } });
  const secret = await library.shot('private/x.jpg');
  await mkdir(library.file('open/out'));
  const tools = createTools({ commands: library.commands, thumbnails: { get: async () => picture }, waitMs }, () => [library.file('unplugged'), library.file('open')]);
  const call = async (name: string, args: object = {}, signal = new AbortController().signal) => {
    const tool = tools.find((one) => one.name === name)!;
    const { value, pictures } = await tool.run(tool.schema.parse(args) as never, signal);
    return { ...JSON.parse(JSON.stringify(value)), image: pictures?.[0]?.data };
  };
  return { library, tools, call, secret };
}

it('takes an event from folder to export', async () => {
  const encoded: { path: string; metadata?: boolean }[] = [];
  const { library, call } = await assistant({ encode: async (request) => { encoded.push(request); return picture; } });
  const { shoot } = await call('import', { paths: [library.file('open/Gala')] });
  expect(await call('run_auto', { shoot, settings: { pick: true, crop: true } })).toMatchObject({ status: 'completed', picked: 2, rejected: 1 });
  const { list } = await call('get_shoot', { shoot, flag: 'pick' });
  expect(list.map((photo: { name: string }) => photo.name)).toEqual(['1.jpg', '2.jpg']);
  expect(list[0]).toMatchObject({ flag: 'pick', sharp: 80, faces: 1, edit: { exposure: 0.4 } });

  const sheet = await call('contact_sheet', { shoot });
  expect(sheet.photos[1]).toBe(`${list[0].id} 1.jpg`);
  expect((await sharp(Buffer.from(sheet.image, 'base64')).metadata()).width).toBeLessThanOrEqual(1568);

  const checked = await call('check_photo', { photo: list[0].id, view: 'compare' });
  expect(checked).toMatchObject({ stats: { mean: 0.41, black: 1.3, warmth: 1.3 }, before: { mean: 0.41 } });
  expect(checked.faces).toHaveLength(1);
  expect(checked.image).toBeTruthy();
  await call('check_photo', { photo: list[0].id, view: 'zoom' });
  // Camera data, a place among it, does not go to a provider.
  expect(encoded.map(({ metadata }) => metadata)).toEqual([false, false, false]);

  await call('edit_photos', {
    edits: [
      { photos: list.map((photo: { id: string }) => photo.id), patch: { exposure: 0.8 } },
      { photos: [list[0].id], turn: 'right', heal: [{ x: 0.5, y: 0.5, radius: 0.01 }], patch: { masks: [{ parts: [{ op: 'add', shape: { type: 'linear', from: [0, 0], to: [0, 1] } }], adjustments: { exposure: -1 } }] } },
    ],
  });
  const edited = library.named('1.jpg').recipe;
  expect(edited).toMatchObject({ exposure: 0.8, rotation: 1, spots: [{ source: [0.1, 0.2] }], masks: [{ name: 'Mask', enabled: true, adjustments: { exposure: -1, contrast: 0 } }] });
  expect(edited.crop).not.toBeNull();
  expect((await call('undo')).photos).toBe(2);
  expect(library.named('2.jpg').recipe.exposure).toBe(0.4);

  const exported = await call('export', { shoot, directory: library.file('open/out'), longEdge: 2048 });
  expect(exported).toMatchObject({ status: 'completed', done: 2, errors: [] });
});

it('looks at exported files as they were written', async () => {
  const { library, tools, call } = await assistant();
  const { shoot } = await call('import', { paths: [library.file('open/Gala')] });
  const exported = await call('export', { shoot, directory: library.file('open/out'), naming: { base: 'custom', custom: 'Gala', suffix: 'number' } });
  // In the order they were finished, as several are written at once.
  const names: string[] = exported.files.map((file: string) => file.split(/[\\/]/).at(-1));
  expect([...names].sort()).toEqual(['Gala-001.jpg', 'Gala-002.jpg', 'Gala-003.jpg']);
  // What counts is the file, not what was asked for.
  await writeFile(exported.files[1], await sharp({ create: { width: 30, height: 90, channels: 4, background: '#0000' } }).png().toBuffer());
  await rm(exported.files[2]);
  const grid = await call('check_export', { job: exported.job });
  expect(grid).toMatchObject({ page: 1, pages: 1, gone: 1, files: { 1: expect.stringMatching(/^Gala-00\d\.jpg jpeg \d+x\d+ \d+ bytes$/), 2: expect.stringContaining('png 30x90'), 3: `${names[2]} is not there or cannot be read` } });
  expect((await sharp(Buffer.from(grid.image, 'base64')).metadata()).format).toBe('jpeg');
  const one = await call('check_export', { job: exported.job, file: 2 });
  expect(one).toMatchObject({ file: exported.files[1], format: 'png', width: 30, height: 90 });
  expect(await sharp(Buffer.from(one.image, 'base64')).metadata()).toMatchObject({ width: 30, height: 90 });
  await expect(call('check_export', { job: exported.job, file: 3 })).rejects.toThrow(`${names[2]} is no longer there`);
  await expect(call('check_export', { job: exported.job, file: 4 })).rejects.toThrow('There are 3 files');
  expect(tools.filter(({ looks }) => looks).map(({ name }) => name)).toEqual(['contact_sheet', 'check_photo', 'check_export']);
});

it('says how far an export is when its files are looked at', async () => {
  let release = () => {}, encoded = 0;
  const gates = [new Promise<void>((resolve) => (release = resolve))];
  let first = () => {};
  gates.push(new Promise<void>((resolve) => (first = resolve)));
  const { library, call } = await assistant({ encode: async () => {
    const nth = ++encoded;
    await (nth === 1 ? gates[1] : gates[0]);
    if (nth === 3) throw new Error('The disk is full');
    return picture;
  } });
  await call('import', { paths: [library.file('open/Gala')] });
  const { id } = await library.commands.exports.start({ ids: ['1.jpg', '2.jpg', '3.jpg'].map((name) => library.named(name).id), directory: library.file('open/out'), format: 'jpeg', quality: 90 });
  await vi.waitFor(() => expect(library.commands.exports.get(id).status).toBe('running'));
  await expect(call('check_export', { job: id })).rejects.toThrow('has written no files yet: running, 0 of 3 done, 0 failed');
  first();
  await vi.waitFor(() => expect(library.commands.exports.get(id).outputs).toHaveLength(1));
  expect(await call('check_export', { job: id })).toMatchObject({ status: 'running', done: 1, total: 3, failed: 0 });
  expect(await call('check_export', { job: id, file: 1 })).toMatchObject({ status: 'running', done: 1, total: 3, failed: 0 });
  await expect(call('check_export', { job: id, file: 2 })).rejects.toThrow('There are 1 files so far');
  release();
  await vi.waitFor(() => expect(['queued', 'running']).not.toContain(library.commands.exports.get(id).status));
  expect(await call('check_export', { job: id })).toMatchObject({ status: library.commands.exports.get(id).status, total: 3, failed: 1 });
});

it('does not open exported files in a folder that is closed to assistants', async () => {
  const { library, call } = await assistant();
  await call('import', { paths: [library.file('open/Gala')] });
  const { id } = await library.commands.exports.start({ ids: [library.named('1.jpg').id], directory: library.file('private'), format: 'jpeg', quality: 90 });
  await vi.waitFor(() => expect(library.commands.exports.get(id).status).toBe('completed'));
  await expect(call('check_export', { job: id })).rejects.toThrow('PATH_DENIED');
});

it('stays inside the opened folders and explains wrong values', async () => {
  const { library, call, secret } = await assistant();
  await expect(call('import', { paths: [secret] })).rejects.toThrow('PATH_DENIED');
  const { shoot } = await call('import', { paths: [library.file('open/Gala')] });
  await expect(call('export', { shoot, directory: library.file('private') })).rejects.toThrow('PATH_DENIED');
  const [photo] = (await call('get_shoot', { shoot })).list;
  await expect(call('edit_photos', { edits: [{ photos: [photo.id], patch: { exposure: 9 } }] })).rejects.toThrow('exposure');
  await expect(call('edit_photos', { edits: [{ photos: ['nope'], patch: { exposure: 1 } }] })).rejects.toThrow('NOT_FOUND');
});

it('answers before a long import is over, and tells the rest later', async () => {
  const real = fakeEngine();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reach = () => {};
  const reading = new Promise<void>((resolve) => (reach = resolve));
  const { library, call } = await assistant({ waitMs: 50, inspect: async (file) => { reach(); await gate; return real.inspect(file); } });
  expect(await call('get_import')).toMatchObject({ status: 'none' });
  expect(await call('import', { paths: [library.file('open/Gala')] })).toMatchObject({ status: 'running' });
  // The photos are counted once the folder has been looked through, which can take longer than the answer.
  await reading;
  expect(await call('get_import')).toMatchObject({ status: 'running', done: 0, total: 3 });
  release();
  await library.commands.importer.idle();
  expect(await call('get_import')).toMatchObject({ status: 'completed', imported: 3 });
});

it('stops an import when the person stops the assistant', async () => {
  const real = fakeEngine();
  const { library, call } = await assistant({ inspect: async (file) => { await new Promise((resolve) => setTimeout(resolve, 100)); return real.inspect(file); } });
  const stop = new AbortController();
  const importing = call('import', { paths: [library.file('open/Gala')] }, stop.signal);
  stop.abort();
  await expect(importing).rejects.toBe(stop.signal.reason);
  await library.commands.importer.idle();
  expect(library.state.photos.length).toBeLessThan(3);
});

it('keeps its instructions short enough to be read, in a form every provider takes', async () => {
  const { tools } = await assistant();
  const listed = JSON.stringify(tools.map(({ name, description, schema }) => ({ name, description, inputSchema: inputSchema(schema) })));
  expect(tools.length).toBeLessThanOrEqual(16);
  expect(listed.length).toBeLessThan(30_000);
  expect(listed).not.toContain('prefixItems');
  expect(listed).toContain('"minItems":2,"maxItems":2');
});

it('says where photos of a memory card went, and what is only on the card', async () => {
  const { library, call } = await assistant();
  const result = { shootId: null, imported: ['a', 'b'], found: [], already: [], errors: [] };
  const run = vi.spyOn(library.commands.importer, 'run');
  const paths = [library.file('open/Gala')];
  run.mockResolvedValueOnce({ ...result, copiedTo: '/Photos/Gala', copied: 2, notCopied: 0, otherFiles: 4 });
  expect(await call('import', { paths })).toMatchObject({ status: 'completed', imported: 2, copiedTo: '/Photos/Gala', copied: 2, notCopied: 0, otherFiles: 4 });
  run.mockResolvedValueOnce({ ...result, copiedTo: '/Photos/Gala', copied: 2, notCopied: 3, unfinished: true, diskFull: true });
  expect(await call('import', { paths })).toMatchObject({ status: 'unfinished', diskFull: true, notCopied: 3 });
  // Photos that stay where they are have none of it.
  run.mockResolvedValueOnce({ ...result, joined: 'Gala' });
  const plain = await call('import', { paths });
  expect(plain).toMatchObject({ status: 'completed', joined: 'Gala' });
  expect(Object.keys(plain)).not.toEqual(expect.arrayContaining(['copiedTo']));
});
