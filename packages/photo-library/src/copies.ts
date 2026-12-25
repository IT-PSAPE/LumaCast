import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileSafe } from "@lumacast/photo-model";
import { CAMERA_FOLDER } from "./card.js";
import { there } from "./drives.js";
import { isImage, isSidecar } from "./import-scan.js";
import { placeWithoutOverwrite } from "./place-file.js";

/** Hidden, so that no import takes a half copy for a photo. */
const TEMP = ".lumaflux-copy-";
const PROBE = 64 * 1024;

export const isFull = (error: unknown) => ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Makes the folder if need be, and fails when nothing can be written into it. Returns its real path. */
export async function usableFolder(folder: string): Promise<string> {
  try {
    await mkdir(folder, { recursive: true });
    const real = await realpath(folder), test = path.join(real, TEMP + randomUUID());
    // Asking for the permission alone says little on Windows.
    await writeFile(test, "", { flag: "wx" });
    await unlink(test);
    return real;
  } catch (error) {
    if (isFull(error)) throw error;
    throw new Error(`COPY_FOLDER: Photos cannot be copied to ${folder}. ${(error as Error).message}`, { cause: error });
  }
}

/** A shoot's name as a folder that every system can have, and that is not taken for a camera's. */
export function folderName(name: string): string {
  const clean = fileSafe(name.slice(0, 80));
  return CAMERA_FOLDER.test(clean) ? `${clean}-` : clean || "Photos";
}

/** Whether two files hold the same picture: same size, same beginning, same end. Times change on the way from a card. */
export async function sameFile(a: string, b: string): Promise<boolean> {
  const read = async (file: string) => {
    const handle = await open(file, "r");
    try {
      const { size } = await handle.stat();
      const ends = Buffer.alloc(PROBE * 2);
      await handle.read(ends, 0, PROBE, 0);
      await handle.read(ends, PROBE, PROBE, Math.max(0, size - PROBE));
      return { size, ends };
    } finally {
      await handle.close();
    }
  };
  const [one, other] = await Promise.all([read(a), read(b)]);
  return one.size === other.size && one.ends.equals(other.ends);
}

/** The files of one picture, RAW, JPEG and what the camera wrote beside them: they keep one name. */
type Frame = { stem: string; sidecars: Promise<void> };

/** Copies photos of a card into one folder. */
export class Copies {
  private readonly sets = new Map<string, Promise<Frame>>();
  private readonly listed = new Map<string, Promise<string[]>>();
  /** Names given to a set of this import, whose files may still be on their way. */
  private readonly given = new Set<string>();
  private naming: Promise<unknown> = Promise.resolve();
  private constructor(readonly folder: string, private readonly stopped: () => boolean) {}

  static async into(folder: string, stopped: () => boolean): Promise<Copies> {
    const real = await usableFolder(folder);
    // Of an import that was cut short.
    for (const name of await readdir(real)) if (name.startsWith(TEMP)) await unlink(path.join(real, name)).catch(() => {});
    return new Copies(real, stopped);
  }

  /** Copies a photo with its sidecars and says where it is now. A copy that is here already is not made again. */
  async take(file: string): Promise<string> {
    const { name, ext, dir } = path.parse(file);
    const key = path.join(dir, name).toLowerCase();
    let set = this.sets.get(key);
    if (!set) {
      set = this.naming.then(() => this.name(dir, name));
      this.naming = set.catch(() => {});
      this.sets.set(key, set);
    }
    const { stem, sidecars } = await set;
    // The photo counts when all of it is safe.
    await sidecars;
    return this.copy(file, stem + ext);
  }

  /** The first name that is free for the whole set, or that has these very files. */
  private async name(dir: string, stem: string): Promise<Frame> {
    let list = this.listed.get(dir);
    if (!list) this.listed.set(dir, (list = readdir(dir)));
    const names = (await list).filter((name) => (isImage(name) && path.parse(name).name.toLowerCase() === stem.toLowerCase()) || isSidecar(name, stem));
    for (let n = 0; ; n++) {
      const as = n ? `${stem}-${n}` : stem;
      const places = names.map((name) => [path.join(dir, name), as + name.slice(stem.length)] as const);
      if (places.some(([, name]) => this.given.has(name.toLowerCase()))) continue;
      const taken = await Promise.all(places.map(async ([file, name]) => {
        const target = path.join(this.folder, name);
        return (await there(target)) && ((await sameFile(file, target)) ? "same" : isImage(name) ? "photo" : "sidecar");
      }));
      // With the photo itself here, a sidecar that has changed since is still its own.
      const here = places.some(([file], i) => isImage(file) && taken[i] === "same");
      if (taken.includes("photo") || (taken.includes("sidecar") && !here)) continue;
      for (const [, name] of places) this.given.add(name.toLowerCase());
      const sidecars = Promise.all(places.filter(([file]) => !isImage(file)).map(([file, name]) => this.copy(file, name))).then(() => {});
      // Told to each photo of the set.
      sidecars.catch(() => {});
      return { stem: as, sidecars };
    }
  }

  private async copy(file: string, name: string): Promise<string> {
    const target = path.join(this.folder, name);
    if (await there(target)) {
      // An editor may have written into a sidecar since; it stays as it is.
      if (!isImage(name) || (await sameFile(file, target))) return target;
      throw new Error(`Another file is called ${name} by now`);
    }
    const temp = path.join(this.folder, TEMP + randomUUID());
    try {
      await copyFile(file, temp, constants.COPYFILE_EXCL);
      // Protected photos are read-only on the card.
      await chmod(temp, 0o644).catch(() => {});
      const original = await stat(file);
      const copy = await open(temp, "r+");
      try {
        if ((await copy.stat()).size !== original.size) throw new Error("The copy is not complete");
        await copy.utimes(original.atime, original.mtime);
        // The card may be emptied right after.
        await copy.sync();
      } finally {
        await copy.close();
      }
      if (this.stopped()) throw new Error("Stopped");
      await placeWithoutOverwrite(temp, target);
      return target;
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
}
