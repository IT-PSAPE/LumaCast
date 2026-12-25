import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";

/** Where photos of memory cards are copied to. A person's choice is remembered in a small file. */
export class CopyFolder {
  private folder: string;
  constructor(private readonly file: string | null, fallback: string) {
    this.folder = fallback;
    try {
      const saved: unknown = file && JSON.parse(readFileSync(file, "utf8")).folder;
      if (typeof saved === "string" && path.isAbsolute(saved)) this.folder = saved;
    } catch {
      /* Not chosen yet, or damaged: asked for again before the next copy. */
    }
  }
  get(): string {
    return this.folder;
  }
  async set(directory: string): Promise<string> {
    const folder = await realpath(directory);
    if (!(await stat(folder)).isDirectory()) throw new Error("INVALID_DIRECTORY: Choose a folder");
    if (this.file) {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ folder }));
      renameSync(`${this.file}.tmp`, this.file);
    }
    return (this.folder = folder);
  }
}
