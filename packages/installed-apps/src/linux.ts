// Two independent installer kinds: a deb package (system scope, dpkg-owned,
// `/opt/<productName>`) and a portable AppImage (user scope only, a plain file
// in `~/Applications` named by electron-builder's artifactName).
import path from 'node:path';
import { compareVersions, isValidVersion, type InstalledApp, type SuiteAppDescriptor } from '@lumacast/suite';
import { assertInside, assertPlainFileName } from './paths';
import type { InstalledAppsDeps, InstalledAppsEnv } from './system';

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function installLocations(env: InstalledAppsEnv): Record<'user' | 'system', string> {
  return {
    user: path.posix.join(env.homeDir, 'Applications'),
    system: '/opt',
  };
}

/** The architecture as electron-builder writes it into an AppImage name (x64 is `x86_64`). */
const APP_IMAGE_ARCH: Record<string, 'x64' | 'arm64'> = { x64: 'x64', x86_64: 'x64', arm64: 'arm64' };

interface AppImageName {
  version: string;
  arch: 'x64' | 'arm64' | null;
}

export interface AppImageCandidate {
  installed: InstalledApp;
  arch: AppImageName['arch'];
}

/**
 * Reads `${productName}-${version}-${arch}-linux.AppImage`. An app whose builds
 * all carry the architecture is never matched without one: that is how
 * `Recast-0.1.4-linux.AppImage`, the retired "Recast", differs from today's.
 */
function matchAppImage(app: SuiteAppDescriptor, fileName: string): AppImageName | null {
  const prefix = escapeForRegExp(app.productName);
  const specific = new RegExp(`^${prefix}-(.+)-(x64|x86_64|arm64)-linux\\.AppImage$`).exec(fileName);
  if (specific) return { version: specific[1]!, arch: APP_IMAGE_ARCH[specific[2]!]! };
  if (app.linux.appImageArch) return null;
  const generic = new RegExp(`^${prefix}-(.+)-linux\\.AppImage$`).exec(fileName);
  return generic ? { version: generic[1]!, arch: null } : null;
}

export function appImageCandidate(app: SuiteAppDescriptor, dir: string, fileName: string): AppImageCandidate | null {
  try {
    assertPlainFileName(fileName);
  } catch {
    return null;
  }
  const image = matchAppImage(app, fileName);
  if (!image || !isValidVersion(image.version, app.versionScheme)) return null;
  const location = path.posix.join(dir, fileName);
  try {
    assertInside(dir, location);
  } catch {
    return null;
  }
  return {
    installed: { app: app.id, version: image.version, location, scope: 'user' },
    arch: image.arch,
  };
}

export function isHostCompatible(candidate: AppImageCandidate, deps: InstalledAppsDeps): boolean {
  return candidate.arch === null || candidate.arch === deps.env.arch;
}

export async function readCompatibleAppImages(
  deps: InstalledAppsDeps,
  app: SuiteAppDescriptor,
  options: { failOnInspectionError?: boolean } = {},
): Promise<AppImageCandidate[]> {
  const dir = installLocations(deps.env).user;
  let entries: string[];
  try {
    entries = await deps.fs.readDir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  const candidates: AppImageCandidate[] = [];
  for (const entry of entries) {
    const candidate = appImageCandidate(app, dir, entry);
    if (!candidate || !isHostCompatible(candidate, deps)) continue;
    try {
      if (await deps.fs.isFile(candidate.installed.location)) candidates.push(candidate);
    } catch (error) {
      // An entry whose type cannot be confirmed is neither discovered nor touched.
      if (options.failOnInspectionError) throw error;
    }
  }
  return candidates;
}

function sortAppImages(candidates: AppImageCandidate[], deps: InstalledAppsDeps, app: SuiteAppDescriptor): void {
  candidates.sort((left, right) =>
    compareVersions(right.installed.version, left.installed.version, app.versionScheme)
      || Number(right.arch === deps.env.arch) - Number(left.arch === deps.env.arch)
      || left.installed.location.localeCompare(right.installed.location),
  );
}

interface DebPackage {
  version: string;
  /** Whether the package is this app's: another program can have the same package name. */
  ours: boolean;
}

/** The installed package with this app's name. A removed one that only kept its settings does not count. */
export async function readDeb(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<DebPackage | null> {
  const format = '${db:Status-Status}\\t${Version}\\t${Homepage}\\n';
  // Rejects where there is no dpkg at all (Fedora, Arch).
  const result = await deps.exec('dpkg-query', ['-W', `-f=${format}`, app.linux.debPackageName]).catch(() => null);
  if (result?.code !== 0) return null;
  for (const line of result.stdout.split('\n')) {
    const [status, version, homepage] = line.split('\t');
    if (status !== 'installed' || !version) continue;
    return { version, ours: app.linux.debHomepages.includes(homepage?.trim() ?? '') };
  }
  return null;
}

async function discoverDeb(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  const deb = await readDeb(deps, app);
  const location = path.posix.join('/opt', app.productName);
  if (!deb?.ours || !(await deps.fs.exists(path.posix.join(location, app.linux.executableName)))) return null;
  return { app: app.id, version: deb.version, location, scope: 'system' };
}

async function discoverAppImage(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  let candidates: AppImageCandidate[];
  try {
    candidates = await readCompatibleAppImages(deps, app);
  } catch {
    return null;
  }
  sortAppImages(candidates, deps, app);
  return candidates[0]?.installed ?? null;
}

export async function discover(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  const deb = await discoverDeb(deps, app);
  const appImage = await discoverAppImage(deps, app);
  if (!deb || !appImage) return deb ?? appImage;
  // Both kinds can be installed. The newer one is the app's state, or an update
  // installed as an AppImage would be offered again forever.
  if (!isValidVersion(deb.version, app.versionScheme)) return appImage;
  return compareVersions(appImage.version, deb.version, app.versionScheme) > 0 ? appImage : deb;
}

export async function launch(deps: InstalledAppsDeps, app: SuiteAppDescriptor, installed: InstalledApp, files: readonly string[] = []): Promise<void> {
  if (!deps.spawnDetached) {
    throw new Error('Starting an app on Linux needs spawnDetached');
  }
  const target = installed.location.endsWith('.AppImage')
    ? installed.location
    : path.posix.join('/opt', app.productName, app.linux.executableName);
  await deps.spawnDetached(target, files);
}

