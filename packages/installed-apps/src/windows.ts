// Every managed app ships an NSIS installer (apps/*/electron-builder.yml) that
// registers itself in Windows' uninstall list under a key derived from its app
// id (`win.uninstallKey`). That key is the app's identity here. Display names,
// folders and executable names are not: the retired "Recast" (com.recast.app)
// shares all three with today's Recast, and both can be installed side by side.
//
// A registry entry only proves that an app was installed once. It counts as
// installed while its executable is still in the registered folder.
//
// `path.win32` is used explicitly throughout, so tests run this on any system.
import path from 'node:path';
import type { InstalledApp, SuiteAppDescriptor } from '@lumacast/suite';
import type { InstalledAppsDeps, InstalledAppsEnv } from './system';
import { parseRegQueryOutput, type RegQueryEntry } from './win32-registry';

export const UNINSTALL_SUBKEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

export type Hive = 'HKCU' | 'HKLM';
export const HIVES: readonly Hive[] = ['HKCU', 'HKLM'];

export function installLocations(env: InstalledAppsEnv): Record<'user' | 'system', string> {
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

export async function readEntry(deps: InstalledAppsDeps, hive: Hive, app: SuiteAppDescriptor): Promise<RegQueryEntry | null> {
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
export async function locate(
  deps: InstalledAppsDeps,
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

export async function discover(deps: InstalledAppsDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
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

export function parseCommandLine(command: string): { file: string; args: string[] } {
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

export async function launch(deps: InstalledAppsDeps, app: SuiteAppDescriptor, installed: InstalledApp, files: readonly string[] = []): Promise<void> {
  if (!deps.spawnDetached) {
    throw new Error('Starting an app on Windows needs spawnDetached');
  }
  const exePath = path.win32.join(installed.location, app.win.executableName);
  await deps.spawnDetached(exePath, files);
}

