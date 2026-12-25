import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { usableFolder } from "./copies.js";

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
  /** Makes it if need be. COPY_FOLDER when it cannot be used; then the one before stays. */
  async set(directory: string): Promise<string> {
    const folder = await usableFolder(directory);
    if (this.file) {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ folder }));
      renameSync(`${this.file}.tmp`, this.file);
    }
    return (this.folder = folder);
  }
}
