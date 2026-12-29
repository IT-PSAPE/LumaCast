import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { EncodeRequest } from '@lumacast/photo-imaging';
import { startingRecipe, type Photo } from '@lumacast/photo-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLumafluxProtocol } from '../../../apps/flux/main/lumaflux-protocol';
import { PassedOver, Thumbnails } from '../../../apps/flux/main/thumbnails';
import { measures } from '../../packages/photo-library/support';
import { photo } from './renderer/library';

const disk = vi.hoisted(() => ({ empty: false }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const readFile = (...args: Parameters<typeof real.readFile>) => (disk.empty ? Promise.reject(new Error('ENOENT')) : real.readFile(...args));
  return { ...real, readFile };
});

let folder = '';
beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), 'flux-thumbnails-')); });
afterEach(async () => { disk.empty = false; await rm(folder, { recursive: true, force: true, maxRetries: 5 }); });

const text = (bytes: Uint8Array | null) => bytes && Buffer.from(bytes).toString();
const files = async () => (await readdir(folder, { recursive: true })).filter((name) => name.endsWith('.jpg')).length;
const edited = (one: Photo, exposure: number): Photo => ({ ...one, revision: one.revision + 1, recipe: { ...startingRecipe(false), exposure } });
const known = (id: string) => photo(id, { measures: measures() });
/** Pictures say what they are of. */
function engine() {
  return {
    encode: vi.fn(async ({ path: file, recipe }: EncodeRequest) => Buffer.from(`${path.basename(file)} ${(recipe as Photo['recipe']).exposure}`)),
    embeddedPreview: vi.fn(async (file: string): Promise<Uint8Array | null> => Buffer.from(`${path.basename(file)} preview`)),
  };
}

it('reads the picture in a file once, also for the next launch', async () => {
  const first = engine(), one = photo('a');
  expect(text(await new Thumbnails(folder, first).show(one))).toBe('a.jpg preview');
  await vi.waitFor(async () => expect(await files()).toBe(1));
  const next = engine();
  expect(text(await new Thumbnails(folder, next).show(one))).toBe('a.jpg preview');
  expect(next.embeddedPreview).not.toHaveBeenCalled();
});

it('gives the photos on screen their pictures before those that were scrolled past', async () => {
  // A real disk may answer in another order than it was asked, and the order is what counts here.
  disk.empty = true;
  const asked: string[] = [], open: (() => void)[] = [];
  const slow = { ...engine(), embeddedPreview: async (file: string) => {
    asked.push(path.basename(file, '.jpg'));
    await new Promise<void>((resolve) => open.push(resolve));
    return Buffer.from('x');
  } };
  const thumbnails = new Thumbnails(folder, slow);
  const all = Array.from({ length: 300 }, (_, i) => thumbnails.show(photo('a', { id: `${i}`, path: `/shoot/${i}.jpg` })).then(() => 'made', (error) => error));
  await vi.waitFor(() => expect(asked).toHaveLength(16));
  open.shift()!();
  await vi.waitFor(() => expect(asked).toHaveLength(17));
  // The newest of all, not the next in line.
  expect(asked[16]).toBe('299');
  const drain = setInterval(() => open.splice(0).forEach((go) => go()), 1);
  const ends = await Promise.all(all);
  clearInterval(drain);
  // Those from long ago are let go, which is not a fault of the photo.
  expect(ends.filter((end) => end === 'made')).toHaveLength(216);
  expect(ends.filter((end) => end instanceof PassedOver)).toHaveLength(84);
  expect(ends.slice(-200).every((end) => end === 'made')).toBe(true);
});

it('makes the pictures of edited photos ahead, once an edit has come to rest, and has the old one until then', async () => {
  const made = engine(), thumbnails = new Thumbnails(folder, made), [a, b] = [known('a'), known('b')];
  thumbnails.follow([a, b]);
  await thumbnails.get(a);
  await vi.waitFor(async () => expect(await files()).toBe(1));
  // One that goes away in the meantime is left out.
  const c = known('c');
  thumbnails.follow([a, b, c]);
  thumbnails.follow([a, b, edited(c, 9)]);
  const once = edited(a, 1), twice = edited(once, 2);
  thumbnails.follow([once, b]);
  thumbnails.follow([twice, b]);
  expect(text(await thumbnails.last(twice))).toBe('a.jpg 0');
  await vi.waitFor(async () => expect(await files()).toBe(2), 3000);
  // Not for the steps on the way, nor for photos nothing happened to.
  expect(made.encode.mock.calls.map(([request]) => [request.path, (request.recipe as Photo['recipe']).exposure, request.priority])).toEqual([['/shoot/a.jpg', 0, 'visible'], ['/shoot/a.jpg', 2, 'background']]);
  expect(text(await thumbnails.get(twice))).toBe('a.jpg 2');
  expect(made.encode).toHaveBeenCalledTimes(2);
  expect(await thumbnails.last(b)).toBeNull();
});

it('does not let someone at the screen wait for work in the background, nor drop what the assistant asked for', async () => {
  const made = engine(), a = known('a');
  made.encode.mockImplementationOnce(() => new Promise(() => {}));
  const thumbnails = new Thumbnails(folder, made);
  void thumbnails.get(a, 'background');
  await vi.waitFor(() => expect(made.encode).toHaveBeenCalledOnce());
  expect(text(await thumbnails.show(a))).toBe('a.jpg 0');

  const open: (() => void)[] = [];
  const slow = { ...engine(), encode: async () => { await new Promise<void>((resolve) => open.push(resolve)); return Buffer.from('x'); } };
  const busy = new Thumbnails(folder, slow), other = (i: number) => ({ ...known('b'), path: `/shoot/${i}.jpg` });
  const first = [0, 1, 2, 3].map((i) => busy.show(other(i)));
  await vi.waitFor(() => expect(open).toHaveLength(4));
  const asked = busy.get(other(4));
  const tiles = Promise.allSettled(Array.from({ length: 250 }, (_, i) => busy.show(other(i + 5))));
  const drain = setInterval(() => open.splice(0).forEach((go) => go()), 1);
  expect(text(await asked)).toBe('x');
  await Promise.all([...first, tiles]);
  clearInterval(drain);
});

it('waits with pictures ahead while an export is at work', async () => {
  let release = () => {};
  const quiet = new Promise<void>((resolve) => (release = resolve)), made = engine();
  const thumbnails = new Thumbnails(folder, made, () => quiet), a = known('a');
  thumbnails.follow([a]);
  thumbnails.follow([edited(a, 1)]);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(made.encode).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(made.encode).toHaveBeenCalledOnce());
});

it('has the original looked for when a picture cannot be made, but not when it was passed over', async () => {
  const onFailure = vi.fn(), one = photo('a');
  const ask = (thumbnail: () => Promise<Uint8Array>) =>
    createLumafluxProtocol({ photo: () => one, thumbnail, last: async () => null, preview: async () => null, onFailure })({ url: 'lumaflux://thumbnail/a?revision=0', method: 'GET' });
  expect((await ask(() => Promise.reject(new PassedOver()))).status).toBe(503);
  expect(onFailure).not.toHaveBeenCalled();
  expect((await ask(() => Promise.reject(new Error('unreadable')))).status).toBe(404);
  expect(onFailure).toHaveBeenCalledWith('a');
});
