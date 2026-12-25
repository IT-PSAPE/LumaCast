import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { driveOf, systemDrive } from "./drives.js";
import { isImage, isSidecar } from "./import-scan.js";

/** Folder names cameras give; the date says more. A person's 20261225 is none. */
export const CAMERA_FOLDER = /^(dcim|(?!20\d{6})\d{3}[a-z0-9_]{5})$/i;
const DCIM = /^dcim$/i;
/** What else a card may hold that nobody wants to lose with it. */
const MEDIA = /\.(mp4|mov|m4v|avi|mts|m2ts|mxf|3gp|mkv|crm|braw|r3d|nev|heic|heif|hif|wav|mp3|m4a)$/i;

const inDcim = (file: string) => file.split(/[\\/]/).some((name) => DCIM.test(name));
/** Whether a camera made these folders: they are used again and again, and their names say nothing. */
export const isCameras = (folder: string, files: readonly string[]) => CAMERA_FOLDER.test(path.basename(folder)) || files.some(inDcim);

/** Whether this is a drive that a camera has set up. */
async function isCardRoot(folder: string): Promise<boolean> {
  const parent = path.dirname(folder);
  if (parent !== folder && (await driveOf(parent)) === (await driveOf(folder))) return false;
  return (await readdir(folder).catch(() => [])).some((name) => DCIM.test(name));
}
/**
 * Those of the paths that are on a memory card: a camera's folder, something in it, or the whole card, on another
 * drive than the system's. A folder of a person's own on such a drive is none, whatever is in it.
 */
export async function onCard(paths: readonly string[]): Promise<string[]> {
  const home = await systemDrive();
  const cards = await Promise.all(paths.map(async (file) => {
    const info = await stat(file).catch(() => null);
    if (!info || info.dev === home) return false;
    return inDcim(file) || CAMERA_FOLDER.test(path.basename(info.isDirectory() ? file : path.dirname(file))) || (info.isDirectory() && isCardRoot(file));
  }));
  return paths.filter((_, i) => cards[i]);
}

/** How many photos, videos and recordings are on the cards besides the `taken` ones, wherever on them. */
export async function othersOn(paths: readonly string[], taken: ReadonlySet<string>): Promise<number> {
  const roots = new Set<string>();
  for (const file of paths) {
    let root = file;
    while (path.dirname(root) !== root && !(await isCardRoot(root))) root = path.dirname(root);
    roots.add((await isCardRoot(root)) && (await driveOf(root)) === (await driveOf(file)) ? root : file);
  }
  let others = 0;
  const walk = async (folder: string): Promise<void> => {
    const items = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const photos = items.filter((item) => isImage(item.name)).map((item) => item.name);
    for (const item of items) {
      const file = path.join(folder, item.name);
      if (item.name.startsWith(".") || taken.has(file)) continue;
      if (item.isDirectory()) await walk(file);
      else if (isImage(item.name) || (MEDIA.test(item.name) && !photos.some((photo) => isSidecar(item.name, photo)))) others++;
    }
  };
  for (const root of roots) await walk(root);
  return others;
}
