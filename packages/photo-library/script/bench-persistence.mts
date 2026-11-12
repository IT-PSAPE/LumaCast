// Synthetic catalog benchmark: `npx tsx packages/photo-library/script/bench-persistence.ts [photoCount]`.
// Builds a catalog of N photos (20 history steps each, originals absent), then times
// open, per-edit/metadata mutation, and state()/photo() reads.
import { mkdtemp, stat, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { neutralRecipe } from '@lumacast/photo-model';
import { PhotoService } from '../src/service';

const count = Number(process.argv[2] ?? 5000);
const edits = Number(process.argv[3] ?? 60);
const dir = await mkdtemp(path.join(tmpdir(), 'flux-bench-'));
const catalogPath = path.join(dir, 'catalog.json');
const recipe = neutralRecipe();
const photos = Array.from({ length: count }, (_, i) => ({
  id: `photo-${i}`,
  path: `/nonexistent/${i}.jpg`,
  name: `${i}.jpg`,
  folder: '/nonexistent',
  width: 6000,
  height: 4000,
  format: 'jpeg',
  size: 9_000_000,
  importedAt: '2026-01-01T00:00:00.000Z',
  modifiedAt: '2026-01-01T00:00:00.000Z',
  rating: 0,
  favorite: false,
  recipe,
  revision: 20,
  history: Array.from({ length: 20 }, () => ({ ...recipe, exposure: 0.1 })),
  future: [],
}));
await writeFile(catalogPath, JSON.stringify({ version: 1, photos, selection: [], activity: [] }));
const bytes = (await stat(catalogPath)).size;
const ms = async (fn: () => Promise<unknown> | unknown) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};
let service!: PhotoService;
const open = await ms(async () => (service = await PhotoService.open(catalogPath)));
const ids = service.photoIds();
const editTimes: number[] = [];
for (let i = 0; i < edits; i++) {
  const id = ids[i]!;
  editTimes.push(await ms(() => service.edit([{ id, expectedRevision: 20, patch: { exposure: 0.5 } }])));
}
const metaTimes: number[] = [];
for (let i = 0; i < edits; i++) metaTimes.push(await ms(() => service.metadata(ids[i]!, { rating: (i % 5) + 1 })));
const stateTime = await ms(() => { for (let i = 0; i < 10; i++) service.state(); }) / 10;
const photoTime = await ms(() => { for (let i = 0; i < 1000; i++) service.photo(ids[(i * 7) % count]!); });
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)]!;
const files = await Promise.all((await readdir(dir)).map(async (n) => `${n}=${(await stat(path.join(dir, n))).size}`));
console.log(JSON.stringify({
  photos: count,
  catalogMB: +(bytes / 1e6).toFixed(1),
  openMs: +open.toFixed(0),
  editAvgMs: +avg(editTimes).toFixed(1),
  editP95Ms: +p95(editTimes).toFixed(1),
  metadataAvgMs: +avg(metaTimes).toFixed(1),
  stateMs: +stateTime.toFixed(1),
  photo1000Ms: +photoTime.toFixed(1),
  files,
}, null, 1));
