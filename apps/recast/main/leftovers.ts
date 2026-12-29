import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { errorCode } from './problems';

/** The folders `runExport` makes for unfinished files, and nothing else. */
const ours = /^\.recast-[a-zA-Z0-9]{6}$/;
/** Enough for drives that stay away for a while. */
const mostKept = 20;

/** Remembers where unfinished files are, so the next start can remove what a crash or a power cut left there. */
export class Leftovers {
  private folders: Promise<string[]>;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) { this.folders = this.read(); }

  /** Comes before anything is written into the folder. */
  add(folder: string): Promise<void> { return this.change((known) => [...known, folder].slice(-mostKept)); }

  /** Removes a folder. One that cannot be removed now is tried again at the next start. */
  async remove(folder: string): Promise<void> {
    try { await rm(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { return; }
    await this.change((known) => known.filter((entry) => entry !== folder));
  }

  /** Once, at the start, when no export can be running. */
  async clear(): Promise<void> {
    for (const folder of await this.folders) {
      try {
        // A link in its place is not followed.
        if (!(await lstat(folder)).isDirectory()) continue;
      } catch (error) {
        // Gone by itself, unless its drive is only away. An older note that never comes true makes room for newer ones.
        if (errorCode(error) !== 'ENOENT' || !await isThere(path.dirname(folder))) continue;
      }
      await this.remove(folder);
    }
  }

  private async change(update: (known: string[]) => string[]): Promise<void> {
    this.folders = this.folders.then(update);
    this.saving = this.saving.then(async () => this.save(await this.folders));
    await this.saving;
  }

  private async save(folders: string[]): Promise<void> {
    const temporary = `${this.file}.${randomUUID()}`;
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(temporary, JSON.stringify({ folders }));
      await rename(temporary, this.file);
    } catch (error) {
      // Not knowing it after a crash is no reason to stop this export.
      console.warn('[recast] unfinished files could not be noted', errorCode(error));
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async read(): Promise<string[]> {
    try {
      const { folders } = JSON.parse(await readFile(this.file, 'utf8')) as { folders?: unknown };
      if (Array.isArray(folders)) return folders.filter((folder) => typeof folder === 'string' && path.isAbsolute(folder) && ours.test(path.basename(folder))).slice(-mostKept);
    } catch { /* Nothing was left, or the note is damaged. */ }
    return [];
  }
}

async function isThere(folder: string): Promise<boolean> { return lstat(folder).then(() => true, () => false); }
