import type { ReadStream } from 'node:fs';
import { mkdir, open, readdir, realpath, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ChordMediaRef, ChordProject } from '../shared/project';
import type { PortableCopyProgress } from '../shared/desktop-api';
import { MAX_ADMITTED_FILE_SIZE_BYTES } from './media-scheme';
import { writeProjectFileExclusive } from './project-io';

export type PortableCopyProgressUpdate = Omit<PortableCopyProgress, 'jobId'>;
export type PortableCopyReporter = (progress: PortableCopyProgressUpdate) => void;

export interface PortableProjectCopyResult {
  projectPath: string;
  folderPath: string;
}

export interface PortableCopySource {
  path: string;
  sizeBytes: number;
}

export interface PortableProjectCopyOptions {
  id: string;
  updatedAt: string;
  sources: readonly PortableCopySource[];
  signal: AbortSignal;
  onProgress: PortableCopyReporter;
  /** Injectable for deterministic failure cleanup tests. */
  writeProject?: typeof writeProjectFileExclusive;
}

interface ProjectMediaReference {
  path: string;
  media: ChordMediaRef;
  channel: 'audio' | 'background';
}

function referencesFor(project: ChordProject): ProjectMediaReference[] {
  const refs: ProjectMediaReference[] = [];
  if (project.audio) refs.push({ channel: 'audio', path: project.audio.path, media: project.audio });
  if (project.background.kind !== 'color') {
    refs.push({ channel: 'background', path: project.background.media.path, media: project.background.media });
  }
  return refs;
}

function folded(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

/** Creates a filename component that is valid on both Windows and macOS. */
function truncatePortableComponent(value: string, maxCodePoints: number, maxUtf16Units: number, maxUtf8Bytes: number): string {
  let result = '';
  let codePoints = 0;
  let utf16Units = 0;
  let utf8Bytes = 0;
  for (const character of value) {
    const characterUtf16Units = character.length;
    const characterUtf8Bytes = Buffer.byteLength(character, 'utf8');
    if (codePoints >= maxCodePoints || utf16Units + characterUtf16Units > maxUtf16Units || utf8Bytes + characterUtf8Bytes > maxUtf8Bytes) break;
    result += character;
    codePoints += 1;
    utf16Units += characterUtf16Units;
    utf8Bytes += characterUtf8Bytes;
  }
  return result;
}

export function sanitizePortableComponent(value: string, fallback = 'Project', maxCodePoints = 120, maxUtf8Bytes = 180, maxUtf16Units = 200): string {
  let safe = value
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!safe || safe === '.' || safe === '..') safe = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:$|\.)/i.test(safe)) safe = `_${safe}`;
  return truncatePortableComponent(safe, maxCodePoints, maxUtf16Units, maxUtf8Bytes).replace(/[. ]+$/g, '') || fallback;
}

function portableMediaName(sourcePath: string, used: Set<string>): string {
  const original = path.basename(sourcePath);
  const extension = path.extname(original);
  // Leave room for extensions and collision suffixes within Windows' 255
  // UTF-16-unit filename component limit, including supplementary characters.
  const stem = sanitizePortableComponent(extension ? original.slice(0, -extension.length) : original, 'Media', 96, 180, 200);
  const safeExtension = extension.replace(/[^.a-zA-Z0-9_-]/g, '_').slice(0, 24);
  let candidate = `${stem}${safeExtension}`;
  let suffix = 2;
  while (used.has(folded(candidate))) {
    candidate = `${stem} (${suffix})${safeExtension}`;
    suffix += 1;
  }
  used.add(folded(candidate));
  return candidate;
}

export function allocatePortableMediaNames(sourcePaths: readonly string[]): string[] {
  const used = new Set<string>();
  return sourcePaths.map((sourcePath) => portableMediaName(sourcePath, used));
}

async function createUniquePackageDirectory(parent: string, title: string): Promise<string> {
  const baseName = `${sanitizePortableComponent(title, 'Project', 100, 160, 200)} (Portable)`;
  const existing = new Set((await readdir(parent)).map(folded));

  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const name = suffix === 1 ? baseName : `${baseName} (${suffix})`;
    const key = folded(name);
    if (existing.has(key)) continue;
    const candidate = path.join(parent, name);
    try {
      await mkdir(candidate, { recursive: false });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        existing.add(key);
        continue;
      }
      throw error;
    }

    // A case-sensitive destination could gain a case-only alias between the
    // directory listing and mkdir. Recheck before creating any package files.
    let names: string[];
    try {
      names = await readdir(parent);
    } catch (error) {
      await rmdir(candidate).catch(() => {});
      throw error;
    }
    if (names.filter((entry) => folded(entry) === key).length === 1) return candidate;
    await rmdir(candidate);
    existing.add(key);
  }
  throw new Error('Could not find an unused folder name for the portable copy.');
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const error = new Error('Portable copy cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function removeOwnedOutput(
  ownedFiles: string[],
  mediaDirectory: string,
  mediaDirectoryCreated: boolean,
  packagePath: string,
): Promise<void> {
  const failures: string[] = [];
  for (const filePath of ownedFiles.reverse()) {
    try { await unlink(filePath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${filePath}: ${messageOf(error)}`);
    }
  }
  if (mediaDirectoryCreated) {
    try { await rmdir(mediaDirectory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${mediaDirectory}: ${messageOf(error)}`);
    }
  }
  try { await rmdir(packagePath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${packagePath}: ${messageOf(error)}`);
  }
  if (failures.length > 0) {
    throw new Error(`Could not fully remove the incomplete portable copy at ${packagePath}. Remove the remaining files manually: ${failures.join('; ')}`);
  }
}

function copyProjectWithPaths(project: ChordProject, id: string, updatedAt: string, paths: Map<string, string>): ChordProject {
  const audio = project.audio ? { ...project.audio, path: paths.get(project.audio.path)! } : null;
  const background = project.background.kind === 'color'
    ? project.background
    : { ...project.background, media: { ...project.background.media, path: paths.get(project.background.media.path)! } };
  return { ...project, id, updatedAt, audio, background };
}

async function copyOneSource(
  sourcePath: string,
  expectedSize: number,
  destination: string,
  options: PortableProjectCopyOptions,
  onCopiedBytes: (bytes: number) => void,
  onTargetCreated: () => void,
): Promise<number> {
  const canonicalSource = await realpath(sourcePath);
  const source = await open(canonicalSource, 'r');
  let target: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const before = await source.stat();
    if (!before.isFile()) throw new Error(`Media is not a regular file: ${sourcePath}`);
    if (before.size > MAX_ADMITTED_FILE_SIZE_BYTES) {
      throw new Error(`Media exceeds the ${MAX_ADMITTED_FILE_SIZE_BYTES} byte limit: ${sourcePath}`);
    }
    if (before.size !== expectedSize) {
      throw new Error(`Media changed after it was validated: ${sourcePath}`);
    }

    target = await open(destination, 'wx', 0o666);
    onTargetCreated();
    // Keep the source descriptor open so the post-copy fstat verifies the
    // same inode we streamed. Suppress close because the pipeline otherwise
    // waits for a close event that `autoClose: false` deliberately omits.
    const input: ReadStream = source.createReadStream({ autoClose: false, emitClose: false });
    const output = target.createWriteStream();
    let copied = 0;
    const tally = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        copied += chunk.byteLength;
        if (copied > before.size || copied > MAX_ADMITTED_FILE_SIZE_BYTES) {
          callback(new Error(`Media changed while it was being copied: ${sourcePath}`));
          return;
        }
        onCopiedBytes(chunk.byteLength);
        callback(null, chunk);
      },
    });
    await pipeline(input, tally, output, { signal: options.signal });
    const after = await source.stat();
    if (copied !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error(`Media changed while it was being copied: ${sourcePath}`);
    }
    return copied;
  } finally {
    if (target) await target.close().catch(() => {});
    await source.close().catch(() => {});
  }
}

/** Copies the project snapshot and all referenced media into a new, movable folder. */
export async function createPortableProjectCopy(
  parentDirectory: string,
  project: ChordProject,
  options: PortableProjectCopyOptions,
): Promise<PortableProjectCopyResult> {
  const parent = await realpath(parentDirectory);
  if (!(await stat(parent)).isDirectory()) throw new Error('Choose a folder for the portable project copy.');
  assertNotAborted(options.signal);

  const references = referencesFor(project);
  const expectedSizes = new Map(options.sources.map((source) => [source.path, source.sizeBytes]));
  const packagePath = await createUniquePackageDirectory(parent, project.title);
  const mediaDirectory = path.join(packagePath, 'Media');
  const ownedFiles: string[] = [];
  let mediaDirectoryCreated = false;
  let committed = false;

  try {
    await mkdir(mediaDirectory, { recursive: false });
    mediaDirectoryCreated = true;
    const uniqueReferences: Array<{ canonicalPath: string; path: string; sizeBytes: number }> = [];
    const pathKeys = new Map<string, string>();
    const canonicalByPath = new Map<string, string>();
    const paths = new Map<string, string>();

    for (const reference of references) {
      assertNotAborted(options.signal);
      const expectedSize = expectedSizes.get(reference.path);
      if (expectedSize === undefined) throw new Error(`Media was not validated for copying: ${reference.media.name}`);
      const canonical = await realpath(reference.path);
      const key = canonical.normalize('NFC');
      canonicalByPath.set(reference.path, key);
      const existing = pathKeys.get(key);
      if (existing) {
        continue;
      }
      uniqueReferences.push({ canonicalPath: canonical, path: reference.path, sizeBytes: expectedSize });
      pathKeys.set(key, reference.path);
    }

    const outputNames = allocatePortableMediaNames(uniqueReferences.map((reference) => reference.path));
    const files = uniqueReferences.map((reference, index) => ({
      ...reference,
      outputPath: path.join(mediaDirectory, outputNames[index]!),
    }));
    const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    let bytesCopied = 0;
    let filesCopied = 0;
    let lastProgressAt = 0;
    options.onProgress({
      phase: files.length > 0 ? 'copying' : 'writing-project',
      bytesCopied,
      bytesTotal: totalBytes,
      filesCopied,
      filesTotal: files.length,
      currentFile: files[0] ? path.basename(files[0].outputPath) : null,
    });

    for (const file of files) {
      assertNotAborted(options.signal);
      await copyOneSource(file.canonicalPath, file.sizeBytes, file.outputPath, options, (chunkBytes) => {
        bytesCopied += chunkBytes;
        const now = Date.now();
        if (now - lastProgressAt >= 100 || bytesCopied === totalBytes) {
          lastProgressAt = now;
          options.onProgress({
            phase: 'copying', bytesCopied, bytesTotal: totalBytes, filesCopied,
            filesTotal: files.length, currentFile: path.basename(file.outputPath),
          });
        }
      }, () => ownedFiles.push(file.outputPath));
      filesCopied += 1;
      options.onProgress({
        phase: 'copying', bytesCopied, bytesTotal: totalBytes, filesCopied,
        filesTotal: files.length, currentFile: filesCopied < files.length ? path.basename(files[filesCopied]!.outputPath) : null,
      });
      for (const reference of references) {
        if (canonicalByPath.get(reference.path) === file.canonicalPath.normalize('NFC')) {
          paths.set(reference.path, file.outputPath);
        }
      }
    }

    assertNotAborted(options.signal);
    options.onProgress({
      phase: 'writing-project', bytesCopied, bytesTotal: totalBytes, filesCopied,
      filesTotal: files.length, currentFile: null,
    });
    const portableProject = copyProjectWithPaths(project, options.id, options.updatedAt, paths);
    const projectPath = path.join(packagePath, `${sanitizePortableComponent(project.title)}.lumachord`);
    await (options.writeProject ?? writeProjectFileExclusive)(projectPath, portableProject, () => ownedFiles.push(projectPath));
    assertNotAborted(options.signal);
    committed = true;
    return { folderPath: packagePath, projectPath };
  } catch (error) {
    if (!committed) {
      try {
        // Remove only exact paths created by this operation. A directory that
        // another process populated remains in place and its path is reported.
        await removeOwnedOutput(ownedFiles, mediaDirectory, mediaDirectoryCreated, packagePath);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `${messageOf(error)} ${messageOf(cleanupError)}`, { cause: cleanupError });
      }
    }
    throw error;
  }
}

interface PortableCopyJob {
  controller: AbortController;
  promise: Promise<unknown>;
}

/** One window's copy jobs; retiring the window aborts and drains owned copies. */
export class PortableCopyJobRegistry {
  private readonly jobs = new Map<string, PortableCopyJob>();
  private retired = false;
  private retirement: Promise<void> | null = null;

  constructor(private readonly emitProgress: (progress: PortableCopyProgress) => void) {}

  run<T>(
    jobId: string,
    work: (signal: AbortSignal, report: PortableCopyReporter) => Promise<T>,
  ): Promise<T> {
    if (this.retired) return Promise.reject(new Error('The window is closing.'));
    if (this.jobs.size > 0) return Promise.reject(new Error('A portable copy is already in progress.'));
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => work(controller.signal, (progress) => {
      if (controller.signal.aborted) return;
      try { this.emitProgress({ jobId, ...progress }); } catch { /* A retired renderer cannot receive progress. */ }
    }));
    const job = { controller, promise };
    this.jobs.set(jobId, job);
    return promise.finally(() => {
      if (this.jobs.get(jobId) === job) this.jobs.delete(jobId);
    });
  }

  cancel(jobId: string): void {
    this.jobs.get(jobId)?.controller.abort();
  }

  retire(): Promise<void> {
    if (this.retirement) return this.retirement;
    this.retired = true;
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    this.retirement = Promise.allSettled(jobs.map((job) => job.promise)).then(() => {});
    return this.retirement;
  }
}
