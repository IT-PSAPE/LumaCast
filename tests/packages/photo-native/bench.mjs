// Measures the engine on a folder of real photos: accuracy (A1, A2), sliders (A3),
// importing and opening (A4) and exports (A5). Not part of the tests: it needs
// photos of 20 megapixels and more, and an idle machine.
//
//   node tests/packages/photo-native/bench.mjs <folder>
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';

const folder = path.resolve(process.argv[2] ?? '.');
const root = path.resolve(import.meta.dirname, '../../..');
// The packages are TypeScript without a build of their own.
const built = await mkdtemp(path.join(root, 'node_modules', '.photo-bench-'));
await build({
  stdin: { contents: 'export * from "@lumacast/photo-imaging"; export * from "@lumacast/photo-model";', resolveDir: root },
  bundle: true, platform: 'node', format: 'esm', outfile: path.join(built, 'engine.mjs'), external: ['sharp', '@lumacast/photo-native', 'exif-reader', 'zod'], logLevel: 'error',
});
const { createPhotoEngine, isRawFile, neutralMaskAdjustments, neutralRecipe, startingRecipe } = await import(pathToFileURL(path.join(built, 'engine.mjs')));
await rm(built, { recursive: true });

const names = (await readdir(folder)).filter((name) => /\.(jpe?g|png|tiff?|webp)$/i.test(name) || isRawFile(name)).sort();
const at = (name) => path.join(folder, name);
const pictures = names.filter((name) => !isRawFile(name)), raws = names.filter(isRawFile);
const pixels = new Map(await Promise.all(pictures.map(async (name) => { const { width, height } = await sharp(at(name)).metadata(); return [name, width * height]; })));
const largest = pictures.toSorted((a, b) => pixels.get(b) - pixels.get(a));
const start = (name, patch = {}) => ({ ...startingRecipe(isRawFile(name)), ...patch });
const busy = {
  exposure: 0.35, contrast: 18, highlights: -45, shadows: 40, whites: 8, blacks: -10, temperature: 12, tint: -4, vibrance: 25, saturation: 5, clarity: 25, dehaze: 12, vignette: -25, straighten: 2.5,
  masks: [{ id: 'm', name: 'Middle', enabled: true, invert: false, parts: [{ op: 'add', shape: { type: 'radial', center: [0.5, 0.5], radiusX: 0.25, radiusY: 0.2, angle: 0, feather: 60 } }], adjustments: { ...neutralMaskAdjustments(), exposure: 0.6 } }],
};

const light = Float64Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
function lab(d, i) {
  const r = light[d[i]], g = light[d[i + 1]], b = light[d[i + 2]];
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047), y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b), z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function ciede2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, C = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2, G = 0.5 * (1 - Math.sqrt(C ** 7 / (C ** 7 + 25 ** 7)));
  const p1 = a1 * (1 + G), p2 = a2 * (1 + G), C1 = Math.hypot(p1, b1), C2 = Math.hypot(p2, b2);
  const hue = (a, b) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360), h1 = hue(p1, b1), h2 = hue(p2, b2), flat = C1 * C2 === 0;
  let dh = flat ? 0 : h2 - h1;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  const dL = L2 - L1, dC = C2 - C1, dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh * rad) / 2), L = (L1 + L2) / 2, Cm = (C1 + C2) / 2;
  const H = flat ? h1 + h2 : Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : (h1 + h2 + (h1 + h2 < 360 ? 360 : -360)) / 2;
  const T = 1 - 0.17 * Math.cos((H - 30) * rad) + 0.24 * Math.cos(2 * H * rad) + 0.32 * Math.cos((3 * H + 6) * rad) - 0.2 * Math.cos((4 * H - 63) * rad);
  const Sl = 1 + (0.015 * (L - 50) ** 2) / Math.sqrt(20 + (L - 50) ** 2), Sc = 1 + 0.045 * Cm, Sh = 1 + 0.015 * Cm * T;
  const Rt = -Math.sin(60 * rad * Math.exp(-(((H - 275) / 25) ** 2))) * 2 * Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7));
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + ((Rt * dC) / Sc) * (dH / Sh));
}
/** Two packed RGB pictures of one size. */
function compare(a, b) {
  let deltaE = 0, first = 0, second = 0, largest = 0;
  for (let i = 0; i < a.length; i += 3) {
    deltaE += ciede2000(lab(a, i), lab(b, i));
    first += 0.2126 * light[a[i]] + 0.7152 * light[a[i + 1]] + 0.0722 * light[a[i + 2]];
    second += 0.2126 * light[b[i]] + 0.7152 * light[b[i + 1]] + 0.0722 * light[b[i + 2]];
    for (let c = 0; c < 3; c++) largest = Math.max(largest, Math.abs(a[i + c] - b[i + c]));
  }
  return { deltaE: (deltaE / a.length) * 3, luminance: (second / first - 1) * 100, largest };
}
const rgb = (picture) => {
  const channels = picture.data.length / (picture.width * picture.height), out = Buffer.alloc(picture.width * picture.height * 3);
  for (let i = 0, j = 0; j < out.length; i += channels, j += 3) for (let c = 0; c < 3; c++) out[j + c] = picture.data[i + c];
  return out;
};
const read = (input, options = {}) => sharp(input, options).removeAlpha().toColourspace('srgb');
const scaled = async (picture, width, height) => read(rgb(picture), { raw: { width: picture.width, height: picture.height, channels: 3 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer();
const spread = (list, count) => Array.from({ length: Math.min(count, list.length) }, (_, i) => list[Math.floor((i * list.length) / Math.min(count, list.length))]);
const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
const timed = async (work) => { const from = performance.now(); await work(); return performance.now() - from; };
const row = (...cells) => process.stdout.write(`${cells.map((cell) => (typeof cell === 'number' ? cell.toFixed(cell < 20 ? 2 : 0) : cell)).join('  ')}\n`);

let engine = createPhotoEngine();

row('A1  screen against export');
for (const name of [...spread(pictures, 3), ...spread(raws, 2)]) {
  const recipe = start(name, { ...busy, sharpening: 0 }), request = { path: at(name), recipe };
  const screen = await engine.render({ ...request, maxEdge: 1600, priority: 'interactive' });
  const exported = await read(await engine.encode({ ...request, maxEdge: 1600, format: 'png' })).raw().toBuffer();
  const full = await engine.render({ ...request, priority: 'background' });
  row(' ', name, 'same size, largest difference', String(compare(rgb(screen), exported).largest), ' full size shrunk, dE2000', compare(await scaled(full, screen.width, screen.height), rgb(screen)).deltaE);
}
row('A2  without edits');
for (const name of spread(pictures, 5)) {
  const picture = await engine.render({ path: at(name), recipe: neutralRecipe() });
  const original = await sharp(at(name)).autoOrient().removeAlpha().raw().toBuffer();
  row(' ', name, 'largest difference', String(compare(original, rgb(picture)).largest));
}
for (const name of raws) {
  const camera = await sharp(await engine.embeddedPreview(at(name), 1024)).metadata();
  const picture = await engine.render({ path: at(name), recipe: start(name), maxEdge: 1024 });
  const wide = camera.width > camera.height, width = wide ? 256 : Math.round((256 * picture.width) / picture.height), height = wide ? Math.round((256 * picture.height) / picture.width) : 256;
  // The quick way to shrink a JPEG moves it by a fraction of a pixel.
  const shown = await read(await engine.embeddedPreview(at(name), 1024)).resize(width, height, { fit: 'cover', fastShrinkOnLoad: false }).raw().toBuffer();
  const { deltaE, luminance } = compare(shown, await scaled(picture, width, height));
  row(' ', name, 'against the camera: dE2000', deltaE, 'luminance %', luminance);
}
row('A3  a slider at 1600 px, median of 15, ms');
for (const name of [largest[0], raws[0]].filter(Boolean)) {
  for (const [label, key, patch] of [['exposure', 'exposure', {}], ['temperature', 'temperature', {}], ['clarity with a mask', 'clarity', { masks: busy.masks }]]) {
    const times = [];
    for (let i = 0; i <= 15; i++) times.push(await timed(() => engine.render({ path: at(name), recipe: start(name, { ...patch, [key]: (i + 1) / 4 }), maxEdge: 1600, histogram: true, priority: 'interactive' })));
    row(' ', name, label, median(times.slice(1)));
  }
}
await engine.close();

row('A4  importing and opening, ms');
engine = createPhotoEngine();
const began = performance.now();
let first = 0;
await Promise.all(names.map(async (name) => {
  await engine.inspect(at(name));
  await engine.encode({ path: at(name), recipe: start(name), format: 'jpeg', quality: 82, maxEdge: 512, draft: true });
  first ||= performance.now() - began;
}));
row(' ', `${names.length} thumbnails`, performance.now() - began, 'the first', first);
await Promise.all(names.map((name) => engine.measure(at(name))));
row('  and measured', performance.now() - began);
if (process.platform === 'linux') row('  most memory, MB', Number(/VmHWM:\s+(\d+)/.exec(await readFile('/proc/self/status', 'utf8'))[1]) / 1024);
await engine.close();
engine = createPhotoEngine();
for (const name of [...raws, ...largest.slice(0, 1)])
  row(' ', name, 'camera picture', await timed(() => engine.embeddedPreview(at(name), 1600)), 'developed', await timed(() => engine.render({ path: at(name), recipe: start(name), maxEdge: 1600, priority: 'interactive' })));

row('A5  full-size JPEG, ms');
for (const name of [...largest.slice(0, 2), ...raws]) {
  await engine.close();
  engine = createPhotoEngine();
  let size = '';
  const time = await timed(async () => { const { width, height } = await sharp(await engine.encode({ path: at(name), recipe: start(name, busy), format: 'jpeg' })).metadata(); size = `${((width * height) / 1e6).toFixed(0)} MP`; });
  row(' ', name, size, time);
}
await engine.close();
