import { access, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isDiskFull, MediaToolError, publishWithoutReplacing, safeName } from '@lumacast/media-tools';
import type { ExportEvent, ExportProblem, ExportSummary } from '../shared/api';
import type { Leftovers } from './leftovers';
import { isUnchanged, type OpenFile } from './open-files';
import { errorCode, ExportError } from './problems';
import { ExportProgress } from './progress';

export interface Produced { file: string; stem: string; extension: string }

export interface WorkContext {
  /** The files still there. Only an archive has several. */
  files: OpenFile[];
  /** An empty folder for this job, removed afterwards. */
  folder: string;
  /** This job's part of a typed size. */
  bytes?: number;
  /** All that is left of the typed size, when one file cannot get down to its part. */
  bytesLeft?: number;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface Job {
  files: OpenFile[];
  /** Expected work, against the other jobs. */
  weight: number;
  sizeWeight?: number;
  /** Set aside for its sound before the rest of a typed size is shared out. */
  soundBytes?: number;
  /** Part of the computer it keeps busy, up to 1. Jobs run together while their parts fit in 1. Left out, it runs alone. */
  room?: number;
  work: (context: WorkContext) => Promise<Produced[]>;
}

export interface ExportOptions {
  folder: string;
  totalBytes?: number;
  signal: AbortSignal;
  /** Keeps track of the folder for unfinished files, in case the app does not live to remove it. */
  leftovers?: Pick<Leftovers, 'add' | 'remove'>;
  send: (event: ExportEvent) => void;
  now?: () => number;
}

export interface ExportResult { summary: ExportSummary; /** Full paths of what was saved, for this process only. */ paths: string[] }

/** What became of one job. Put together in the order of the jobs, whichever ended first. */
interface Result { saved: string[]; failed: ExportSummary['failed']; left: string[]; paths: string[] }

export async function runExport(jobs: readonly Job[], { folder, totalBytes, signal, leftovers, send, now }: ExportOptions): Promise<ExportResult> {
  const progress = new ExportProgress(
    jobs.reduce((sum, job) => sum + job.weight, 0) || 1,
    (fraction, secondsLeft) => { if (!signal.aborted) send({ type: 'progress', fraction, secondsLeft }); }, now,
  );
  const results: Result[] = [];
  let bytesLeft = totalBytes;
  let staging: string | undefined;
  let makingStaging: Promise<string> | undefined;

  /** One for the whole export. When it cannot be made, the next file tries again. */
  function stagingFolder(): Promise<string> {
    makingStaging ??= inFolder(() => mkdtemp(path.join(folder, '.recast-')))
      .then(async (made) => {
        staging = made;
        await leftovers?.add(made);
        return made;
      }, (error: unknown) => { makingStaging = undefined; throw error; });
    return makingStaging;
  }

  async function run(job: Job, index: number): Promise<void> {
    const result: Result = results[index] = { saved: [], failed: [], left: [], paths: [] };
    const fail = (file: OpenFile, problem: ExportProblem, detail?: string) => {
      result.failed.push({ id: file.id, problem, detail });
      send({ type: 'failed', id: file.id, problem, detail });
    };
    if (signal.aborted) {
      result.left = job.files.map((file) => file.id);
      return;
    }
    const share = bytesLeft === undefined ? undefined : shareOf(bytesLeft, jobs.slice(index));
    let used = share ?? 0;
    const files: OpenFile[] = [];
    let work: string | undefined;
    const published: { name: string; path: string }[] = [];
    try {
      for (const file of job.files) {
        if (await isUnchanged(file)) files.push(file);
        else fail(file, 'moved');
      }
      if (files.length > 0) {
        for (const file of files) send({ type: 'started', id: file.id });
        work = path.join(await stagingFolder(), String(index));
        await mkdir(work);
        const produced = await job.work({
          files, folder: work, bytes: share, bytesLeft, signal, onProgress: (fraction) => progress.update(index, job.weight, fraction),
        });
        signal.throwIfAborted();
        const sizes = await Promise.all(produced.map(async ({ file }) => (await stat(file)).size));
        if (sizes.length === 0 || sizes.includes(0)) throw new ExportError('empty-result');
        for (const { file, stem, extension } of produced) {
          published.push(await inFolder(() => publishWithoutReplacing(file, folder, stem, extension, signal), signal));
        }
        used = sizes.reduce((sum, size) => sum + size, 0);
        result.paths = published.map((entry) => entry.path);
        for (const [position, file] of files.entries()) {
          result.saved.push(file.id);
          // One archive holds several files: the first stands for it, so adding up the events stays right.
          const first = position === 0;
          send({ type: 'saved', id: file.id, name: published[0]!.name, bytes: first ? used : 0, files: first ? published.length : 0 });
        }
      }
    } catch (error) {
      await Promise.all(published.map((entry) => rm(entry.path, { force: true }).catch(() => undefined)));
      if (signal.aborted) {
        const failed = new Set(result.failed.map((entry) => entry.id));
        result.left = job.files.map((file) => file.id).filter((id) => !failed.has(id));
      }
      else {
        const { problem, detail } = await explain(error, files, staging);
        for (const file of files) fail(file, problem, detail);
      }
    } finally {
      if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
    if (bytesLeft !== undefined) bytesLeft = Math.max(0, bytesLeft - used);
    progress.finish(index, job.weight);
  }

  try {
    // What a file leaves of a typed size goes to the ones after it, so those wait for it.
    await runTogether(jobs.map((job, index) => ({ room: totalBytes === undefined ? job.room ?? 1 : 1, names: resultNames(job), run: () => run(job, index) })));
  } finally {
    if (staging) await (leftovers ? leftovers.remove(staging) : rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined));
  }
  const all = <K extends keyof Result>(key: K) => results.flatMap((result) => result[key] as Result[K][number][]);
  const left = all('left');
  const summary: ExportSummary = { saved: all('saved'), failed: all('failed'), left, stopped: left.length > 0, folder: path.basename(folder) || folder };
  return { summary, paths: all('paths') };
}

interface Task { room: number; names: string[]; run: () => Promise<void> }

/** Starts the tasks in order, as many at once as there is room for. Settles when all of them have ended, even after an error. */
async function runTogether(tasks: readonly Task[]): Promise<void> {
  const running = new Map<Task, Promise<void>>();
  const errors: unknown[] = [];
  const fits = (task: Task) => {
    const others = [...running.keys()];
    return others.reduce((sum, { room }) => sum + room, task.room) < 1.001
      // Results of one name are told apart by a number, and the first file gets the plain name.
      && !others.some(({ names }) => names.some((name) => task.names.includes(name)));
  };
  for (const task of tasks) {
    while (running.size && !fits(task)) await Promise.race(running.values());
    if (errors.length) break;
    running.set(task, task.run().catch((error: unknown) => { errors.push(error); }).finally(() => running.delete(task)));
  }
  await Promise.all(running.values());
  if (errors.length) throw errors[0];
}

/** Without " (2)" at the end, which another result may be given. */
function resultNames({ files }: Job): string[] {
  return files.map(({ info }) => safeName(path.parse(info.name).name).toLowerCase().replace(/(?: \(\d+\))+$/, ''));
}

/** The first job's part of what is left. */
function shareOf(bytes: number, [job, ...later]: readonly Job[]): number {
  const sum = (of: (entry: Job) => number) => later.reduce((total, entry) => total + of(entry), of(job!));
  const sound = sum((entry) => entry.soundBytes ?? 0);
  // Too small a size to set anything aside: sound shrinks along with the picture.
  const setAside = sound < bytes / 2 ? 1 : bytes / 2 / sound;
  const weight = (entry: Job) => entry.sizeWeight ?? 1;
  return Math.max(1, Math.floor((job!.soundBytes ?? 0) * setAside + (bytes - sound * setAside) * weight(job!) / sum(weight)));
}

/** Marks a failure as the export folder's own, apart from a full disk or a stop. */
async function inFolder<T>(use: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try { return await use(); }
  catch (error) {
    if (signal?.aborted || isDiskFull(error)) throw error;
    throw new ExportError('folder', undefined, { cause: error });
  }
}

async function explain(error: unknown, files: readonly OpenFile[], staging?: string): Promise<{ problem: ExportProblem; detail?: string }> {
  if (error instanceof ExportError) return { problem: error.problem, detail: error.message || undefined };
  if (isDiskFull(error)) return { problem: 'disk-full' };
  if (error instanceof MediaToolError && error.code !== 'failed') return { problem: error.code };
  // A tool only says that it could not read or write. Find out whether a side went away.
  if (staging && await access(staging).then(() => false, () => true)) return { problem: 'folder' };
  for (const file of files) if (!await isUnchanged(file)) return { problem: 'moved' };
  if (errorCode(error) === 'EROFS') return { problem: 'folder' };
  return { problem: 'other', detail: withoutPaths(error, files, staging) };
}

/** Full paths stay in this process. */
function withoutPaths(error: unknown, files: readonly OpenFile[], staging?: string): string | undefined {
  let text = error instanceof Error ? error.message : '';
  for (const file of files) text = text.replaceAll(file.path, file.info.name);
  if (staging) text = text.replaceAll(staging, '').replaceAll(path.dirname(staging), '');
  text = text.replace(/(^|[\s'"(=])(?:[a-z]:)?[\\/][^\s'":)]*[\\/]/gi, '$1');
  return text.trim().slice(0, 300) || undefined;
}
