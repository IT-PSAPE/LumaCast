// Paths as text, for both kinds of slashes: the window has no path module.

/** Whether `path` is `folder` or something in it. */
export const isInside = (path: string, folder: string): boolean =>
  path === folder || (path.startsWith(folder) && (/[\\/]$/.test(folder) || /[\\/]/.test(path[folder.length]!)));

/** The deepest folder that holds all the given ones; empty when there is none. */
export function sharedFolder(folders: Iterable<string>): string {
  let shared: string | undefined;
  for (const folder of folders) {
    shared ??= folder;
    while (shared && !isInside(folder, shared)) shared = shared.slice(0, Math.max(shared.lastIndexOf("/"), shared.lastIndexOf("\\"), 0));
  }
  return shared ?? "";
}
