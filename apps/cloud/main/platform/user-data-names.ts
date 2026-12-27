import type { HostPlatform, SuiteAppDescriptor, SuiteAppId } from '@lumacast/suite';
import type { PlatformFs } from './adapter';

export interface UpdaterCachePlan {
  /** The platform cache root electron-updater resolves (`getAppCacheDir`). */
  root: string;
  /** `<root>/<updaterCacheDirName>` for each name this app has used. */
  dirs: string[];
}

/**
 * Where electron-updater keeps an app's downloaded updates on the POSIX
 * platforms. Mirrors electron-updater's `getAppCacheDir`: `~/Library/Caches`
 * on macOS and `~/.cache` on Linux (`XDG_CACHE_HOME` is not consulted
 * because the adapter is pure over its injected env; a custom XDG cache home
 * simply leaves that directory in place). Windows resolves `%LOCALAPPDATA%`
 * in its own adapter, next to the per-user install location it also derives.
 */
export function updaterCacheDirs(
  app: SuiteAppDescriptor,
  platform: 'darwin' | 'linux',
  env: { homeDir: string },
): UpdaterCachePlan {
  const root = platform === 'darwin' ? `${env.homeDir}/Library/Caches` : `${env.homeDir}/.cache`;
  return { root, dirs: UPDATER_CACHE_DIR_NAMES[app.id].map((name) => `${root}/${name}`) };
}

/**
 * Where each app's builds keep downloaded installers, newest name first.
 * electron-builder derives it from the npm package name and ignores the yml's
 * `updaterCacheDirName`; the unscoped names are from before the monorepo.
 * `recast-updater` is not here: it belongs to the retired "Recast".
 */
export const UPDATER_CACHE_DIR_NAMES: Record<SuiteAppId, readonly string[]> = {
  cast: ['@lumacastcast-updater', 'lumacast-updater'],
  flux: ['@lumacastflux-updater', 'lumaflux-updater'],
  cloud: ['@lumacastcloud-updater'],
  recast: ['@lumacastrecast-updater'],
};

/**
 * Candidate user-data directory names under Electron's `appData` for a
 * managed app. A packaged app's userData dir is Electron's default
 * (`app.getName()`, which equals `productName` for an electron-builder
 * build), so there is exactly one candidate today on every platform; this
 * stays an array, and keeps the `platform` parameter, so a future alternate
 * name (a rename, a legacy pre-monorepo dir) can be added per platform
 * without changing call sites.
 */
export function userDataDirCandidates(
  app: SuiteAppDescriptor,
  _platform: HostPlatform,
): string[] {
  return [app.productName];
}

/**
 * Files another program keeps in an app's user-data folder. The retired "Recast"
 * (April 2026) saved its library in the folder today's Recast also uses, and
 * never moved it, so deleting today's data must leave it.
 */
const FOREIGN_USER_DATA: Partial<Record<SuiteAppId, RegExp>> = {
  recast: /^(recast(\.bak-v\d+)?\.sqlite(-\w+)?|ndi-output-config\.json)$/,
};

export async function removeUserDataDir(fs: PlatformFs, app: SuiteAppDescriptor, dir: string): Promise<void> {
  const foreign = FOREIGN_USER_DATA[app.id];
  const names = foreign && (await fs.exists(dir)) ? await fs.readDir(dir) : [];
  if (!foreign || !names.some((name) => foreign.test(name))) return fs.remove(dir);
  // Both separators work on Windows.
  for (const name of names) if (!foreign.test(name)) await fs.remove(`${dir}/${name}`);
}
