import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addSlide, addSlideImage, addSlideTextBox, createPresentation, getSlideLayouts, inches, savePresentation } from '@office-kit/pptx';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PresentationImporter, runPresentationWorker } from '../../../packages/stream-host/src/presentation-import';
import { renderPresentation, type PresentationRenderRequest } from '../../../packages/stream-host/src/presentation-render';

vi.mock('electron', () => ({ dialog: {} }));

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'presentation-import-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const box = { x: inches(1), y: inches(1), w: inches(4), h: inches(2) };

/** One slide per entry: plain text, a photo, a TIFF picture, a damaged one, or one kept outside the file. */
async function powerPoint(slides: Array<'text' | 'photo' | 'tiff' | 'damaged' | 'linked'>): Promise<string> {
  const presentation = createPresentation();
  const layout = getSlideLayouts(presentation)[0]!;
  const photo = sharp({ create: { width: 64, height: 36, channels: 3, background: '#336699' } });
  for (const kind of slides) {
    const slide = addSlide(presentation, { layout });
    if (kind === 'text') { addSlideTextBox(slide, { ...box, text: 'Welcome' }); continue; }
    const format = kind === 'photo' ? 'jpeg' : 'tiff';
    addSlideImage(slide, kind === 'damaged' ? Buffer.from('II*\0') : await photo.clone().toFormat(format).toBuffer(), { ...box, format });
  }
  const file = path.join(directory, 'Sunday.pptx');
  const files = unzipSync(await savePresentation(presentation));
  for (const [index, kind] of slides.entries()) {
    const name = `ppt/slides/slide${index + 1}.xml`;
    if (kind === 'linked') files[name] = strToU8(strFromU8(files[name]!).replace('r:embed=', 'r:link='));
  }
  await writeFile(file, zipSync(files));
  return file;
}

const inProcess = (async (_worker: string, request: PresentationRenderRequest, options: { onSlide?: (total: number) => void }) =>
  renderPresentation(request, options.onSlide)) as typeof runPresentationWorker;

function importer(dependencies: ConstructorParameters<typeof PresentationImporter>[3]) {
  const send = vi.fn();
  const window = { isDestroyed: () => false, once: vi.fn(), removeListener: vi.fn(), webContents: { send } };
  const assets = {
    importCollectionBundleAsset: vi.fn(async (extension: string, _kind: string, source: string) => `${path.basename(source, `.${extension}`)}`),
    removeCollectionBundleAsset: vi.fn(async () => undefined),
  };
  return { send, assets, presentations: new PresentationImporter(assets as never, () => window as never, 'worker.js', dependencies) };
}

it('shares the slides between workers, keeps their order and reports each finished slide', async () => {
  const { presentations, send } = importer({ runWorker: inProcess, workers: 2 });
  const presentation = await presentations.importDroppedFile(await powerPoint(['text', 'photo', 'text', 'photo', 'text']));
  expect(presentation).toEqual({
    name: 'Sunday',
    slides: [
      { assetId: 'slide-001', assetExtension: 'png', name: 'Slide 1' },
      { assetId: 'slide-002', assetExtension: 'jpg', name: 'Slide 2' },
      { assetId: 'slide-003', assetExtension: 'png', name: 'Slide 3' },
      { assetId: 'slide-004', assetExtension: 'jpg', name: 'Slide 4' },
      { assetId: 'slide-005', assetExtension: 'png', name: 'Slide 5' },
    ],
  });
  expect(send.mock.calls.map(([, progress]) => progress)).toEqual([{ done: 0, total: 0 }, ...[1, 2, 3, 4, 5].map((done) => ({ done, total: 5 }))]);
});

it('imports the other slides and names the one with a visual it cannot draw', async () => {
  const { presentations } = importer({ runWorker: inProcess, workers: 1 });
  const presentation = await presentations.importDroppedFile(await powerPoint(['text', 'linked', 'photo', 'damaged']));
  expect(presentation.slides).toHaveLength(4);
  expect(presentation.incompleteSlides).toEqual([2, 4]);
});

it('leaves the missing visual out instead of showing a placeholder box', async () => {
  const output = path.join(directory, 'slides');
  const [slide] = await renderPresentation({ sourcePath: await powerPoint(['linked']), outputDirectory: output });
  const { channels } = await sharp(await readFile(slide!.path)).stats();
  expect(channels.every(({ min }) => min === 255)).toBe(true);
});

it('draws a TIFF picture', async () => {
  const [slide] = await renderPresentation({ sourcePath: await powerPoint(['tiff']), outputDirectory: path.join(directory, 'slides') });
  expect(slide!.incomplete).toBeUndefined();
  const { channels } = await sharp(await readFile(slide!.path)).stats();
  expect(channels[0]!.min).toBeLessThan(70);
});

it('stops the other workers and removes copied slides when one fails', async () => {
  const signals: AbortSignal[] = [];
  const runWorker = (async (_worker: string, request: PresentationRenderRequest, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    if (request.part!.index === 1) throw new Error('The converter stopped.');
    return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('canceled'))); });
  }) as never;
  const { presentations, assets } = importer({ runWorker, workers: 3 });
  await expect(presentations.importDroppedFile(await powerPoint(['text']))).rejects.toThrow('The converter stopped.');
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(assets.importCollectionBundleAsset).not.toHaveBeenCalled();
});

it('keeps converting a long presentation while slides keep arriving, and stops one that hangs', async () => {
  const worker = path.join(directory, 'worker.cjs');
  await writeFile(worker, `const { parentPort, workerData } = require('worker_threads'); let done = 0;
    const timer = setInterval(() => { done += 1; if (done <= workerData.count) parentPort.postMessage({ total: 9 });
      else if (workerData.finishes) { clearInterval(timer); parentPort.postMessage({ ok: true, slides: [] }); } }, 100);`);
  const onSlide = vi.fn();
  // Nine slides take 900 ms in all: longer than the 600 ms allowed for any one of them.
  await expect(runPresentationWorker(worker, { count: 9, finishes: true } as never, { timeoutMs: 600, onSlide })).resolves.toEqual([]);
  expect(onSlide).toHaveBeenCalledTimes(9);
  await expect(runPresentationWorker(worker, { count: 1, finishes: false } as never, { timeoutMs: 300 })).rejects.toThrow('took too long');
});
