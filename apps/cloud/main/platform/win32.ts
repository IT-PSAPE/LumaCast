// The Windows platform adapter: every managed app ships an NSIS installer
// (apps/*/electron-builder.yml), discovered through the uninstall registry
// key it writes rather than by guessing a path.
//
// The registry shape is messier than the key name suggests: the entry key is
// an opaque GUID, `DisplayName` carries a version suffix (`LumaCast 0.1.1`,
// not `LumaCast`), and `InstallLocation` is usually absent. Matching is
// therefore done per app descriptor — version-suffix-tolerant display-name
// comparison plus the executable name as an app-id signal in the uninstall
// and icon paths — and the install location is inferred from
// `InstallLocation`, else the uninstall command's executable, else the icon
// path. Only when no registry entry matches does discovery fall back to
// probing the filesystem (and reading the version off the executable via
// PowerShell).
//
// `path.win32` is used explicitly throughout (never the bare `path` module)
// so this file's path logic is identical whether tests run it on macOS/Linux
// CI or a real Windows host.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { InstalledApp, SuiteAppDescriptor } from '@lumacast/suite';
import type { InstallScope } from '../../shared/desktop-api';
import type {
  ExecResult,
  InstallRequest,
  PlatformAdapter,
  PlatformAdapterDeps,
  PlatformEnv,
  UninstallRequest,
} from './adapter';
import { RECORD_SCOPES } from './adapter';
import { assertInside, assertInsideAny, assertNotSelf } from './safety';
import {
  createSignatureTrust,
  inspectWindowsFile,
  psQuote,
  type SignatureTrust,
} from './signature';
import { UPDATER_CACHE_DIR_NAMES, userDataDirCandidates } from './user-data-names';
import { parseRegQueryOutput, type RegQueryEntry } from './win32-registry';

const UNINSTALL_SUBKEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

type Hive = 'HKCU' | 'HKLM';

function installLocations(env: PlatformEnv): Record<InstallScope, string> {
  return {
    // Electron's `appData` on Windows is `%APPDATA%`
    // (`C:\Users\x\AppData\Roaming`); its sibling `Local\Programs` is where
    // an NSIS per-user install lands.
    user: path.win32.join(path.win32.dirname(env.appDataDir), 'Local', 'Programs'),
    // There is no per-machine build (nsis.perMachine is false in every app's
    // electron-builder.yml); this exists only so `installLocations()` always
    // returns both scopes, and install() documents that it ignores `system`.
    system: 'C:\\Program Files',
  };
}

function localAppDataDir(env: PlatformEnv): string {
  return path.win32.join(path.win32.dirname(env.appDataDir), 'Local');
}

function normalizeDisplayName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Strips the version suffix NSIS appends to the registry display name
 * (`LumaCast 0.1.1` -> `LumaCast`); a bare product name is returned
 * unchanged.
 */
function stripVersionSuffix(displayName: string): string {
  return displayName.replace(/\s+\d+\.\d+(\.\d+)*(\+\d+)?$/, '');
}

/**
 * Whether an uninstall registry entry belongs to `app`: the display name must
 * equal the descriptor's, version-suffix-tolerantly (`LumaCast 0.1.1`). The
 * entry's uninstall/icon paths are deliberately NOT consulted: matching on a
 * substring of them let a foreign entry mentioning the executable name steer
 * an uninstall.
 */
function entryMatchesApp(entry: RegQueryEntry, app: SuiteAppDescriptor): boolean {
  const display = entry.values.DisplayName ?? '';
  const target = normalizeDisplayName(app.win.displayName);
  if (normalizeDisplayName(display) === target) return true;
  return normalizeDisplayName(stripVersionSuffix(display)) === target;
}

/** Reads the file version from a Windows executable via PowerShell. */
async function readExeVersion(exePath: string, exec: PlatformAdapterDeps['exec']): Promise<string | null> {
  try {
    // Use PowerShell to get the file version info
    // The path is a single-quoted PowerShell literal (no `$(...)`/backtick
    // expansion, unlike a double-quoted string) and bound with -LiteralPath.
    const psCommand = `(Get-Item -LiteralPath ${psQuote(exePath)}).VersionInfo.FileVersion`;
    // 15s: a cold PowerShell start or an antivirus scan of the exe routinely
    // exceeds 5s. A timeout is not fatal (the caller keeps the app, version
    // unknown), but a longer budget avoids needlessly losing the version.
    const result = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCommand], {
      timeoutMs: 15_000,
    });
    if (result.code === 0 && result.stdout.trim()) {
      return result.stdout.trim();
    }
  } catch {
    // Ignore errors, fall through to null
  }
  return null;
}

async function findAppEntry(
  deps: PlatformAdapterDeps,
  hive: Hive,
  app: SuiteAppDescriptor,
): Promise<RegQueryEntry | null> {
  const result = await deps.exec('reg', ['query', `${hive}\\${UNINSTALL_SUBKEY}`, '/s']);
  if (result.code !== 0) {
    return null;
  }
  const entries = parseRegQueryOutput(result.stdout);
  return entries.find((entry) => entryMatchesApp(entry, app)) ?? null;
}

/** Best-effort executable path out of an uninstall command; null when unparseable. */
function exeDirFromCommand(command: string | undefined): string | null {
  if (!command) return null;
  try {
    return path.win32.dirname(parseCommandLine(command).file);
  } catch {
    return null;
  }
}

/**
 * The install directory for a registry entry. NSIS entries usually omit
 * `InstallLocation`, so it is inferred from the uninstall command's
 * executable, else the icon path (`<dir>\<exe>,0`).
 */
function inferInstallLocation(entry: RegQueryEntry): string {
  const installLocation = (entry.values.InstallLocation ?? '').trim();
  if (installLocation) return installLocation;
  const fromUninstall =
    exeDirFromCommand(entry.values.QuietUninstallString) ?? exeDirFromCommand(entry.values.UninstallString);
  if (fromUninstall) return fromUninstall;
  const iconPath = (entry.values.DisplayIcon ?? '').split(',')[0]?.trim().replace(/^"|"$/g, '');
  if (iconPath) return path.win32.dirname(iconPath);
  return '';
}

async function entryToInstalled(
  deps: PlatformAdapterDeps,
  entry: RegQueryEntry,
  app: SuiteAppDescriptor,
  scope: InstalledApp['scope'],
): Promise<InstalledApp> {
  const location = inferInstallLocation(entry);
  let version = (entry.values.DisplayVersion ?? '').trim();
  if (!version && location) {
    version = (await readExeVersion(path.win32.join(location, app.win.executableName), deps.exec)) ?? '';
  }
  // An empty version means "unknown": '0.0.0' parses as a real semver and
  // would render as "update available" instead of deriving the 'unknown' state.
  return { app: app.id, version, location, scope };
}

/**
 * Finds a subdirectory of `baseDir` containing `exeName`. The NSIS install
 * directory is derived from the npm package name rather than the product
 * name (`@lumacast/cloud` -> `@lumacastcloud`, `@lumacast/cast` ->
 * `lumacast`), so the directory cannot be guessed from the descriptor alone
 * and is searched instead.
 */
async function findExeDir(
  deps: PlatformAdapterDeps,
  baseDir: string,
  exeName: string,
): Promise<string | null> {
  let names: string[];
  try {
    names = await deps.fs.readDir(baseDir);
  } catch {
    return null;
  }
  for (const name of names) {
    const candidate = path.win32.join(baseDir, name, exeName);
    try {
      if (await deps.fs.exists(candidate)) return path.win32.join(baseDir, name);
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Trusts the install record written at install time, after confirming the
 * executable is still there (a record for a deleted app must not report
 * installed). The version is refreshed from the uninstall entry's
 * `DisplayVersion` when present (one cheap `reg query`, no PowerShell), since
 * an in-app self-update changes the exe without touching the record.
 */
async function discoverRecorded(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  if (!deps.records) return null;
  for (const scope of RECORD_SCOPES) {
    const record = deps.records.get(app.id, scope);
    if (!record) continue;
    try {
      if (!(await deps.fs.exists(path.win32.join(record.location, app.win.executableName)))) continue;
    } catch {
      continue;
    }
    let version = record.version;
    if (scope !== 'unknown') {
      try {
        const entry = await findAppEntry(deps, scope === 'system' ? 'HKLM' : 'HKCU', app);
        version = (entry?.values.DisplayVersion ?? '').trim() || version;
      } catch {
        // keep the recorded version
      }
    }
    return { app: app.id, version, location: record.location, scope };
  }
  return null;
}

async function discover(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  const recorded = await discoverRecorded(deps, app);
  if (recorded) return recorded;

  const userEntry = await findAppEntry(deps, 'HKCU', app);
  if (userEntry) {
    return entryToInstalled(deps, userEntry, app, 'user');
  }

  const systemEntry = await findAppEntry(deps, 'HKLM', app);
  if (systemEntry) {
    return entryToInstalled(deps, systemEntry, app, 'system');
  }

  // Neither hive has an uninstall entry. Probe the conventional product-name
  // directory first (the common case), then scan the install locations for
  // the executable. If the executable exists the app IS installed: its file
  // version is read best-effort (PowerShell can time out, and some binaries
  // carry no FileVersion) and an unreadable version is reported as unknown
  // ('') rather than discarding the install.
  const locations = installLocations(deps.env);
  const candidates: Array<{ dir: string; scope: InstalledApp['scope'] }> = [
    { dir: path.win32.join(locations.user, app.productName), scope: 'user' },
  ];
  const scannedUserDir = await findExeDir(deps, locations.user, app.win.executableName);
  if (scannedUserDir) candidates.push({ dir: scannedUserDir, scope: 'user' });
  const scannedSystemDir = await findExeDir(deps, locations.system, app.win.executableName);
  if (scannedSystemDir) candidates.push({ dir: scannedSystemDir, scope: 'system' });

  for (const candidate of candidates) {
    const exePath = path.win32.join(candidate.dir, app.win.executableName);
    if (await deps.fs.exists(exePath)) {
      const version = (await readExeVersion(exePath, deps.exec)) ?? '';
      return { app: app.id, version, location: candidate.dir, scope: candidate.scope };
    }
  }
  return null;
}

function parseCommandLine(command: string): { file: string; args: string[] } {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const char of command) {
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === ' ' && !inQuotes) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  const [file, ...args] = tokens;
  if (!file) {
    throw new Error(`Could not parse uninstall command: ${command}`);
  }
  return { file, args };
}

async function clearRecords(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<void> {
  if (!deps.records) return;
  for (const scope of RECORD_SCOPES) await deps.records.remove(app.id, scope);
}

async function install(
  deps: PlatformAdapterDeps,
  trust: SignatureTrust,
  request: InstallRequest,
): Promise<InstalledApp> {
  const { app, artifact, artifactPath, signal } = request;
  assertNotSelf(app);
  if (artifact.kind !== 'win-nsis') {
    throw new Error(`win32 adapter expects artifact kind "win-nsis", got "${artifact.kind}"`);
  }

  // The installer that runs must be the bytes that were verified. The download
  // sits in a folder other same-user programs can write, so it is copied into
  // a private staging directory (ACL'd to the current user, swept on startup),
  // re-hashed THERE against the verified digest, signature-checked THERE, and
  // executed from THERE; the downloads folder copy is never executed.
  const privateDir = path.win32.join(deps.env.downloadsDir, `staging-${app.id}-${randomUUID().slice(0, 8)}`);
  assertInside(deps.env.downloadsDir, privateDir, 'win32');
  let result: ExecResult;
  try {
    await deps.fs.mkdir(privateDir);
    if (deps.env.userName) {
      // Best effort: the re-hash below is what the safety rests on.
      await deps.exec('icacls', [privateDir, '/inheritance:r', '/grant:r', `${deps.env.userName}:(OI)(CI)F`]).catch(() => undefined);
    }
    const privateInstaller = path.win32.join(privateDir, path.win32.basename(artifactPath));
    request.onStage?.('verifying');
    await deps.fs.copyFile(artifactPath, privateInstaller);
    if ((await deps.fs.sha512Base64(privateInstaller)) !== artifact.sha512) {
      throw new Error(`${path.win32.basename(artifactPath)} changed after it was verified; refusing to run it`);
    }

    // Authenticode is checked before the installer is ever executed: an
    // installer with an invalid signature, or (once Cloud itself is signed) one
    // from a different publisher, never runs.
    const verification = await trust.verify(privateInstaller, signal);
    request.onVerification?.(verification);

    // NSIS here is always oneClick + perMachine:false: there is no per-machine
    // build to target, so `request.scope` is ignored — the installer always
    // lands in the current user's per-user Programs location.
    result = await deps.exec(privateInstaller, ['/S'], { timeoutMs: 10 * 60 * 1000, signal });
  } finally {
    await deps.fs.remove(privateDir).catch(() => undefined);
  }
  if (result.code !== 0) {
    throw new Error(`Installer exited ${result.code}: ${result.stderr}`);
  }

  // Drop any earlier record so the post-install discovery reads the new
  // version rather than the previous install's.
  await clearRecords(deps, app);
  const installed = await discover(deps, app);
  if (!installed) {
    throw new Error(`Install completed but ${app.win.displayName} was not found afterward`);
  }
  await deps.records?.set(installed);
  return installed;
}

/** The directories an NSIS install may legitimately live under, per hive. */
function expectedRoots(env: PlatformEnv, scope: InstalledApp['scope']): string[] {
  const locations = installLocations(env);
  const programFiles = ['C:\\Program Files', 'C:\\Program Files (x86)'];
  if (scope === 'user') return [locations.user];
  if (scope === 'system') return programFiles;
  return [locations.user, ...programFiles];
}

/**
 * Splits a registry uninstall command into program + args (no shell is ever
 * involved) and confines it: the program must be an `.exe` inside the app's
 * install directory, and that directory must sit under an expected root.
 */
function confineUninstallCommand(
  env: PlatformEnv,
  app: SuiteAppDescriptor,
  entry: RegQueryEntry,
  scope: InstalledApp['scope'],
  command: string,
): { file: string; args: string[] } {
  const { file, args } = parseCommandLine(command);
  const location = inferInstallLocation(entry);
  if (!location) {
    throw new Error(`Refusing to run the uninstaller for ${app.win.displayName}: no install location is recorded`);
  }
  assertInsideAny(expectedRoots(env, scope), location, 'win32');
  if (path.win32.normalize(location) === path.win32.normalize(path.win32.parse(location).root)) {
    throw new Error(`Refusing to run the uninstaller for ${app.win.displayName}: install location is a drive root`);
  }
  assertInside(location, file, 'win32');
  if (!/\.exe$/i.test(file)) {
    throw new Error(`Refusing to run ${file}: the uninstaller is not an .exe`);
  }
  return { file, args };
}

async function uninstall(deps: PlatformAdapterDeps, request: UninstallRequest): Promise<void> {
  const { app, installed, removeUserData, signal } = request;
  assertNotSelf(app);

  const hive: Hive = installed.scope === 'system' ? 'HKLM' : 'HKCU';
  const entry = await findAppEntry(deps, hive, app);
  if (!entry) {
    throw new Error(`No uninstall registry entry found for ${app.win.displayName}`);
  }
  const quiet = entry.values.QuietUninstallString;
  const loud = entry.values.UninstallString;
  const uninstallCommand = quiet ?? loud;
  if (!uninstallCommand) {
    throw new Error(`Uninstall registry entry for ${app.win.displayName} has no uninstall command`);
  }
  const confined = confineUninstallCommand(deps.env, app, entry, installed.scope, uninstallCommand);
  const file = confined.file;
  const args = quiet ? confined.args : [...confined.args, '/S'];
  const result = await deps.exec(file, args, { timeoutMs: 5 * 60 * 1000, signal });
  if (result.code !== 0) {
    throw new Error(`Uninstaller exited ${result.code}: ${result.stderr}`);
  }

  await deps.records?.remove(app.id, installed.scope);

  if (removeUserData) {
    for (const name of userDataDirCandidates(app, 'win32')) {
      const dir = path.win32.join(deps.env.appDataDir, name);
      assertInside(deps.env.appDataDir, dir, 'win32');
      await deps.fs.remove(dir);
    }
    const localDir = localAppDataDir(deps.env);
    const updaterDir = path.win32.join(localDir, UPDATER_CACHE_DIR_NAMES[app.id]);
    assertInside(localDir, updaterDir, 'win32');
    if (await deps.fs.exists(updaterDir)) {
      await deps.fs.remove(updaterDir);
    }
  }
}

async function isRunning(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<boolean> {
  const exe = app.win.executableName;
  const result = await deps.exec('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH']);
  return result.code === 0 && result.stdout.toLowerCase().includes(`"${exe.toLowerCase()}"`);
}

/**
 * Without `/F`, taskkill only asks each window to close, as its own close button
 * does. Electron's helper processes have no window and make it exit non-zero
 * even when the app is closing, so the caller watches `isRunning` instead.
 */
async function requestQuit(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<void> {
  await deps.exec('taskkill', ['/IM', app.win.executableName], { timeoutMs: 15_000 });
}

async function launch(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<void> {
  if (!deps.spawnDetached) {
    throw new Error('win32 adapter requires spawnDetached to launch apps');
  }
  const exePath = path.win32.join(installed.location, app.win.executableName);
  await deps.spawnDetached(exePath, []);
}

export function createWin32PlatformAdapter(deps: PlatformAdapterDeps): PlatformAdapter {
  const trust = createSignatureTrust({
    inspect: (target, signal) => inspectWindowsFile(deps.exec, target, { signal }),
    selfTarget: deps.env.selfSignaturePath,
  });
  return {
    platform: 'win32',
    installLocations: () => installLocations(deps.env),
    systemScopeWritable: () => deps.fs.writable('C:\\Program Files'),
    discover: (app) => discover(deps, app),
    install: (request) => install(deps, trust, request),
    uninstall: (request) => uninstall(deps, request),
    isRunning: (app) => isRunning(deps, app),
    requestQuit: (app) => requestQuit(deps, app),
    launch: (app, installedApp) => launch(deps, app, installedApp),
    revealPath: (installedApp) => installedApp.location,
  };
}
