import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isInside } from "@lumacast/photo-model";
import { driveOf, systemDrive } from "./drives.js";

/** Folder names cameras give; the date says more. A person's 20261225 is none. */
export const CAMERA_FOLDER = /^(dcim|(?!20\d{6})\d{3}[a-z0-9_]{5})$/i;
const DCIM = /^dcim$/i;

const inDcim = (file: string) => file.split(/[\\/]/).some((name) => DCIM.test(name));
/** Whether a camera made these folders: they are used again and again, and their names say nothing. */
export const isCameras = (folder: string, files: readonly string[]) => CAMERA_FOLDER.test(path.basename(folder)) || files.some(inDcim);

/** A memory card, from its top. `whole` is false for a camera's folder on a drive that no camera has set up: then it is that folder alone. */
export type Card = { root: string; drive: number; whole: boolean };

async function cardAt(file: string, home: number | undefined): Promise<Card | null | undefined> {
  const [info, drive] = await Promise.all([stat(file).catch(() => null), driveOf(file)]);
  if (!info || drive === undefined) return undefined;
  if (drive === home) return null;
  let root = file;
  for (let up = path.dirname(root); up !== root && (await driveOf(up)) === drive; up = path.dirname(up)) root = up;
  const whole = (await readdir(root).catch(() => [])).some((name) => DCIM.test(name));
  if (!inDcim(file) && !CAMERA_FOLDER.test(path.basename(info.isDirectory() ? file : path.dirname(file))) && !(whole && root === file)) return null;
  return { root: whole ? root : file, drive, whole };
}
/**
 * The memory card each path is on: a camera's folder, something in it, or the whole card, on another drive than the
 * system's. Null for a disk, and for a folder of a person's own on a card. Undefined when it cannot be reached.
 */
export async function locate(paths: readonly string[]): Promise<(Card | null | undefined)[]> {
  const home = await systemDrive();
  return Promise.all(paths.map((file) => cardAt(file, home)));
}
/** Those of the paths that are on a memory card, see `locate`. */
export async function onCard(paths: readonly string[]): Promise<string[]> {
  const cards = await locate(paths);
  return paths.filter((_, i) => cards[i]);
}
/** Whether a file, wherever on them it is, goes when these cards are emptied. */
export async function goesWith(cards: readonly Card[], file: string): Promise<boolean> {
  const drive = await driveOf(file);
  return cards.some((card) => isInside(file, card.root) || (card.whole && card.drive === drive));
}
