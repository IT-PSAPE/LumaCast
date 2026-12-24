import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { dialog, type BrowserWindow } from 'electron';
import { IPC_CHANNELS, type ImportedPresentation, type PresentationProgress, type SlideshowImage } from '@lumacast/stream-model';
import type { MediaAssetStore } from './media-assets';
import { MAX_PRESENTATION_SLIDES, PRESENTATION_EXTENSIONS, validatePresentationFile, type PresentationRenderRequest, type RenderedPresentationSlide } from './presentation-render';

/** Slides take as long as they take; only a converter that finishes none for this long has stopped. */
const MAX_SLIDE_TIME_MS = 60_000;
const MAX_WORKERS = 3;
const MAX_PAGE_BYTES = 16 * 1024 * 1024;
const SLIDE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg']);
const CANCELED_MESSAGE = 'Presentation import was canceled.';
const TIMED_OUT_MESSAGE = 'A slide took too long to convert. Export the presentation as a PDF and import that file.';

export interface PresentationWorkerOptions {
  /** How long to wait for the next finished slide. */
  timeoutMs: number;
  signal?: AbortSignal;
  onSlide?: (total: number) => void;
}

/** Half the processors at most, so a presentation can be added while the app is live. */
function presentationWorkerCount(): number {
  return Math.max(1, Math.min(MAX_WORKERS, Math.floor(os.availableParallelism() / 2)));
}

/** Resolves only after the worker has stopped, so temporary-file cleanup cannot race conversion. */
export function runPresentationWorker(workerPath: string, request: PresentationRenderRequest, options: PresentationWorkerOptions): Promise<RenderedPresentationSlide[]> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(new Error(CANCELED_MESSAGE)); return; }
    const worker = new Worker(workerPath, {
      workerData: request,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    let settled = false;
    const finish = (error: Error | null, slides?: RenderedPresentationSlide[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', canceled);
      void worker.terminate().catch(() => undefined).then(() => {
        worker.removeAllListeners();
        if (error) reject(error);
        else resolve(slides!);
      });
    };
    const canceled = () => finish(new Error(CANCELED_MESSAGE));
    const timer = setTimeout(() => finish(new Error(TIMED_OUT_MESSAGE)), Math.min(MAX_SLIDE_TIME_MS, Math.max(1, options.timeoutMs)));
    options.signal?.addEventListener('abort', canceled, { once: true });
    worker.on('message', (message: unknown) => {
      const reply = message as { ok?: unknown; error?: unknown; slides?: unknown; total?: unknown } | null;
      if (typeof reply?.total === 'number') {
        timer.refresh();
        if (!settled) options.onSlide?.(reply.total);
      } else if (reply?.ok === true && Array.isArray(reply.slides)) finish(null, reply.slides as RenderedPresentationSlide[]);
      else finish(new Error(typeof reply?.error === 'string' ? reply.error.slice(0, 1024) : 'The presentation could not be converted.'));
    });
    worker.once('error', () => finish(new Error('The presentation converter stopped unexpectedly. Try a smaller or simplified presentation.')));
    worker.once('exit', () => finish(new Error('The presentation converter stopped before completing the import.')));
  });
}

/** Shares the slides between workers. Settles only after all of them have stopped. */
async function convertPresentation(
  runWorker: typeof runPresentationWorker,
  workerPath: string,
  request: PresentationRenderRequest,
  { workers, timeoutMs, signal, onProgress }: { workers: number; timeoutMs: number; signal: AbortSignal; onProgress: (progress: PresentationProgress) => void },
): Promise<RenderedPresentationSlide[]> {
  const stop = new AbortController();
  const stopAll = () => stop.abort();
  signal.addEventListener('abort', stopAll, { once: true });
  if (signal.aborted) stopAll();
  let done = 0;
  const failures: unknown[] = [];
  try {
    const parts = await Promise.all(Array.from({ length: workers }, (_, index) => runWorker(workerPath, { ...request, part: { index, count: workers } }, {
      timeoutMs, signal: stop.signal, onSlide: (total) => onProgress({ done: ++done, total }),
    }).catch((error: unknown) => {
      failures.push(error);
      stopAll();
      return [];
    })));
    if (failures.length > 0) throw failures[0];
    return parts.flat().sort((a, b) => a.index - b.index);
  } finally { signal.removeEventListener('abort', stopAll); }
}

export interface PresentationImporterDependencies {
  dialogs?: Pick<typeof dialog, 'showOpenDialog'>;
  runWorker?: typeof runPresentationWorker;
  fontDirectory?: string;
  timeoutMs?: number;
  workers?: number;
}

export class PresentationImporter {
  private importing = false;

  constructor(
    private readonly mediaAssets: Pick<MediaAssetStore, 'importCollectionBundleAsset' | 'removeCollectionBundleAsset'>,
    private readonly getWindow: () => BrowserWindow | null,
    private readonly workerPath: string,
    private readonly dependencies: PresentationImporterDependencies = {},
  ) {}

  async chooseAndImport(): Promise<ImportedPresentation | null> {
    if (this.importing) throw new Error('A presentation is already being imported.');
    const window = this.getWindow();
    if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
    this.importing = true;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    window.once('closed', cancel);
    const imported: SlideshowImage[] = [];
    try {
      const selected = await (this.dependencies.dialogs ?? dialog).showOpenDialog(window, {
        title: 'Add presentation',
        properties: ['openFile'],
        filters: [{ name: 'Presentations', extensions: [...PRESENTATION_EXTENSIONS] }],
      });
      if (selected.canceled || !selected.filePaths[0]) return null;
      if (abort.signal.aborted || window.isDestroyed()) throw new Error(CANCELED_MESSAGE);
      return await this.importPath(selected.filePaths[0], window, abort.signal, imported);
    } finally {
      window.removeListener('closed', cancel);
      this.importing = false;
    }
  }

  async importDroppedFile(sourcePath: string): Promise<ImportedPresentation> {
    if (this.importing) throw new Error('A presentation is already being imported.');
    const window = this.getWindow();
    if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
    this.importing = true;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    window.once('closed', cancel);
    const imported: SlideshowImage[] = [];
    try {
      return await this.importPath(sourcePath, window, abort.signal, imported);
    } finally {
      window.removeListener('closed', cancel);
      this.importing = false;
    }
  }

  private async importPath(sourcePath: string, window: BrowserWindow, signal: AbortSignal, imported: SlideshowImage[]): Promise<ImportedPresentation> {
    let temporaryDirectory: string | undefined;
    try {
      await validatePresentationFile(sourcePath);
      const onProgress = (progress: PresentationProgress) => { if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.presentationProgress, progress); };
      onProgress({ done: 0, total: 0 });
      temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-presentation-'));
      const pages = await convertPresentation(this.dependencies.runWorker ?? runPresentationWorker, this.workerPath, {
        sourcePath,
        outputDirectory: temporaryDirectory,
        fontDirectory: this.dependencies.fontDirectory,
      }, {
        workers: this.dependencies.workers ?? presentationWorkerCount(),
        timeoutMs: this.dependencies.timeoutMs ?? MAX_SLIDE_TIME_MS,
        signal,
        onProgress,
      });
      if (pages.length < 1 || pages.length > MAX_PRESENTATION_SLIDES) throw new Error('The presentation must contain between 1 and 100 slides.');
      const realOutputDirectory = await realpath(temporaryDirectory);
      for (const page of pages) {
        if (signal.aborted || window.isDestroyed()) throw new Error(CANCELED_MESSAGE);
        const extension = typeof page?.path === 'string' ? path.extname(page.path).slice(1) : '';
        if (typeof page?.name !== 'string' || !SLIDE_EXTENSIONS.has(extension)) {
          throw new Error('The presentation converter returned an invalid slide.');
        }
        const [file, resolved] = await Promise.all([lstat(page.path), realpath(page.path)]);
        if (!file.isFile() || file.isSymbolicLink() || file.size < 1 || file.size > MAX_PAGE_BYTES || path.dirname(resolved) !== realOutputDirectory) {
          throw new Error('The presentation converter returned an invalid slide.');
        }
        const assetId = await this.mediaAssets.importCollectionBundleAsset(extension, 'image', resolved);
        imported.push({ assetId, assetExtension: extension, name: page.name.slice(0, 120) || `Slide ${imported.length + 1}` });
      }
      if (signal.aborted || window.isDestroyed()) throw new Error(CANCELED_MESSAGE);
      const incompleteSlides = pages.flatMap((page, index) => page.incomplete ? [index + 1] : []);
      return {
        name: path.basename(sourcePath, path.extname(sourcePath)).slice(0, 120),
        slides: imported,
        ...(incompleteSlides.length > 0 ? { incompleteSlides } : {}),
      };
    } catch (error) {
      await Promise.all(imported.map(({ assetId, assetExtension }) => this.mediaAssets.removeCollectionBundleAsset(assetId, assetExtension, 'image')));
      throw error;
    } finally {
      if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
}
