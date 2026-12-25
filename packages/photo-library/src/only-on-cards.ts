import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { goesWith, locate, type Card } from "./card.js";
import { syncFolder, there } from "./drives.js";
import { each } from "./each.js";
import { isHousekeeping } from "./housekeeping.js";
import { isImage, isSidecar } from "./import-scan.js";
import { sameFile } from "./same-file.js";

/** Whether a sidecar went along with its photo. */
async function isCopied(file: string, photos: readonly string[], copies: ReadonlyMap<string, string>): Promise<boolean> {
  const { dir, base } = path.parse(file);
  for (const photo of photos) {
    const copy = isSidecar(base, photo) && copies.get(path.join(dir, photo));
    if (!copy) continue;
    const beside = path.join(path.dirname(copy), path.parse(copy).name + base.slice(path.parse(photo).name.length));
    if ((await there(beside)) && (await sameFile(file, beside))) return true;
  }
  return false;
}

/**
 * What would be lost with the cards. A person empties a card when both counts are there and 0, so this is the one place
 * that decides it: `otherFiles` is left out unless everything on the cards was seen and is still there to be seen.
 * `photos`: those found on the cards. `copies`: where the ones known to be on a disk are. `read`: nothing went wrong or
 * was left out so far.
 */
export async function onlyOnCards(
  cards: readonly Card[], photos: readonly string[], copies: ReadonlyMap<string, string>, read: boolean,
): Promise<{ notCopied: number; otherFiles?: number }> {
  let notCopied = photos.filter((file) => !copies.has(file)).length, otherFiles = 0;
  // The rest of a drive that is no card is not looked at.
  if (!read || cards.some((card) => !card.whole)) return { notCopied };
  const folders = new Set([...copies.values()].map((copy) => path.dirname(copy)));
  for (const folder of new Set([...folders, ...[...folders].map((folder) => path.dirname(folder))])) await syncFolder(folder);

  const known = new Set(photos);
  const walk = async (root: string, folder: string): Promise<void> => {
    const items = await readdir(folder, { withFileTypes: true });
    const images = items.filter((item) => isImage(item.name)).map((item) => item.name);
    for (const item of items) {
      const file = path.join(folder, item.name);
      if (known.has(file) || isHousekeeping(path.relative(root, file))) continue;
      if (item.isDirectory()) await walk(root, file);
      else if (!(await isCopied(file, images, copies))) otherFiles++;
    }
  };
  try {
    await each(copies, 6, async ([file, copy]) => {
      const { size } = await stat(file), kept = await stat(copy).catch(() => null);
      if (kept?.size !== size || (await goesWith(cards, copy))) notCopied++;
    });
    const roots = [...new Map(cards.map((card) => [card.root, card])).values()];
    for (const { root } of roots) await walk(root, root);
    // A folder a card was mounted on may stay, and be empty.
    const now = await locate(roots.map((card) => card.root));
    if (roots.every((card, i) => now[i]?.whole && now[i].drive === card.drive)) return { notCopied, otherFiles };
  } catch {
    /* Something on them cannot be read. */
  }
  return { notCopied };
}
