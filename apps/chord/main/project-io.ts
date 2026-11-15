// Project file IO: reading/writing `.lumachord` files (delegated to the
// shared project schema for parsing/serializing), plus the recent-projects
// list persisted alongside them. Ordinary saves use a temporary file and
// rename. Portable copies publish a new path exclusively, with a copy
// fallback on filesystems without hard-link support. See ADR-0142.
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, link, mkdir, open, readFile, rename, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { parseProjectFile, serializeProject } from '../shared/project-schema';
import {
  PROJECT_FILE_EXTENSION,
  type ChordProject,
  type ProjectDocument,
  type RecentProject,
} from '../shared/project';

/** electron dialog `filters` for opening/saving a `.lumachord` file. */
export const PROJECT_DIALOG_FILTERS = [
  { name: 'LumaChord Project', extensions: [PROJECT_FILE_EXTENSION] },
];

const MAX_RECENT_PROJECTS = 10;
const NO_HARD_LINKS = new Set(['EACCES', 'EPERM', 'EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL']);

export interface ExclusivePublishOperations {
  link(source: string, destination: string): Promise<void>;
  copy(source: string, destination: string): Promise<void>;
}

/** Creates a destination name exclusively, falling back where hard links are unsupported. */
export async function publishFileNoReplace(
  source: string,
  destination: string,
  operations: ExclusivePublishOperations = {
    link: (from, to) => link(from, to),
    copy: (from, to) => copyFile(from, to, fsConstants.COPYFILE_EXCL),
  },
): Promise<void> {
  try {
    await operations.link(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!NO_HARD_LINKS.has(code ?? '')) throw error;
    // COPYFILE_EXCL never replaces a file. Node also attempts to remove a
    // partial destination after a reported copy error; ownership is granted
    // to callers only when this promise resolves.
    await operations.copy(source, destination);
  }
}

async function writeFileAtomically(filePath: string, contents: string): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp-${randomUUID()}`);
  try {
    await writeFile(tmpPath, contents, 'utf8');
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/** Publishes a fully written project without replacing any existing path. */
async function writeFileAtomicallyExclusive(
  filePath: string,
  contents: string,
  onPublished: () => void,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp-${randomUUID()}`);
  let temporaryCreated = false;
  let file: FileHandle | null = null;
  let failed = false;
  let failure: unknown;
  const cleanupErrors: unknown[] = [];

  try {
    file = await open(tmpPath, 'wx', 0o666);
    temporaryCreated = true;
    await file.writeFile(contents, 'utf8');
    await file.sync();
    await file.close();
    file = null;
    // A hard link publishes atomically where supported; removable volumes
    // without hard links get an exclusive copy instead of a failed package.
    await publishFileNoReplace(tmpPath, filePath);
    onPublished();
  } catch (error) {
    failed = true;
    failure = error;
  }

  if (file) {
    try { await file.close(); } catch (error) { cleanupErrors.push(error); }
  }
  if (temporaryCreated) {
    try { await unlink(tmpPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cleanupErrors.push(error);
    }
  }

  if (failed || cleanupErrors.length > 0) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    const cleanup = cleanupErrors.length > 0
      ? ` Could not remove the temporary project file ${tmpPath}: ${cleanupErrors.map((error) => error instanceof Error ? error.message : String(error)).join('; ')}`
      : '';
    throw new Error(`Could not publish project ${filePath}${failed ? `: ${reason}` : '.'}${cleanup}`, { cause: failure ?? cleanupErrors[0] });
  }
}

/** Stored form: a forward-slash relative path when the media lives inside the project's folder, else the absolute path. */
export function toStoredMediaPath(mediaPath: string, projectFilePath: string): string {
  if (!path.isAbsolute(mediaPath)) return mediaPath;
  const dir = path.dirname(projectFilePath);
  const relative = path.relative(dir, mediaPath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return mediaPath;
  return relative.split(path.sep).join('/');
}

/** In-memory form: always absolute, resolving a stored relative path against the project's folder. */
export function fromStoredMediaPath(storedPath: string, projectFilePath: string): string {
  if (path.isAbsolute(storedPath) || path.win32.isAbsolute(storedPath)) return storedPath;
  return path.resolve(path.dirname(projectFilePath), ...storedPath.split('/'));
}

function mapMediaPaths(project: ChordProject, map: (mediaPath: string) => string): ChordProject {
  return {
    ...project,
    audio: project.audio ? { ...project.audio, path: map(project.audio.path) } : null,
    background: project.background.kind === 'color'
      ? project.background
      : { ...project.background, media: { ...project.background.media, path: map(project.background.media.path) } },
  };
}

export async function readProjectFile(filePath: string): Promise<ProjectDocument> {
  const text = await readFile(filePath, 'utf8');
  const project = mapMediaPaths(parseProjectFile(text), (mediaPath) => fromStoredMediaPath(mediaPath, filePath));
  return { project, path: filePath };
}

export async function writeProjectFile(filePath: string, project: ChordProject): Promise<void> {
  const stored = mapMediaPaths(project, (mediaPath) => toStoredMediaPath(mediaPath, filePath));
  await writeFileAtomically(filePath, serializeProject(stored));
}

/** Same project serialization as `writeProjectFile`, but never replaces an existing file. */
export async function writeProjectFileExclusive(
  filePath: string,
  project: ChordProject,
  onPublished: () => void = () => {},
): Promise<void> {
  const stored = mapMediaPaths(project, (mediaPath) => toStoredMediaPath(mediaPath, filePath));
  await writeFileAtomicallyExclusive(filePath, serializeProject(stored), onPublished);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function isRecentProjectShape(value: unknown): value is RecentProject {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.path === 'string' &&
    typeof candidate.title === 'string' &&
    typeof candidate.openedAt === 'string'
  );
}

/**
 * `<userData>/recent-projects.json`: at most `MAX_RECENT_PROJECTS` entries,
 * newest first, deduped by path. `list()` drops entries whose file no longer
 * exists (and persists the pruned list back), so a moved/deleted project
 * silently falls out of Open Recent instead of erroring when clicked.
 */
export class RecentProjectsStore {
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  // A list can prune the file too. Keep every read/modify/write on the same
  // queue so a delayed prune cannot overwrite a newly opened project.
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation);
    this.pending = next.then(() => {}, () => {});
    return next;
  }

  list(): Promise<RecentProject[]> {
    return this.enqueue(() => this.readList());
  }

  private async readList(): Promise<RecentProject[]> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];

    const candidates = parsed.filter(isRecentProjectShape);
    const survivors: RecentProject[] = [];
    for (const entry of candidates) {
      if (await fileExists(entry.path)) survivors.push(entry);
    }

    if (survivors.length !== candidates.length) {
      await this.save(survivors);
    }
    return survivors;
  }

  /** Adds/moves `entry` to the front, deduped by path, capped at 10. */
  push(entry: RecentProject): Promise<RecentProject[]> {
    const opened = { ...entry };
    return this.enqueue(async () => {
      const current = await this.readList();
      const deduped = current.filter((item) => item.path !== opened.path);
      const next = [opened, ...deduped].slice(0, MAX_RECENT_PROJECTS);
      await this.save(next);
      return next;
    });
  }

  private async save(entries: RecentProject[]): Promise<void> {
    await writeFileAtomically(this.filePath, JSON.stringify(entries, null, 2));
  }
}

/** Reads a UTF-8 text file, rejecting anything over `maxBytes` without
 *  reading its full contents into memory first. Used for cue-file imports,
 *  which are admitted media but must also stay small. */
export async function readTextFileWithLimit(filePath: string, maxBytes: number): Promise<string> {
  const stats = await stat(filePath);
  if (stats.size > maxBytes) {
    throw new Error(`File exceeds the ${maxBytes} byte limit: ${filePath}`);
  }
  return readFile(filePath, 'utf8');
}

export async function writeTextFile(filePath: string, text: string): Promise<void> {
  await writeFileAtomically(filePath, text);
}
