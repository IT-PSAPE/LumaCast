import fs from 'node:fs';
import path from 'node:path';
import { decoders as d } from '@lumacast/protocol';
import { renameHeld } from '../../rename-held';

const RECORD_FILE = 'copy.json';
/** Ids become folder names, and a session id is chosen by another machine. */
const COPY_ID = /^[A-Za-z0-9_-]{1,120}$/;

export interface KeptCopy {
  id: string;
  name: string;
  savedAt: number;
  /** Library files the copy uses. Reclaiming space must leave them. */
  files: string[];
}

const decodeRecord = d.object(
  { required: { name: d.string, savedAt: d.finiteNumber, files: d.arrayOf(d.string) } },
  { unknownKeys: 'ignore' },
);

/**
 * `<userData>/sessions/<id>/lumacast.sqlite`, one per session this machine joined.
 * A folder without a record is an ordinary copy, and is deleted with its session.
 */
export class SessionCopies {
  readonly #directory: string;

  constructor(userDataPath: string) {
    this.#directory = path.join(userDataPath, 'sessions');
  }

  databasePath(id: string): string {
    return path.join(this.#folder(id), 'lumacast.sqlite');
  }

  /** Makes a new, empty folder. A kept copy of the same session is never written over. */
  async create(sessionId: string): Promise<string> {
    if (!COPY_ID.test(sessionId)) throw new Error('This session cannot be opened.');
    await fs.promises.mkdir(this.#directory, { recursive: true });
    for (let attempt = 1; ; attempt += 1) {
      const id = attempt === 1 ? sessionId : `${sessionId}-${attempt}`;
      try {
        await fs.promises.mkdir(this.#folder(id));
        return id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  async keep(copy: KeptCopy): Promise<void> {
    const { id, ...record } = copy;
    const target = path.join(this.#folder(id), RECORD_FILE);
    const temporary = `${target}.part`;
    await fs.promises.writeFile(temporary, JSON.stringify(record), 'utf8');
    await renameHeld(temporary, target);
  }

  async list(): Promise<KeptCopy[]> {
    const copies: KeptCopy[] = [];
    for (const id of await this.#ids()) {
      const copy = await this.#read(id);
      if (copy) copies.push(copy);
    }
    return copies.sort((left, right) => right.savedAt - left.savedAt);
  }

  async remove(id: string): Promise<void> {
    await fs.promises.rm(this.#folder(id), { recursive: true, force: true });
  }

  /** Deletes ordinary copies a crash left behind. */
  async sweep(): Promise<void> {
    for (const id of await this.#ids()) {
      if (!(await this.#read(id))) await this.remove(id);
    }
  }

  async #ids(): Promise<string[]> {
    const entries = await fs.promises.readdir(this.#directory, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory() && COPY_ID.test(entry.name)).map((entry) => entry.name);
  }

  async #read(id: string): Promise<KeptCopy | null> {
    const recordPath = path.join(this.#folder(id), RECORD_FILE);
    let text: string;
    try {
      text = await fs.promises.readFile(recordPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      return { id, ...decodeRecord(JSON.parse(text), { boundary: 'rpc', operation: 'sessionCopy', path: '' }) };
    } catch {
      // A record that cannot be read still says that somebody wanted this copy.
      return { id, name: 'Session copy', savedAt: 0, files: [] };
    }
  }

  #folder(id: string): string {
    if (!COPY_ID.test(id)) throw new Error('This copy does not exist.');
    return path.join(this.#directory, id);
  }
}
