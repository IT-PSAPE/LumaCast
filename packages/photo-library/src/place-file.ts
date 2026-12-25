import { link, open, rename, unlink } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

/** Filesystems that cannot hard-link (exFAT/FAT drives, many network shares). Windows says EISDIR for those. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EINVAL", "EISDIR"]);

/** On Windows a virus scanner may hold a new file for a moment. */
const HELD = new Set(["EPERM", "EBUSY", "EACCES"]);
async function renameHeld(from: string, to: string) {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (tries === 10 || !HELD.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await wait(100);
    }
  }
}

/**
 * Gives a finished temporary file its name, complete or not at all, and never in place of another file: then it
 * throws EEXIST. The temporary name may remain.
 */
export async function placeWithoutOverwrite(temp: string, dest: string) {
  try {
    await link(temp, dest);
  } catch (error) {
    if (!NO_HARD_LINKS.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    // An empty file of our own holds the name until the finished one takes it over.
    await (await open(dest, "wx")).close();
    await renameHeld(temp, dest).catch(async (failed: unknown) => {
      await unlink(dest).catch(() => {});
      throw failed;
    });
  }
}
