// The LumaCloud renderer's entire privileged surface, and the only module both
// processes depend on. It is a contract boundary, not code: no Electron, no
// Node builtins, and no main-process module may be named here, so the same
// shape is importable from main (which implements it over IPC) and from the
// renderer (which consumes `window.lumacloud`). Suite data types come from
// @lumacast/suite, which is renderer-safe by construction.
import type {
  AppRelease,
  AppState,
  HostArch,
  HostPlatform,
  SuiteAppId,
} from '@lumacast/suite';

/** Where Cloud puts the apps it installs. */
export type InstallScope = 'user' | 'system';

export interface HostInfo {
  platform: HostPlatform;
  arch: HostArch;
  /** LumaCloud's own version (`app.getVersion()`). */
  cloudVersion: string;
  /** False in `electron-vite dev`: installs still work, self-update does not. */
  packaged: boolean;
  /** Absolute install directory for each scope on this host. */
  installLocations: Record<InstallScope, string>;
  /** Whether the system-scope location is writable without elevation. */
  systemScopeWritable: boolean;
}

/**
 * A grant is the user's explicit consent for Cloud to install, update,
 * downgrade, uninstall, and launch one managed identity. Main refuses every
 * one of those for an identity without a grant, so the renderer must ask
 * first. Cloud's own identity is managed by its self-updater, never by a
 * grant.
 */
export interface PermissionGrant {
  bundleId: string;
  app: SuiteAppId;
  grantedAt: string;
}

export interface CloudSettings {
  installScope: InstallScope;
  /** Refresh the catalog when the window opens. */
  checkOnLaunch: boolean;
  /** Continue checking for updates and notifying while the window is closed. */
  checkInBackground: boolean;
  grants: PermissionGrant[];
}

export type CloudSettingsPatch = Partial<Pick<CloudSettings, 'installScope' | 'checkOnLaunch' | 'checkInBackground'>>;

export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SuiteOverview {
  host: HostInfo;
  settings: CloudSettings;
  catalog: {
    status: CatalogStatus;
    /** ISO time of the last successful fetch, null before the first. */
    fetchedAt: string | null;
    /** Set when status is 'error'. */
    error: string | null;
  };
  /** One entry per managed app, in registry order (Cloud included). */
  apps: AppState[];
  selfUpdate: SelfUpdateState;
}

export type OperationKind = 'install' | 'update' | 'downgrade' | 'uninstall';

export type OperationStatus =
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'closing' // waiting for the open app to quit before it is replaced
  | 'installing'
  | 'removing'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface OperationProgress {
  transferred: number;
  total: number | null;
  /** 0–100, or null when the total is unknown. */
  percent: number | null;
  bytesPerSecond: number | null;
  /** The connection was lost, and the download waits to continue where it stopped. */
  reconnecting?: boolean;
}

/**
 * What the OS signature check concluded about a downloaded artifact.
 * `verified`: validly signed by the same team/publisher as LumaCloud itself.
 * `signed`: validly signed, but LumaCloud is unsigned so there is no trust
 * anchor to compare against. `unverified`: no OS signature (or none the
 * platform can check) — shown to the user as an unverified publisher.
 */
export type ArtifactTrust = 'verified' | 'signed' | 'unverified';

export interface ArtifactVerification {
  trust: ArtifactTrust;
  /** Team identifier (macOS) or certificate common name (Windows); null when unsigned. */
  signer: string | null;
  message: string;
}

/** Machine-readable failure causes the UI offers specific recovery for. */
export type OperationErrorCode = 'app-running' | 'signature' | 'untrusted-url' | 'user-data' | 'network' | 'disk-full';

export interface OperationSnapshot {
  id: string;
  app: SuiteAppId;
  kind: OperationKind;
  /** The version being installed, or the version being removed. */
  version: string;
  status: OperationStatus;
  progress: OperationProgress;
  error: string | null;
  /** Set on a failed operation when the cause has a dedicated recovery. */
  errorCode: OperationErrorCode | null;
  /** For an uninstall: whether the app's user data was also removed (needed to retry it faithfully). */
  removeUserData?: boolean;
  /** The signature verdict, once the artifact has been checked; null before. */
  verification: ArtifactVerification | null;
  startedAt: string;
  finishedAt: string | null;
}

/** LumaCloud's own electron-updater state, surfaced instead of dialogs. */
export type SelfUpdateStatus =
  | 'unavailable' // unpackaged build
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error';

/** What macOS says when it refuses to replace an app that is not signed. */
export const UNSIGNED_REFUSAL = /code signature/i;

export interface SelfUpdateState {
  status: SelfUpdateStatus;
  availableVersion: string | null;
  percent: number | null;
  error: string | null;
  checkedAt: string | null;
}

/** LumaCloud's CPU and memory across all of its processes, for the status bar. */
export interface SystemFigures {
  /** Percent of one core, rounded to 0.1. */
  cpuPercent: number;
  memoryBytes: number;
}

/** Application-menu commands that open renderer UI. */
export type MenuCommand = 'open-settings';

export interface UninstallOptions {
  removeUserData?: boolean;
}

export interface CloudDesktopAPI {
  overview: () => Promise<SuiteOverview>;
  /** Re-fetches the catalog, rescans installed apps, and starts a check for LumaCloud's own update. */
  refresh: () => Promise<SuiteOverview>;
  /** Every installable release for an app, newest first. */
  releases: (app: SuiteAppId) => Promise<AppRelease[]>;

  grant: (app: SuiteAppId) => Promise<CloudSettings>;
  revoke: (app: SuiteAppId) => Promise<CloudSettings>;
  updateSettings: (patch: CloudSettingsPatch) => Promise<CloudSettings>;

  /**
   * Installs `version`, or the latest when omitted. Main labels the operation
   * install/update/downgrade from what is on disk. Resolves with the queued
   * operation; progress arrives through `onOperation`.
   */
  install: (app: SuiteAppId, version?: string) => Promise<OperationSnapshot>;
  uninstall: (app: SuiteAppId, options?: UninstallOptions) => Promise<OperationSnapshot>;
  cancel: (operationId: string) => Promise<void>;
  operations: () => Promise<OperationSnapshot[]>;

  open: (app: SuiteAppId) => Promise<void>;
  reveal: (app: SuiteAppId) => Promise<void>;
  /** Opens LumaCloud's log folder in the OS file manager. */
  openLogs: () => Promise<void>;
  /** Opens a release's GitHub notes in the OS browser. */
  openReleaseNotes: (app: SuiteAppId, version: string) => Promise<void>;

  checkForSelfUpdate: () => Promise<SelfUpdateState>;
  /** Downloads Cloud's `available` update. Progress, `ready` and failures arrive through `onOverview`. */
  downloadSelfUpdate: () => Promise<void>;
  /** Restarts into Cloud's downloaded update; only once it is `ready`. */
  installSelfUpdate: () => Promise<void>;

  /** One reading of LumaCloud's CPU and memory; the status bar polls it while the window is visible. */
  systemFigures: () => Promise<SystemFigures>;

  /** Pops up the native application menu at a point in the window; the title bar's menu button uses it on Windows and Linux. */
  showApplicationMenu: (x: number, y: number) => Promise<void>;

  onOverview: (callback: (overview: SuiteOverview) => void) => () => void;
  onOperation: (callback: (operation: OperationSnapshot) => void) => () => void;
  /** Settings… in the application menu, and any later menu command that opens renderer UI. */
  onMenuCommand: (callback: (command: MenuCommand) => void) => () => void;
}

declare global {
  interface Window {
    lumacloud?: CloudDesktopAPI;
  }
}
