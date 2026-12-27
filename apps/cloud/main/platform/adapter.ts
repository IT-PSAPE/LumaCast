// The per-platform seam of the suite manager. Everything that touches the
// filesystem layout of an installed app, a package manager, the registry, or
// an installer binary lives behind this interface, one implementation per
// platform (darwin.ts, win32.ts, linux.ts). Everything above it — catalog,
// download, verification, permissions, operations, IPC — is platform-neutral.
//
// Implementations receive their side effects (`exec`, `fs`) injected so the
// caller can provide a platform-specific implementation.
import type {
  HostArch,
  HostPlatform,
  InstallArtifact,
  InstalledApp,
  SuiteAppDescriptor,
  SuiteAppId,
} from '@lumacast/suite';
import type { ArtifactVerification, InstallScope } from '../../shared/desktop-api';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The user dismissed the system's administrator prompt. Nothing was changed, so
 * the operation ends as cancelled rather than failed (`AbortError`, like Cancel).
 */
export class PermissionDeclinedError extends Error {
  constructor() {
    super('Administrator permission was not given.');
    this.name = 'AbortError';
  }
}

/** Shared refusal used when a mutation would replace or remove a running app. */
export class AppRunningError extends Error {
  readonly code = 'app-running';

  constructor(productName: string) {
    super(`${productName} is still open.`);
    this.name = 'AppRunningError';
  }
}

/** Runs a program without a shell. Rejects only when the program cannot start. */
export type ExecFn = (
  file: string,
  args: readonly string[],
  options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

export interface PlatformFs {
  exists: (path: string) => Promise<boolean>;
  /** True only for a regular file (not a directory or a symlink). */
  isFile: (path: string) => Promise<boolean>;
  /** Canonical absolute path, resolving symlinks. */
  realPath: (path: string) => Promise<string>;
  readFile: (path: string) => Promise<string>;
  readDir: (path: string) => Promise<string[]>;
  mkdir: (path: string) => Promise<void>;
  copyFile: (from: string, to: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
  chmod: (path: string, mode: number) => Promise<void>;
  /** True when the directory can be written without elevation. */
  writable: (path: string) => Promise<boolean>;
  /** Moves a path to the OS trash (`shell.trashItem`). */
  trash: (path: string) => Promise<void>;
  /** Streaming SHA-512 of a file, base64 (never buffers the whole file). */
  sha512Base64: (path: string) => Promise<string>;
}

export interface PlatformEnv {
  platform: HostPlatform;
  arch: HostArch;
  homeDir: string;
  /**
   * What carries Cloud's own code signature: the `.app` bundle on macOS, the
   * executable on Windows. Undefined for an unpackaged (dev) build and on
   * Linux, which makes Cloud count as unsigned for the trust policy.
   */
  selfSignaturePath?: string;
  /** `app.getPath('appData')` — the parent of every app's user-data dir. */
  appDataDir: string;
  /** Cloud's own temp/download directory. */
  downloadsDir: string;
  /** The signed-in OS user (Windows: used to restrict private staging directories to that user). */
  userName?: string;
}

export interface InstallRequest {
  app: SuiteAppDescriptor;
  artifact: InstallArtifact;
  /** Absolute path of the downloaded, hash-verified artifact. */
  artifactPath: string;
  scope: InstallScope;
  signal?: AbortSignal;
  /** Reported while extracting/installing when the step can measure it. */
  onStage?: (stage: string) => void;
  /**
   * Called once the artifact's OS signature has been checked, before anything
   * is executed or replaced. An artifact that must not run rejects instead.
   */
  onVerification?: (verification: ArtifactVerification) => void;
}

export interface UninstallRequest {
  app: SuiteAppDescriptor;
  /** Null when the app is already gone: only what it left behind is cleaned up. */
  installed: InstalledApp | null;
  removeUserData: boolean;
  signal?: AbortSignal;
}

/**
 * A replacement in flight, written BEFORE the old bundle is moved aside and
 * cleared once the swap is committed or rolled back. If Cloud dies in between,
 * the entry is what lets the next launch finish or undo the replace.
 */
export interface ReplaceJournalEntry {
  id: string;
  app: SuiteAppId;
  targetPath: string;
  backupPath: string;
  startedAt: string;
}

export interface ReplaceJournal {
  begin: (entry: ReplaceJournalEntry) => Promise<void>;
  end: (id: string) => Promise<void>;
  pending: () => ReplaceJournalEntry[];
}

/** What startup recovery did about one interrupted replacement. */
export interface RecoveryAction {
  app: SuiteAppId;
  path: string;
  /** `restored`: the previous app was put back. `completed`: the new app was already in place, the backup was dropped. */
  outcome: 'restored' | 'completed' | 'removed-orphan' | 'needs-attention';
  detail?: string;
}

export interface PlatformAdapter {
  readonly platform: HostPlatform;
  /** Absolute install directory per scope. */
  installLocations: () => Record<InstallScope, string>;
  systemScopeWritable: () => Promise<boolean>;
  /** Finds an installed copy of one app; null when absent. */
  discover: (app: SuiteAppDescriptor) => Promise<InstalledApp | null>;
  /** Installs (or replaces) the app from a verified artifact. Returns the new install. */
  install: (request: InstallRequest) => Promise<InstalledApp>;
  uninstall: (request: UninstallRequest) => Promise<void>;
  /** Whether the installed app has a running process (replace/uninstall must wait for it to quit). */
  isRunning: (app: SuiteAppDescriptor, installed: InstalledApp) => Promise<boolean>;
  /**
   * Asks a running app to quit the way a user would, so it can save its work and
   * confirm first (LumaCast does while it is live). Returns once asked, not once
   * it has quit, and never forces it. Absent where the platform has no such
   * request: on Linux only SIGTERM exists, which ends a live stream unasked.
   */
  requestQuit?: (app: SuiteAppDescriptor, installed: InstalledApp) => Promise<void>;
  launch: (app: SuiteAppDescriptor, installed: InstalledApp) => Promise<void>;
  /** The path to reveal in the file manager for an installed app. */
  revealPath: (installed: InstalledApp) => string;
  /**
   * Startup recovery for an install that was interrupted (crash, power loss)
   * while replacing an app: completes or rolls back from the journal and sweeps
   * orphaned backups. Run once before any operation is accepted.
   */
  recover?: () => Promise<RecoveryAction[]>;
}

/**
 * Where each install landed, recorded by `install()` and looked at first by
 * `discover()`, which still checks the app's identity there. Used on macOS only:
 * Windows and Linux keep their own list. Keyed per app id and per scope. `get`
 * is synchronous (served from memory).
 */
export interface InstallRecords {
  get: (app: InstalledApp['app'], scope: InstalledApp['scope']) => InstalledApp | undefined;
  set: (installed: InstalledApp) => Promise<void>;
  remove: (app: InstalledApp['app'], scope: InstalledApp['scope']) => Promise<void>;
}

export const RECORD_SCOPES: ReadonlyArray<InstalledApp['scope']> = ['user', 'system', 'unknown'];

export interface PlatformAdapterDeps {
  env: PlatformEnv;
  /** Optional so adapters stay usable (and testable) without persistence. */
  records?: InstallRecords;
  /** Optional so adapters stay usable (and testable) without persistence. */
  journal?: ReplaceJournal;
  exec: ExecFn;
  fs: PlatformFs;
  /**
   * Spawns a detached, unwaited process. Used to launch an installed app on
   * win32/linux, since `ExecFn` waits for exit (darwin uses `exec('open', …)`
   * instead, which returns once the app is asked to open). Optional so a
   * `PlatformAdapterDeps` built before this field existed still typechecks.
   */
  spawnDetached?: (file: string, args: readonly string[]) => Promise<void>;
}
