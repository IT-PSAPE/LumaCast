// The Windows platform adapter: every managed app ships an NSIS installer
// (apps/*/electron-builder.yml) that registers itself in Windows' uninstall
// list under a key derived from its app id (`win.uninstallKey`). That key is the
// app's identity here. Display names, folders and executable names are not: the
// retired "Recast" (com.recast.app) shares all three with today's Recast, and
// both can be installed side by side.
//
// A registry entry only proves that an app was installed once. It counts as
// installed while its executable is still in the registered folder.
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
import { assertInside, assertNotSelf } from './safety';
import {
  createSignatureTrust,
  inspectWindowsFile,
  psQuote,
  type SignatureTrust,
} from './signature';
import { UPDATER_CACHE_DIR_NAMES, removeUserDataDir, userDataDirCandidates } from './user-data-names';
import { parseRegQueryOutput, type RegQueryEntry } from './win32-registry';

const UNINSTALL_SUBKEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

/** How long an uninstaller may keep working after the program Cloud started has returned. */
const UNINSTALL_TIMEOUT_MS = 2 * 60_000;
const UNINSTALL_POLL_MS = 500;

type Hive = 'HKCU' | 'HKLM';
const HIVES: readonly Hive[] = ['HKCU', 'HKLM'];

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

async function readEntry(deps: PlatformAdapterDeps, hive: Hive, app: SuiteAppDescriptor): Promise<RegQueryEntry | null> {
  const result = await deps.exec('reg', ['query', `${hive}\\${UNINSTALL_SUBKEY}\\${app.win.uninstallKey}`]);
  if (result.code !== 0) return null;
  const suffix = `\\${app.win.uninstallKey}`;
  return parseRegQueryOutput(result.stdout).find((entry) => entry.key.toLowerCase().endsWith(suffix)) ?? null;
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

/** The registered folder, and whether the app's executable is still in it. */
async function locate(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  entry: RegQueryEntry,
): Promise<{ location: string; present: boolean }> {
  const registered = inferInstallLocation(entry);
  // reg.exe prints in the console's code page, which damages letters outside it
  // in the user's folder name. The path up to Local\Programs is known without it.
  const repaired = registered.replace(/^.*\\AppData\\Local\\Programs(?=\\)/i, () => installLocations(deps.env).user);
  for (const location of new Set([registered, repaired])) {
    if (location && (await deps.fs.exists(path.win32.join(location, app.win.executableName)))) return { location, present: true };
  }
  return { location: repaired, present: false };
}

async function discover(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  for (const hive of HIVES) {
    const entry = await readEntry(deps, hive, app);
    if (!entry) continue;
    const { location, present } = await locate(deps, app, entry);
    if (!present) continue;
    // An empty version means "unknown": '0.0.0' parses as a real semver and
    // would render as "update available" instead of deriving the 'unknown' state.
    return { app: app.id, version: (entry.values.DisplayVersion ?? '').trim(), location, scope: hive === 'HKLM' ? 'system' : 'user' };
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
    throw new Error(stoppedEarly(app, 'installer', result));
  }

  const installed = await discover(deps, app);
  if (!installed) {
    throw new Error(`Install completed but ${app.productName} was not found afterward`);
  }
  return installed;
}

function stoppedEarly(app: SuiteAppDescriptor, program: 'installer' | 'uninstaller', result: ExecResult): string {
  const detail = result.stderr.trim();
  return `The ${app.productName} ${program} stopped before it finished (code ${result.code})${detail ? `: ${detail}` : '.'}`;
}

/**
 * The registered uninstall command, or null when the entry has none. The program
 * is always this app's own uninstaller in its install folder, whatever else the
 * entry names. No shell is ever involved.
 */
function uninstallCommand(app: SuiteAppDescriptor, entry: RegQueryEntry, location: string): { file: string; args: string[] } | null {
  const quiet = entry.values.QuietUninstallString;
  const command = quiet ?? entry.values.UninstallString;
  if (!command) return null;
  const { file, args } = parseCommandLine(command);
  const name = `Uninstall ${app.productName}.exe`;
  if (path.win32.basename(file).toLowerCase() !== name.toLowerCase()) {
    throw new Error(`Refusing to run ${file}: it is not the ${app.productName} uninstaller`);
  }
  return { file: path.win32.join(location, name), args: quiet ? args : [...args, '/S'] };
}

async function removeEntry(deps: PlatformAdapterDeps, hive: Hive, app: SuiteAppDescriptor): Promise<boolean> {
  await deps.exec('reg', ['delete', `${hive}\\${UNINSTALL_SUBKEY}\\${app.win.uninstallKey}`, '/f']);
  await deps.exec('reg', ['delete', `${hive}\\Software\\${app.win.uninstallKey}`, '/f']);
  return (await readEntry(deps, hive, app)) === null;
}

/**
 * An NSIS uninstaller copies itself elsewhere, starts the copy and returns at
 * once. The copy deletes the files first and its registry entry last, so the
 * app is only gone when the entry is.
 */
async function waitForUninstaller(deps: PlatformAdapterDeps, hive: Hive, app: SuiteAppDescriptor, location: string): Promise<void> {
  const deadline = Date.now() + UNINSTALL_TIMEOUT_MS;
  while (await readEntry(deps, hive, app)) {
    if (Date.now() >= deadline) {
      if (!(await deps.fs.exists(path.win32.join(location, app.win.executableName)))) return;
      throw new Error(`The ${app.productName} uninstaller did not finish.`);
    }
    await new Promise((resolve) => setTimeout(resolve, UNINSTALL_POLL_MS));
  }
}

async function removeProgram(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, hive: Hive, signal?: AbortSignal): Promise<void> {
  const entry = await readEntry(deps, hive, app);
  if (!entry) return;
  const { location, present } = await locate(deps, app, entry);
  if (present) {
    if (path.win32.normalize(location) === path.win32.parse(location).root) {
      throw new Error(`Refusing to uninstall ${app.productName}: it is installed at the top of a drive (${location})`);
    }
    const command = uninstallCommand(app, entry, location);
    if (command && (await deps.fs.exists(command.file))) {
      const result = await deps.exec(command.file, command.args, { timeoutMs: 5 * 60 * 1000, signal });
      if (result.code !== 0) throw new Error(stoppedEarly(app, 'uninstaller', result));
      await waitForUninstaller(deps, hive, app, location);
    } else if (path.win32.dirname(location).toLowerCase() === installLocations(deps.env).user.toLowerCase()) {
      await deps.fs.remove(location);
    } else {
      // A folder the user picked can hold more than the app.
      throw new Error(`The ${app.productName} uninstaller is missing from ${location}. Install ${app.productName} again, then uninstall it.`);
    }
  }
  // Still listed: the files went without their uninstaller.
  if ((await readEntry(deps, hive, app)) && !(await removeEntry(deps, hive, app))) {
    throw new Error(`${app.productName} was removed, but Windows still lists it as installed.`);
  }
}

async function uninstall(deps: PlatformAdapterDeps, request: UninstallRequest): Promise<void> {
  const { app, installed, removeUserData, signal } = request;
  assertNotSelf(app);

  if (installed) {
    await removeProgram(deps, app, installed.scope === 'system' ? 'HKLM' : 'HKCU', signal);
  } else {
    // Only leftovers: an entry whose files are gone. One that needs
    // administrator rights to delete does no harm, since it is never discovered.
    for (const hive of HIVES) {
      const entry = await readEntry(deps, hive, app);
      if (entry && !(await locate(deps, app, entry)).present) await removeEntry(deps, hive, app);
    }
  }

  if (removeUserData) {
    for (const name of userDataDirCandidates(app, 'win32')) {
      const dir = path.win32.join(deps.env.appDataDir, name);
      assertInside(deps.env.appDataDir, dir, 'win32');
      await removeUserDataDir(deps.fs, app, dir);
    }
    const localDir = localAppDataDir(deps.env);
    for (const name of UPDATER_CACHE_DIR_NAMES[app.id]) {
      const updaterDir = path.win32.join(localDir, name);
      assertInside(localDir, updaterDir, 'win32');
      await deps.fs.remove(updaterDir);
    }
  }
}

/**
 * The processes of this install, or null when their paths cannot be read. Two
 * programs can share an executable name (`Recast.exe`), so a process counts only
 * when it runs from a folder with this install's name, or hides its path.
 */
async function runningProcesses(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<string[] | null> {
  const exe = app.win.executableName;
  const listed = await deps.exec('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH']);
  if (listed.code !== 0 || !listed.stdout.toLowerCase().includes(`"${exe.toLowerCase()}"`)) return [];
  const ending = `\\${path.win32.join(path.win32.basename(installed.location), exe)}`;
  const command =
    `Get-Process -Name ${psQuote(path.win32.parse(exe).name)} -ErrorAction SilentlyContinue | ` +
    `Where-Object { -not $_.Path -or $_.Path.EndsWith(${psQuote(ending)}, 'OrdinalIgnoreCase') } | ` +
    'ForEach-Object { $_.Id }; exit 0';
  try {
    const result = await deps.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeoutMs: 15_000 });
    return result.code === 0 ? result.stdout.split(/\s+/).filter((id) => /^\d+$/.test(id)) : null;
  } catch {
    return null;
  }
}

async function isRunning(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<boolean> {
  // Unknown counts as running: replacing an open app is the worse mistake.
  return (await runningProcesses(deps, app, installed))?.length !== 0;
}

/**
 * Without `/F`, taskkill only asks each window to close, as its own close button
 * does. Electron's helper processes have no window and make it exit non-zero
 * even when the app is closing, so the caller watches `isRunning` instead.
 */
async function requestQuit(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<void> {
  const processes = await runningProcesses(deps, app, installed);
  if (processes?.length === 0) return;
  const target = processes ? processes.flatMap((id) => ['/PID', id]) : ['/IM', app.win.executableName];
  await deps.exec('taskkill', target, { timeoutMs: 15_000 });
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
    isRunning: (app, installedApp) => isRunning(deps, app, installedApp),
    requestQuit: (app, installedApp) => requestQuit(deps, app, installedApp),
    launch: (app, installedApp) => launch(deps, app, installedApp),
    revealPath: (installedApp) => installedApp.location,
  };
}
