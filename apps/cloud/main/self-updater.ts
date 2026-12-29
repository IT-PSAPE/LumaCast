// Wraps electron-updater's `autoUpdater` (generic provider, configured in
// electron-builder.yml) into the typed SelfUpdateState the renderer renders.
// No dialogs here — unlike apps/cast/main/app-updater.ts, which drives
// message boxes directly, Cloud's own update flow is just another part of
// the suite-manager UI, so the state is pushed and the renderer decides how
// to show it.
import { EventEmitter } from 'node:events';
import { app } from 'electron';
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater';
import { UNSIGNED_REFUSAL, type SelfUpdateState, type SelfUpdateStatus } from '../shared/desktop-api';
import type { SelfUpdateTrust } from './suite/release-trust';

export interface SelfUpdaterOptions {
  now?: () => Date;
  /**
   * The signed-manifest gate. With a trusted key embedded, an update
   * is offered, downloaded and installed only if the feed's files match the
   * release's signed manifest; otherwise it fails closed.
   */
  trust?: SelfUpdateTrust;
  /** Asked before the restart; false keeps LumaCloud running with the update still ready. */
  beforeRestart?: () => Promise<boolean>;
  /** The restart it agreed to did not happen. */
  onRestartFailed?: () => void;
}

/** A restart that has not ended the app by then did not happen. */
const RESTART_TIMEOUT_MS = 30_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SelfUpdater extends EventEmitter<{ change: [SelfUpdateState] }> {
  private status: SelfUpdateStatus;
  private availableVersion: string | null = null;
  private percent: number | null = null;
  private error: string | null = null;
  private checkedAt: string | null = null;
  private updater: Promise<AppUpdater> | null = null;
  private installPromise: Promise<void> | null = null;
  private startupCheckScheduled = false;
  private verifiedVersion: string | null = null;
  private downloadedFile: string | null = null;
  private verification: Promise<void> = Promise.resolve();
  private readonly now: () => Date;
  private readonly trust: SelfUpdateTrust | undefined;
  private readonly beforeRestart: () => Promise<boolean>;
  private readonly onRestartFailed: () => void;
  private restarting = false;

  constructor(options: SelfUpdaterOptions = {}) {
    super();
    this.now = options.now ?? (() => new Date());
    this.trust = options.trust;
    this.beforeRestart = options.beforeRestart ?? (async () => true);
    this.onRestartFailed = options.onRestartFailed ?? (() => {});
    this.status = app.isPackaged ? 'idle' : 'unavailable';
  }

  /**
   * Loaded on first use: it is slow to load, and the window should not wait for
   * it. `autoUpdater` is a CommonJS getter, which `import()` offers on `default` only.
   */
  private loadUpdater(): Promise<AppUpdater> {
    this.updater ??= import('electron-updater').then((module) => this.configure(module.default.autoUpdater));
    return this.updater;
  }

  private configure(autoUpdater: AppUpdater): AppUpdater {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('checking-for-update', () => {
      this.apply({ status: 'checking', error: null });
    });
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      if (!this.trust?.required) {
        this.apply({ status: 'available', availableVersion: info.version, percent: null, error: null });
        return;
      }
      // Hold the 'checking' state until the signed manifest vouches for the files.
      this.verifiedVersion = null;
      const trust = this.trust;
      this.verification = trust
        .verifyAvailable(info.version, info.files)
        .then(() => {
          this.verifiedVersion = info.version;
          this.apply({ status: 'available', availableVersion: info.version, percent: null, error: null });
        })
        .catch((error: unknown) => {
          this.apply({ status: 'error', availableVersion: null, percent: null, error: messageOf(error) });
        });
    });
    autoUpdater.on('update-not-available', () => {
      this.apply({ status: 'up-to-date', availableVersion: null, percent: null, error: null });
    });
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.apply({ status: 'downloading', percent: progress.percent });
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo & { downloadedFile?: string }) => {
      this.downloadedFile = info.downloadedFile ?? null;
      // macOS refuses an unsigned app while the update is handed over, just before this event.
      if (this.status === 'error' && UNSIGNED_REFUSAL.test(this.error ?? '')) return;
      if (!this.trust?.required) {
        this.apply({ status: 'ready', availableVersion: info.version, percent: 100, error: null });
        return;
      }
      this.verification = this.verifyDownloadedFile(info.version).then(
        () => this.apply({ status: 'ready', availableVersion: info.version, percent: 100, error: null }),
        (error: unknown) => this.apply({ status: 'error', percent: null, error: messageOf(error) }),
      );
    });
    autoUpdater.on('error', (error: Error) => {
      this.apply({ status: 'error', error: error.message });
    });
    return autoUpdater;
  }

  state(): SelfUpdateState {
    return {
      status: this.status,
      availableVersion: this.availableVersion,
      percent: this.percent,
      error: this.error,
      checkedAt: this.checkedAt,
    };
  }

  async check(): Promise<SelfUpdateState> {
    if (!app.isPackaged) return this.state();
    // A check must not replace a download that is running or waits for a restart.
    if (this.status === 'downloading' || this.status === 'ready') return this.state();

    this.checkedAt = this.now().toISOString();
    this.apply({ status: 'checking', availableVersion: null, error: null });

    try {
      await (await this.loadUpdater()).checkForUpdates();
    } catch (error) {
      this.apply({ status: 'error', error: messageOf(error) });
    }
    await this.verification;
    return this.state();
  }

  async download(): Promise<void> {
    if (!app.isPackaged) return;
    if (this.trust?.required && this.verifiedVersion === null) {
      await this.verification;
      if (this.verifiedVersion === null) throw new Error(this.error ?? 'Release signature missing or invalid: the update was not verified');
    }
    this.apply({ status: 'downloading', percent: null, error: null });
    try {
      await (await this.loadUpdater()).downloadUpdate();
      await this.verification;
    } catch (error) {
      this.apply({ status: 'error', error: messageOf(error) });
      throw error;
    }
  }

  /** The downloaded installer must still match the signed manifest. */
  private async verifyDownloadedFile(version: string): Promise<void> {
    if (!this.trust?.required) return;
    if (!this.downloadedFile) throw new Error('Release signature missing or invalid: the downloaded update could not be located');
    await this.trust.verifyDownloaded(version, this.downloadedFile);
  }

  /** Restarts into the downloaded update. A second call while the first still verifies joins it. */
  async installAndRestart(): Promise<void> {
    if (!app.isPackaged) return;
    if (this.installPromise) {
      await this.installPromise;
      return;
    }
    this.installPromise = this.runInstallAndRestart();
    try {
      await this.installPromise;
    } finally {
      this.installPromise = null;
      // Some failures are silent, such as a password prompt that was closed.
      if (this.restarting) setTimeout(() => this.restartEnded(), RESTART_TIMEOUT_MS).unref?.();
    }
  }

  private async runInstallAndRestart(): Promise<void> {
    await this.verification;
    if (this.status !== 'ready') {
      throw new Error(this.error ?? 'No Cloud update is ready to install');
    }
    if (!(await this.beforeRestart())) return;
    this.restarting = true;
    if (this.trust?.required && this.availableVersion) {
      // The installer sits in a user-writable cache; check it again at the last moment.
      try {
        await this.verifyDownloadedFile(this.availableVersion);
      } catch (error) {
        this.apply({ status: 'error', percent: null, error: messageOf(error) });
        throw error;
      }
    }
    (await this.loadUpdater()).quitAndInstall();
  }

  /** Schedules one availability check after background checking is enabled. */
  scheduleStartupCheck(): void {
    if (!app.isPackaged || this.startupCheckScheduled) return;
    this.startupCheckScheduled = true;
    setTimeout(() => {
      void this.check();
    }, 1500).unref();
  }

  /** The app is still here, so whatever waits for the restart has to go on. */
  private restartEnded(): void {
    if (!this.restarting) return;
    this.restarting = false;
    this.onRestartFailed();
  }

  private apply(patch: Partial<SelfUpdateState>): void {
    if (patch.status !== undefined) this.status = patch.status;
    if (this.status === 'error') this.restartEnded();
    if (patch.availableVersion !== undefined) this.availableVersion = patch.availableVersion;
    if (patch.percent !== undefined) this.percent = patch.percent;
    if (patch.error !== undefined) this.error = patch.error;
    if (patch.checkedAt !== undefined) this.checkedAt = patch.checkedAt;
    this.emit('change', this.state());
  }
}
