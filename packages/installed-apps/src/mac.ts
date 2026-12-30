// `.app` bundles under /Applications (system) or ~/Applications (user), found by
// reading Contents/Info.plist and falling back to Spotlight (`mdfind`) when
// neither well-known location has the bundle.
import path from 'node:path';
import type { InstalledApp, SuiteAppDescriptor } from '@lumacast/suite';
import { readInfoPlist } from './info-plist';
import { assertInside } from './paths';
import type { InstalledAppsDeps, InstalledAppsEnv } from './system';

export const RECORD_SCOPES: ReadonlyArray<InstalledApp['scope']> = ['user', 'system', 'unknown'];

export function installLocations(env: InstalledAppsEnv): Record<'user' | 'system', string> {
  return {
    system: '/Applications',
    user: path.posix.join(env.homeDir, 'Applications'),
  };
}

/** Which install root `bundlePath` sits under, or null when it is under neither. */
export function scopeForPath(env: InstalledAppsEnv, bundlePath: string): 'user' | 'system' | null {
  const locations = installLocations(env);
  for (const scope of ['user', 'system'] as const) {
    try {
      assertInside(locations[scope], bundlePath);
      return scope;
    } catch {
      // not under this root
    }
  }
  return null;
}

export async function readBundleAt(
  deps: InstalledAppsDeps,
  app: SuiteAppDescriptor,
  bundlePath: string,
  scope: InstalledApp['scope'],
): Promise<InstalledApp | null> {
  const exists = await deps.fs.exists(bundlePath);
  if (!exists) {
    return null;
  }
  let xml: string;
  try {
    xml = await deps.fs.readFile(path.posix.join(bundlePath, 'Contents', 'Info.plist'));
  } catch {
    // Without its Info.plist a bundle neither runs nor says which app it is.
    // It is not installed, so the user is offered a fresh install.
    return null;
  }
  const plist = readInfoPlist(xml);
  if (plist.bundleId !== app.bundleId) {
    // A foreign bundle happens to sit at the expected path name; never trust
    // it just because the directory name matched.
    return null;
  }
  return {
    app: app.id,
    version: plist.shortVersion ?? plist.version ?? '',
    location: bundlePath,
    scope,
  };
}

export async function discover(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  // The recorded location goes first, but is re-verified like any other
  // candidate (bundle present, bundle id matches); a deleted bundle falls
  // through to the normal search.
  if (deps.records) {
    for (const scope of RECORD_SCOPES) {
      const record = deps.records.get(app.id, scope);
      if (!record) continue;
      // A record file is user-writable data: a location outside the install
      // roots is never trusted, whatever bundle id it claims.
      if (!scopeForPath(deps.env, record.location)) continue;
      const found = await readBundleAt(deps, app, record.location, scope);
      if (found) return found;
    }
  }

  const locations = installLocations(deps.env);
  const bundleName = app.mac.bundleName;

  const fromUser = await readBundleAt(deps, app, path.posix.join(locations.user, bundleName), 'user');
  if (fromUser) {
    return fromUser;
  }
  const fromSystem = await readBundleAt(deps, app, path.posix.join(locations.system, bundleName), 'system');
  if (fromSystem) {
    return fromSystem;
  }

  // Neither well-known location has it (a custom folder under an install
  // root, e.g.) — ask Spotlight's metadata index for bundles registered under
  // this id. A hit is only accepted when it lies under an install root and
  // its Info.plist carries the exact bundle id; Spotlight can index any
  // volume or download folder, and nothing outside the roots is ever managed.
  const result = await deps.exec('mdfind', [`kMDItemCFBundleIdentifier == "${app.bundleId}"`]);
  if (result.code !== 0) {
    return null;
  }
  const candidates = result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.app'));
  for (const candidate of candidates) {
    const scope = scopeForPath(deps.env, candidate);
    if (!scope) continue;
    const found = await readBundleAt(deps, app, candidate, scope);
    if (found) return found;
  }
  return null;
}

export async function launch(deps: InstalledAppsDeps, app: SuiteAppDescriptor, installed: InstalledApp, files: readonly string[] = []): Promise<void> {
  // By its place, because the system may know an older copy too. A copy that is already running gets the files as well.
  const result = await deps.exec('open', ['-a', installed.location, ...files]);
  if (result.code !== 0) {
    throw new Error(`Failed to launch ${app.productName} (${result.code}): ${result.stderr}`);
  }
}

