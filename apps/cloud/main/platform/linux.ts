// The Linux platform adapter. Two independent installer kinds, each with its
// own discovery and removal path: a deb package (system scope, dpkg-owned,
// `/opt/<productName>`) and a portable AppImage (user scope only, a plain
// file in `~/Applications` named by electron-builder's artifactName).
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { compareVersions, isValidVersion, type InstalledApp, type SuiteAppDescriptor } from '@lumacast/suite';
import type { ArtifactVerification, InstallScope } from '../../shared/desktop-api';
import {
  AppRunningError,
  PermissionDeclinedError,
  type InstallRequest,
  type PlatformAdapter,
  type PlatformAdapterDeps,
  type PlatformEnv,
  type UninstallRequest,
} from './adapter';
import { assertInside, assertNotSelf, assertPlainFileName } from './safety';
import { removeUserDataDir, updaterCacheDirs, userDataDirCandidates } from './user-data-names';

function installLocations(env: PlatformEnv): Record<InstallScope, string> {
  return {
    user: path.posix.join(env.homeDir, 'Applications'),
    system: '/opt',
  };
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The architecture as electron-builder writes it into an AppImage name (x64 is `x86_64`). */
const APP_IMAGE_ARCH: Record<string, 'x64' | 'arm64'> = { x64: 'x64', x86_64: 'x64', arm64: 'arm64' };

interface AppImageName {
  version: string;
  arch: 'x64' | 'arm64' | null;
}

interface AppImageCandidate {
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

function appImageCandidate(app: SuiteAppDescriptor, dir: string, fileName: string): AppImageCandidate | null {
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

function isHostCompatible(candidate: AppImageCandidate, deps: PlatformAdapterDeps): boolean {
  return candidate.arch === null || candidate.arch === deps.env.arch;
}

async function readCompatibleAppImages(
  deps: PlatformAdapterDeps,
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

async function isPathRunning(deps: PlatformAdapterDeps, location: string): Promise<boolean> {
  const result = await deps.exec('pgrep', ['-f', escapeForRegExp(location)]);
  return result.code === 0;
}

function fsUidFromProcStatus(status: string): string | null {
  const line = status.split('\n').find((entry) => entry.startsWith('Uid:'));
  const uids = line?.slice('Uid:'.length).trim().split(/\s+/);
  const fsUid = uids?.[3];
  return fsUid && /^\d+$/.test(fsUid) ? fsUid : null;
}

function appImagePathFromProcEnvironment(environment: string): string | null {
  for (const entry of environment.split('\0')) {
    if (entry.startsWith('APPIMAGE=')) return entry.slice('APPIMAGE='.length);
  }
  return null;
}

async function appImagePathSpellings(deps: PlatformAdapterDeps, candidate: AppImageCandidate): Promise<string[]> {
  const location = candidate.installed.location;
  const spellings = new Set([location]);
  try {
    spellings.add(await deps.fs.realPath(location));
  } catch {
    // The target may not be published yet, as during install. Resolve its
    // existing parent and append the already-validated plain file name.
    try {
      const realDirectory = await deps.fs.realPath(path.posix.dirname(location));
      spellings.add(path.posix.join(realDirectory, path.posix.basename(location)));
    } catch {
      // Keep the lexical spelling when procfs or path resolution is restricted.
    }
  }
  return [...spellings];
}

/**
 * Type 2 runtimes exec AppRun from their temporary mount, so the payload's
 * command line need not contain the original .AppImage path. The runtime
 * passes that path in APPIMAGE; inspect only processes with our filesystem
 * UID and compare the value exactly. Procfs restrictions and exit races are
 * expected, so unreadable individual PIDs are skipped and the caller retains
 * the exact-path pgrep fallback.
 */
async function appImageRunningInProcfs(
  deps: PlatformAdapterDeps,
  candidatePaths: string[],
): Promise<boolean> {
  if (candidatePaths.length === 0) return false;
  const paths = new Set(candidatePaths);

  let processEntries: string[];
  let ownUid: string | null;
  try {
    [processEntries, ownUid] = await Promise.all([
      deps.fs.readDir('/proc'),
      deps.fs.readFile('/proc/self/status').then(fsUidFromProcStatus),
    ]);
  } catch {
    return false;
  }
  if (!ownUid) return false;

  for (const pid of processEntries) {
    if (!/^\d+$/.test(pid)) continue;
    let status: string;
    try {
      status = await deps.fs.readFile(`/proc/${pid}/status`);
    } catch {
      // hidepid, a process exit, or a changing procfs namespace can hide one PID.
      continue;
    }
    if (fsUidFromProcStatus(status) !== ownUid) continue;

    let environment: string;
    try {
      environment = await deps.fs.readFile(`/proc/${pid}/environ`);
    } catch {
      // Permission denial is not evidence that an AppImage is running.
      continue;
    }
    const appImagePath = appImagePathFromProcEnvironment(environment);
    if (appImagePath !== null && paths.has(appImagePath)) return true;
  }
  return false;
}

async function appImagesAreRunning(deps: PlatformAdapterDeps, candidates: AppImageCandidate[]): Promise<boolean> {
  const unique = [...new Map(candidates.map((candidate) => [candidate.installed.location, candidate])).values()];
  const spellings = await Promise.all(unique.map((candidate) => appImagePathSpellings(deps, candidate)));
  if (await appImageRunningInProcfs(deps, spellings.flat())) return true;
  // Keep the legacy exact-path check for wrappers that preserve AppImage argv0
  // and as a fallback where procfs is unavailable or cannot expose APPIMAGE.
  // Check both the caller-visible and symlink-resolved spellings.
  for (const candidateSpellings of spellings) {
    for (const location of candidateSpellings) {
      if (await isPathRunning(deps, location)) return true;
    }
  }
  return false;
}

async function assertNoRunningAppImages(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  candidates: AppImageCandidate[],
): Promise<void> {
  if (await appImagesAreRunning(deps, candidates)) throw new AppRunningError(app.productName);
}

function sortAppImages(candidates: AppImageCandidate[], deps: PlatformAdapterDeps, app: SuiteAppDescriptor): void {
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
async function readDeb(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<DebPackage | null> {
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

async function discoverDeb(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  const deb = await readDeb(deps, app);
  const location = path.posix.join('/opt', app.productName);
  if (!deb?.ours || !(await deps.fs.exists(path.posix.join(location, app.linux.executableName)))) return null;
  return { app: app.id, version: deb.version, location, scope: 'system' };
}

async function discoverAppImage(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  let candidates: AppImageCandidate[];
  try {
    candidates = await readCompatibleAppImages(deps, app);
  } catch {
    return null;
  }
  sortAppImages(candidates, deps, app);
  return candidates[0]?.installed ?? null;
}

async function discover(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  const deb = await discoverDeb(deps, app);
  const appImage = await discoverAppImage(deps, app);
  if (!deb || !appImage) return deb ?? appImage;
  // Both kinds can be installed. The newer one is the app's state, or an update
  // installed as an AppImage would be offered again forever.
  if (!isValidVersion(deb.version, app.versionScheme)) return appImage;
  return compareVersions(appImage.version, deb.version, app.versionScheme) > 0 ? appImage : deb;
}

/** AppImage and deb have no OS code-signing the platform can check. */
const LINUX_UNVERIFIED: ArtifactVerification = {
  trust: 'unverified',
  signer: null,
  message: 'Unverified publisher. Linux packages are not code signed; only the release checksum was verified.',
};

function randomSuffix(): string {
  return randomUUID().slice(0, 8);
}

async function installAppImage(deps: PlatformAdapterDeps, request: InstallRequest): Promise<InstalledApp> {
  const { app, artifact, artifactPath } = request;
  const fileName = assertPlainFileName(artifact.name);
  const image = appImageCandidate(app, installLocations(deps.env).user, fileName);
  if (!image) {
    throw new Error(`Refusing to install an AppImage with an invalid ${app.productName} version name: ${fileName}`);
  }
  if (!isHostCompatible(image, deps)) {
    throw new Error(`Refusing to install an AppImage for ${image.arch} on ${deps.env.arch}`);
  }
  const installedArtifact = image.installed;
  const dir = installLocations(deps.env).user;
  const existingImages = await readCompatibleAppImages(deps, app, { failOnInspectionError: true });
  await assertNoRunningAppImages(deps, app, [...existingImages, image]);
  await deps.fs.mkdir(dir);

  // AppImage has no system-scope install: it always lands in the per-user
  // Applications dir regardless of `request.scope` (see the module comment).
  const targetPath = path.posix.join(dir, fileName);
  assertInside(dir, targetPath);

  // The download becomes the app: moving it is instant and needs no second copy
  // on disk. Only a downloads folder on another volume has to be copied.
  // Staged next to the target, then renamed into place: a failure on the way
  // leaves the existing install untouched, and the last rename is atomic.
  const stagedPath = path.posix.join(dir, `.${fileName}.part-${randomSuffix()}`);
  assertInside(dir, stagedPath);
  const moved = await deps.fs.rename(artifactPath, stagedPath).then(() => true, () => false);
  try {
    if (!moved) await deps.fs.copyFile(artifactPath, stagedPath);
    await deps.fs.chmod(stagedPath, 0o755);
    await deps.fs.rename(stagedPath, targetPath);
  } catch (error) {
    // Back to the downloads, so that a retry has it.
    if (moved) await deps.fs.rename(stagedPath, artifactPath).catch(() => undefined);
    await deps.fs.remove(stagedPath).catch(() => undefined);
    throw error;
  }

  // Older versions are removed only after the new one is confirmed present.
  if (!(await deps.fs.isFile(targetPath))) {
    throw new Error(`Install completed but ${fileName} was not found afterward`);
  }
  const siblings = await readCompatibleAppImages(deps, app, { failOnInspectionError: true });
  const cleanupErrors: unknown[] = [];
  for (const sibling of siblings) {
    const stalePath = sibling.installed.location;
    if (stalePath === targetPath) continue;
    try {
      await deps.fs.remove(stalePath);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (cleanupErrors.length > 0) {
    const detail = cleanupErrors[0] instanceof Error ? `: ${cleanupErrors[0].message}` : '';
    throw new Error(`Install completed but failed to remove ${cleanupErrors.length} stale AppImage file(s)${detail}`);
  }
  return installedArtifact;
}

/**
 * Runs as root. $1 = downloaded .deb, $2 = expected Package name, $3 = expected
 * SHA-512 (hex). Exit 3 = hash mismatch, 4 = wrong package, other = dpkg.
 */
export const PRIVILEGED_DEB_INSTALL_SCRIPT = [
  'set -eu',
  'umask 077',
  'work=$(mktemp -d)',
  'trap \'rm -rf "$work"\' EXIT',
  'cp -- "$1" "$work/package.deb"',
  'actual=$(sha512sum "$work/package.deb" | cut -d " " -f 1)',
  '[ "$actual" = "$3" ] || { echo "package checksum changed after verification" >&2; exit 3; }',
  '[ "$(dpkg-deb -f "$work/package.deb" Package)" = "$2" ] || { echo "unexpected package name" >&2; exit 4; }',
  'dpkg -i "$work/package.deb"',
].join('\n');

/** pkexec's exit code when the user closes its password prompt. */
const PKEXEC_DISMISSED = 126;

/** The release metadata carries SHA-512 as base64; sha512sum prints hex. */
function sha512Hex(base64: string): string {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== 64) {
    throw new Error('Refusing to install: the release checksum is not a SHA-512 digest');
  }
  return bytes.toString('hex');
}

async function installDeb(deps: PlatformAdapterDeps, request: InstallRequest): Promise<InstalledApp> {
  const { app, artifactPath, signal } = request;
  // Without a signature to check, at least confirm the package is the one
  // this app expects before handing it to a privileged dpkg.
  const control = await deps.exec('dpkg-deb', ['-f', artifactPath, 'Package'], { signal });
  const packageName = control.stdout.trim();
  if (control.code !== 0 || packageName !== app.linux.debPackageName) {
    throw new Error(
      `Refusing to install: the package is "${packageName || 'unknown'}", expected "${app.linux.debPackageName}"`,
    );
  }
  // dpkg would replace another program's package of the same name without asking.
  const present = await readDeb(deps, app);
  if (present && !present.ours) {
    throw new Error(`An older program is installed as the package "${app.linux.debPackageName}" (${present.version}). Remove it first, then install ${app.productName}.`);
  }
  // The artifact sits in a user-writable directory, so anything checked there
  // can be swapped before root reads it. The privileged step therefore copies
  // it into a root-owned (0700) temp dir and re-verifies the SHA-512 and the
  // package name on that copy; dpkg only ever sees the copy. Values travel as
  // positional arguments, never interpolated into the script text.
  const expectedHex = sha512Hex(request.artifact.sha512);
  const result = await deps.exec(
    'pkexec',
    ['/bin/sh', '-c', PRIVILEGED_DEB_INSTALL_SCRIPT, 'lumacloud-install', artifactPath, app.linux.debPackageName, expectedHex],
    { signal },
  );
  if (result.code === PKEXEC_DISMISSED) throw new PermissionDeclinedError();
  if (result.code !== 0) {
    throw new Error(`dpkg install failed (${result.code}): ${result.stderr}`);
  }
  const installed = await discover(deps, app);
  if (!installed) {
    throw new Error(`Install completed but ${app.linux.debPackageName} was not found afterward`);
  }
  return installed;
}

async function install(deps: PlatformAdapterDeps, request: InstallRequest): Promise<InstalledApp> {
  assertNotSelf(request.app);
  if (request.artifact.kind === 'linux-appimage' || request.artifact.kind === 'linux-deb') {
    request.onStage?.('verifying');
    request.onVerification?.(LINUX_UNVERIFIED);
  }
  if (request.artifact.kind === 'linux-appimage') {
    return installAppImage(deps, request);
  }
  if (request.artifact.kind === 'linux-deb') {
    return installDeb(deps, request);
  }
  throw new Error(`linux adapter cannot install artifact kind ${request.artifact.kind}`);
}

async function uninstallAppImage(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  installed: InstalledApp,
): Promise<void> {
  if (installed.app !== app.id) {
    throw new Error(`Refusing to remove an AppImage recorded for another app`);
  }
  const dir = installLocations(deps.env).user;
  assertInside(dir, installed.location);
  const fileName = path.posix.basename(installed.location);
  const selected = appImageCandidate(app, dir, fileName);
  if (!selected || selected.installed.location !== installed.location || !isHostCompatible(selected, deps)) {
    throw new Error(`Refusing to remove an AppImage that does not belong to ${app.productName}`);
  }
  if (!(await deps.fs.isFile(installed.location))) {
    throw new Error(`Refusing to remove a non-file AppImage: ${installed.location}`);
  }

  const siblings = await readCompatibleAppImages(deps, app, { failOnInspectionError: true });
  if (!siblings.some((candidate) => candidate.installed.location === installed.location)) {
    throw new Error(`Refusing to remove an AppImage that is no longer a regular file: ${installed.location}`);
  }
  await assertNoRunningAppImages(deps, app, siblings);

  const failures: unknown[] = [];
  for (const sibling of siblings) {
    try {
      await deps.fs.trash(sibling.installed.location);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    const detail = failures[0] instanceof Error ? `: ${failures[0].message}` : '';
    throw new Error(`Failed to remove ${failures.length} AppImage file(s)${detail}`);
  }
}

async function uninstall(deps: PlatformAdapterDeps, request: UninstallRequest): Promise<void> {
  const { app, installed, removeUserData, signal } = request;
  assertNotSelf(app);

  if (installed?.location.endsWith('.AppImage')) {
    await uninstallAppImage(deps, app, installed);
  } else if (installed) {
    const result = await deps.exec('pkexec', ['/usr/bin/dpkg', '-r', app.linux.debPackageName], { signal });
    if (result.code === PKEXEC_DISMISSED) throw new PermissionDeclinedError();
    if (result.code !== 0) {
      throw new Error(`dpkg remove failed (${result.code}): ${result.stderr}`);
    }
  }

  if (removeUserData) {
    for (const name of userDataDirCandidates(app, 'linux')) {
      const dir = path.posix.join(deps.env.appDataDir, name);
      assertInside(deps.env.appDataDir, dir);
      await removeUserDataDir(deps.fs, app, dir);
    }
    const updater = updaterCacheDirs(app, 'linux', deps.env);
    for (const dir of updater.dirs) {
      assertInside(updater.root, dir);
      await deps.fs.remove(dir);
    }
  }
}

async function isRunning(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  installed: InstalledApp,
): Promise<boolean> {
  if (installed.location.endsWith('.AppImage')) {
    const candidates = [
      appImageCandidate(app, installLocations(deps.env).user, path.posix.basename(installed.location)),
      ...(await readCompatibleAppImages(deps, app, { failOnInspectionError: true })),
    ].filter((candidate): candidate is AppImageCandidate => candidate !== null && isHostCompatible(candidate, deps));
    return appImagesAreRunning(deps, candidates);
  }
  const location = `${installed.location}/`;
  return isPathRunning(deps, location);
}

async function launch(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<void> {
  if (!deps.spawnDetached) {
    throw new Error('linux adapter requires spawnDetached to launch apps');
  }
  const target = installed.location.endsWith('.AppImage')
    ? installed.location
    : path.posix.join('/opt', app.productName, app.linux.executableName);
  await deps.spawnDetached(target, []);
}

export function createLinuxPlatformAdapter(deps: PlatformAdapterDeps): PlatformAdapter {
  return {
    platform: 'linux',
    installLocations: () => installLocations(deps.env),
    systemScopeWritable: () => deps.fs.writable('/opt'),
    discover: (app) => discover(deps, app),
    install: (request) => install(deps, request),
    uninstall: (request) => uninstall(deps, request),
    isRunning: (app, installedApp) => isRunning(deps, app, installedApp),
    launch: (app, installedApp) => launch(deps, app, installedApp),
    revealPath: (installedApp) => installedApp.location,
  };
}
