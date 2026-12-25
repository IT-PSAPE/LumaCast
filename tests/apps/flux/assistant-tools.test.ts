import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import type { PhotoEngine } from '@lumacast/photo-imaging';
import type { RenderStats } from '@lumacast/photo-model';
import sharp from 'sharp';
import { createMcpServer } from '../../../apps/flux/main/mcp/tools';
import { at, fakeEngine, Library } from '../../packages/photo-library/support';

const stats: RenderStats = { mean: 0.41234, median: 0.4, low: 0.02, high: 0.97, contrast: 0.22, blackShare: 0.013, whiteShare: 0.002, saturation: 0.3, warmth: 1.26, tint: -0.4 };
const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#888' } }).jpeg().toBuffer();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closing.splice(0)) await close(); });

async function assistant({ waitMs, ...engine }: Partial<PhotoEngine> & { waitMs?: number } = {}) {
  const library = await Library.create({ stats: async () => stats, encode: async () => picture, ...engine });
  for (let n = 1; n <= 3; n++) await library.shot(`open/Gala/${n}.jpg`, { taken: at(n * 60), measures: { sharpness: n === 3 ? 5 : 80, fingerprint: String(n).repeat(16), faces: [{ x: 0.4, y: 0.3, width: 0.1, height: 0.15, confidence: 1, sharpness: n === 3 ? 5 : 80 }] } });
  const secret = await library.shot('private/x.jpg');
  await mkdir(library.file('open/out'));
  const server = createMcpServer({ commands: library.commands, thumbnails: { get: async () => picture }, waitMs }, [library.file('unplugged'), library.file('open')]);
  const client = new Client({ name: 'test', version: '1' });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  closing.push(() => client.close());
  const call = async (name: string, args: object = {}) => {
    const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
    const text = result.content.find(({ type }) => type === 'text')!.text!;
    if (result.isError) throw new Error(text);
    return { ...JSON.parse(text), image: result.content.find(({ type }) => type === 'image')?.data };
  };
  return { library, client, call, secret };
}

it('takes an event from folder to export', async () => {
  const { library, call } = await assistant();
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
  const { library, call } = await assistant({ waitMs: 50, inspect: async (file) => { await gate; return real.inspect(file); } });
  expect(await call('get_import')).toMatchObject({ status: 'none' });
  expect(await call('import', { paths: [library.file('open/Gala')] })).toMatchObject({ status: 'running', done: 0, total: 3 });
  release();
  await library.commands.importer.idle();
  expect(await call('get_import')).toMatchObject({ status: 'completed', imported: 3 });
});

it('keeps its instructions short enough to be read', async () => {
  const { client } = await assistant();
  const { tools } = await client.listTools();
  expect(tools.length).toBeLessThanOrEqual(16);
  expect(JSON.stringify(tools).length).toBeLessThan(30_000);
});
