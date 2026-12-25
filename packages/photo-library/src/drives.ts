import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";

export const driveOf = (path: string) => stat(path).then((info) => info.dev, () => undefined);
/** The drive that does not go away: the one with the person's own folder. */
export const systemDrive = () => driveOf(homedir());
export const there = (path: string) => stat(path).then(() => true, () => false);

/** Makes new names in a folder last through a power cut. Windows cannot open folders, and does this itself. */
export async function syncFolder(folder: string) {
  const handle = await open(folder, "r").catch(() => null);
  await handle?.sync().catch(() => {});
  await handle?.close();
}
