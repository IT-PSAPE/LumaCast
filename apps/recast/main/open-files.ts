import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SourceTracks } from '@lumacast/media-tools';
import { FILE_LIMIT, type FileInfo, type Intake } from '../shared/api';
import { kindFor } from '../shared/kinds';
import { errorCode, FileError } from './problems';
import { Lane } from './work';

export interface OpenFile {
  id: string;
  path: string;
  /** Milliseconds since 1970. With the size, it shows whether the file changed. */
  modified: number;
  info: FileInfo;
  /** What FFmpeg reads from a video or sound, found once when it is opened. */
  tracks?: SourceTracks;
  /** Ends when the file is removed or replaced, and takes its unfinished work along. */
  closed: AbortController;
}

export type Inspect = (file: OpenFile) => Promise<{ info: Partial<FileInfo>; tracks?: SourceTracks }>;

export async function isUnchanged(file: OpenFile): Promise<boolean> {
  try {
    const found = await stat(file.path);
    return found.isFile() && found.size === file.info.bytes && found.mtimeMs === file.modified;
  } catch { return false; }
}

export class OpenFiles {
  private readonly files = new Map<string, OpenFile>();
  /** What was known about a file before it moved. */
  private readonly before = new Map<string, FileInfo>();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly inspect: Inspect, private readonly onClosed: (id: string) => void) {}

  get(id: string): OpenFile | undefined { return this.files.get(id); }

  /** Changes to the list happen one after another, so two drops cannot open a file twice or pass the limit. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.catch(() => undefined);
    return result;
  }

  /** With `replacing`, the window removes the files open now afterwards, so they do not count towards the limit. */
  add(paths: readonly string[], replacing = false): Promise<Intake> {
    return this.inTurn(async () => {
      const intake: Intake = { files: [], tooMany: 0, folders: 0, unreadable: [], alreadyOpen: [] };
      const openPaths = new Map([...this.files.values()].map((file) => [file.path, file]));
      const added: OpenFile[] = [];
      const alreadyOpen = new Set<OpenFile>();
      const changed: OpenFile[] = [];
      for (const chosen of paths) {
        const name = path.basename(chosen);
        try {
          const canonical = await realpath(chosen);
          const known = openPaths.get(canonical);
          if (known) {
            if (added.includes(known) || alreadyOpen.has(known)) continue;
            const file = await isUnchanged(known) && known.info.problem?.code !== 'moved' ? known : await this.renew(known);
            if (file !== known) changed.push(file);
            openPaths.set(canonical, file);
            alreadyOpen.add(file);
            continue;
          }
          const found = await stat(canonical);
          if (found.isDirectory()) intake.folders += 1;
          else if (!found.isFile()) intake.unreadable.push(name);
          else if ((replacing ? added.length + alreadyOpen.size : this.files.size) >= FILE_LIMIT) intake.tooMany += 1;
          else {
            const file = describe(randomUUID(), canonical, name, found.size, found.mtimeMs);
            openPaths.set(canonical, file);
            this.files.set(file.id, file);
            added.push(file);
          }
        } catch { intake.unreadable.push(name); }
      }
      await this.read([...added, ...changed]);
      intake.files = added.map((file) => file.info);
      intake.alreadyOpen = [...alreadyOpen].map((file) => file.info);
      return intake;
    });
  }

  remove(ids: readonly string[]) {
    for (const id of ids) {
      this.files.get(id)?.closed.abort(new Error('The file was removed.'));
      this.files.delete(id);
      this.before.delete(id);
      this.onClosed(id);
    }
  }

  /** Closes every file, those still being opened included. */
  clear(): Promise<void> {
    const removeAll = () => this.remove([...this.files.keys()]);
    removeAll();
    return this.inTurn(async () => removeAll());
  }

  /** Starts over with a file that changed since it was opened. */
  private async renew({ id, path: place, info }: OpenFile): Promise<OpenFile> {
    const { size, mtimeMs } = await stat(place);
    this.remove([id]);
    const file = describe(id, place, info.name, size, mtimeMs);
    this.files.set(id, file);
    return file;
  }

  /** Looks at every file again and returns the ones that moved, changed or came back. */
  recheck(): Promise<FileInfo[]> {
    return this.inTurn(async () => {
      const changed: FileInfo[] = [];
      await Promise.all([...this.files.values()].map(async (file) => {
        const moved = file.info.problem?.code === 'moved';
        if (await isUnchanged(file) !== moved || !this.files.has(file.id)) return;
        if (moved) {
          file.info = this.before.get(file.id) ?? file.info;
          this.before.delete(file.id);
          // It was already gone when it was first read.
          if (file.info.problem?.code === 'moved') await this.read([file]);
        } else {
          this.before.set(file.id, file.info);
          file.info = { ...file.info, problem: { code: 'moved' } };
        }
        changed.push(file.info);
      }));
      return changed;
    });
  }

  /** Reads the files with this problem again. */
  reread(problem: string): Promise<FileInfo[]> {
    return this.inTurn(async () => {
      const waiting = [...this.files.values()].filter((file) => file.info.problem?.code === problem);
      for (const file of waiting) this.onClosed(file.id);
      await this.read(waiting);
      return waiting.map((file) => file.info);
    });
  }

  /** Points an open file at another place, keeping its id. Null when that place cannot be used. */
  relink(id: string, chosen: string): Promise<FileInfo | null> {
    return this.inTurn(async () => {
      const old = this.files.get(id);
      const canonical = await realpath(chosen);
      const found = await stat(canonical);
      if (!old || !found.isFile() || [...this.files.values()].some((file) => file.id !== id && file.path === canonical)) return null;
      this.remove([id]);
      const file = describe(id, canonical, path.basename(chosen), found.size, found.mtimeMs);
      this.files.set(id, file);
      await this.read([file]);
      return file.info;
    });
  }

  private async read(files: readonly OpenFile[]) {
    const lane = new Lane(6);
    await Promise.all(files.map((file) => lane.run(async () => {
      try {
        const { info, tracks } = await this.inspect(file);
        file.info = { ...file.info, problem: undefined, ...info };
        file.tracks = tracks;
      } catch (error) {
        const problem = error instanceof FileError ? error.problem
          : { code: errorCode(error) === 'ENOENT' ? 'moved' as const : 'unsupported' as const };
        file.info = { ...file.info, playable: false, problem };
      }
    })));
  }
}

function describe(id: string, canonical: string, name: string, bytes: number, modified: number): OpenFile {
  const extension = path.extname(name).slice(1).toLowerCase();
  return {
    id, path: canonical, modified, closed: new AbortController(),
    info: { id, name, bytes, extension, kind: kindFor(extension), playable: false },
  };
}
