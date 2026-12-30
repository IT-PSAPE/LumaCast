// Public entry for @lumacast/installed-apps. Node only. LumaCloud installs and
// removes with the per-platform parts; an app that only wants to hand files to
// another one uses `createInstalledApps`.
import { compareVersions, isValidVersion, type InstalledApp, type SuiteAppDescriptor } from '@lumacast/suite';
import * as linuxApps from './linux';
import * as macApps from './mac';
import { createExecFn, createInstalledAppsFs, createSpawnDetached, type InstalledAppsDeps, type InstalledAppsEnv } from './system';
import * as windowsApps from './windows';

export { linuxApps, macApps, windowsApps };
export { readInfoPlist } from './info-plist';
export { assertInside, assertPlainFileName, type PathStyle } from './paths';
export { createExecFn, createInstalledAppsFs, createSpawnDetached, systemProgram } from './system';
export type { ExecFn, ExecResult, InstalledAppsDeps, InstalledAppsEnv, InstalledAppsFs } from './system';
export type { RegQueryEntry } from './win32-registry';

export interface InstalledApps {
  /** The installed copy of an app, or null. */
  find: (app: SuiteAppDescriptor) => Promise<InstalledApp | null>;
  /** Starts it, or hands the files to it when it is running. It keeps running when this app quits. */
  open: (app: SuiteAppDescriptor, installed: InstalledApp, files: readonly string[]) => Promise<void>;
}

/** Whether the installed copy is new enough to open files. An older one, or one of unknown age, would start without them. */
export function canOpenFiles(app: SuiteAppDescriptor, { version }: InstalledApp): boolean {
  return app.opensFilesSince !== undefined && isValidVersion(version, app.versionScheme)
    && compareVersions(version, app.opensFilesSince, app.versionScheme) >= 0;
}

const byPlatform = { darwin: macApps, linux: linuxApps, win32: windowsApps } as const;

export function createInstalledApps(env: InstalledAppsEnv, overrides: Partial<InstalledAppsDeps> = {}): InstalledApps {
  const deps: InstalledAppsDeps = { env, exec: createExecFn(env.platform), fs: createInstalledAppsFs(), spawnDetached: createSpawnDetached(), ...overrides };
  const { discover, launch } = byPlatform[env.platform];
  return {
    find: (app) => discover(deps, app),
    open: (app, installed, files) => launch(deps, app, installed, files),
  };
}
