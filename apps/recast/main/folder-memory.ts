import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Remembers the export folder between launches. A missing or damaged file means the default. */
export class FolderMemory {
  private folder?: string;

  constructor(private readonly file: string, private readonly fallback: string) {}

  /** Where exports go, even when it is gone: they fail there instead of landing somewhere nobody chose. */
  async current(): Promise<string> { return this.folder ??= await this.read(); }

  /** Where the folder dialog opens. */
  async startingPoint(): Promise<string> {
    const folder = await this.current();
    try { if ((await stat(folder)).isDirectory()) return folder; } catch { /* It was deleted, or its disk is not connected. */ }
    return this.fallback;
  }

  async remember(folder: string): Promise<void> {
    this.folder = folder;
    const temporary = `${this.file}.${randomUUID()}`;
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(temporary, JSON.stringify({ exportFolder: folder }));
      await rename(temporary, this.file);
    } catch (error) {
      // Forgetting the folder next time is no reason to stop this export.
      console.warn('[recast] the export folder could not be remembered', (error as NodeJS.ErrnoException).code);
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async read(): Promise<string> {
    try {
      const { exportFolder } = JSON.parse(await readFile(this.file, 'utf8')) as { exportFolder?: unknown };
      if (typeof exportFolder === 'string' && path.isAbsolute(exportFolder)) return exportFolder;
    } catch { /* First launch, or damaged. */ }
    return this.fallback;
  }
}
