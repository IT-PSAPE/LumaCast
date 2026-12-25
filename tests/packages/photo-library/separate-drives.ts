import path from "node:path";

type Drives = typeof import("../../../packages/photo-library/src/drives");

/** False: everything is on the system's own drive. */
export const separate = { on: true };

/**
 * The folders "card", "card2" and "stick" of a test's library as drives of their own. Use it as
 * `vi.mock("…/src/drives", async (original) => withDrives(await original()))`.
 */
export const withDrives = (real: Drives): Drives => ({
  ...real,
  driveOf: async (file) => {
    const drive = await real.driveOf(file), names = file.split(path.sep), top = names.findIndex((name) => name.startsWith("flux-library-"));
    const own = top < 0 ? -1 : ["card", "card2", "stick"].indexOf(names[top + 1]!);
    return separate.on && drive !== undefined && own >= 0 ? -10 - own : drive;
  },
});
