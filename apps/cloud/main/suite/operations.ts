// Serializes every install/update/downgrade/uninstall through one queue: at
// most one operation runs at a time, so two apps installing at once (or a
// user mashing "update" twice) can never race the downloads directory or the
// platform adapter. Everything the queue touches is injected, so tests drive
// it with fake catalogs/adapters instead of real network and disk access.
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { describeError, noopLog, type AppLog } from '../app-log';
import {
  compareVersions,
  isValidVersion,
  selectInstallArtifact,
  suiteApp,
  type AppRelease,
  type HostArch,
  type HostPlatform,
  type InstalledApp,
  type SuiteAppId,
  type UpdateMetadata,
  type VersionScheme,
} from '@lumacast/suite';
import type {
  ArtifactVerification,
  CloudSettings,
  OperationErrorCode,
  OperationKind,
  OperationProgress,
  OperationSnapshot,
  OperationStatus,
} from '../../shared/desktop-api';
import { AppRunningError, type PlatformAdapter } from '../platform/adapter';
import { assertInside, assertPlainFileName } from '../platform/safety';
import { assertManaged } from './permissions';
import { discardPartialDownloads, downloadArtifact } from './download';
import type { ReleaseTrust } from './release-trust';

/** The last 50 finished operations are kept; older ones are dropped. */
const MAX_FINISHED_OPERATIONS = 50;

/**
 * Statuses past the point of no return: bytes are being verified, replaced or
 * removed on disk, or an open app was closed for it and must be reopened, so the operation cannot be cancelled and quitting must
 * wait for it.
 */
const UNCANCELLABLE_ACTIVE_STATUSES: ReadonlySet<OperationStatus> = new Set([
  'verifying',
  'closing',
  'installing',
  'removing',
]);

export function isUncancellableActive(status: OperationStatus): boolean {
  return UNCANCELLABLE_ACTIVE_STATUSES.has(status);
}

const ERROR_CODES: readonly OperationErrorCode[] = ['app-running', 'signature', 'untrusted-url', 'user-data', 'network', 'disk-full'];

function errorCodeOf(error: unknown): OperationErrorCode | null {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && (ERROR_CODES as readonly string[]).includes(code) ? (code as OperationErrorCode) : null;
}

/** Long enough to answer LumaCast's "Stop and quit?" and for a recording to finish saving. */
const QUIT_TIMEOUT_MS = 60_000;
const QUIT_POLL_MS = 500;

const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set(['done', 'failed', 'cancelled']);
const CANCELLABLE_STATUSES: ReadonlySet<OperationStatus> = new Set(['queued', 'downloading']);

export interface OperationCatalog {
  releasesFor: (app: SuiteAppId) => AppRelease[] | null;
  metadataFor: (release: AppRelease, platform: HostPlatform, signal?: AbortSignal) => Promise<UpdateMetadata>;
}

export interface OperationSettingsReader {
  get: () => CloudSettings;
}

export interface OperationQueueDeps {
  catalog: OperationCatalog;
  adapter: PlatformAdapter;
  /** Read for the install scope only; the queue never writes settings. */
  settings: OperationSettingsReader;
  discover: (app: SuiteAppId) => Promise<InstalledApp | null>;
  platform: HostPlatform;
  arch: HostArch;
  downloadsDir: string;
  fetch?: typeof globalThis.fetch;
  /**
   * The signed-manifest gate. Absent or `required: false`: releases
   * install on the `latest*.yml` hash alone, as before a trusted key exists.
   */
  trust?: ReleaseTrust;
  now?: () => Date;
  idFactory?: () => string;
  /** Operation lifecycle and failures are written here (the "Open logs" file). */
  log?: AppLog;
}

export interface CancelOptions {
  /** Keep what was downloaded so far, for the next time this version is installed. */
  keepDownload?: boolean;
}

export interface EnqueueInstallRequest {
  app: SuiteAppId;
  version?: string;
}

export interface EnqueueUninstallRequest {
  app: SuiteAppId;
  removeUserData?: boolean;
}

interface OperationRecord {
  id: string;
  app: SuiteAppId;
  kind: OperationKind;
  version: string;
  status: OperationStatus;
  progress: OperationProgress;
  error: string | null;
  errorCode: OperationErrorCode | null;
  verification: ArtifactVerification | null;
  removeUserData?: boolean;
  startedAt: string;
  finishedAt: string | null;
  controller: AbortController | null;
  keepDownload: boolean;
  /** Resolves once the operation's task has fully settled (any terminal status). */
  settled: Promise<void> | null;
}

function isAbortError(error: unknown): boolean {
  // Deliberately not `error instanceof Error`: in some realms (e.g. jsdom's
  // test environment) `DOMException` and the ambient `Error` come from
  // different global objects, so an `instanceof` check silently fails and a
  // user-initiated cancel gets reported as a failure instead of `cancelled`.
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function decideKind(
  installed: InstalledApp | null,
  release: AppRelease,
  versionScheme: VersionScheme,
): OperationKind {
  if (!installed) return 'install';
  // An install whose version could not be read ('') cannot be compared;
  // treat the request as a reinstall of the chosen release.
  if (!isValidVersion(installed.version, versionScheme)) return 'install';
  const cmp = compareVersions(release.version, installed.version, versionScheme);
  if (cmp === 0) return 'install'; // same version requested again: reinstall.
  return cmp > 0 ? 'update' : 'downgrade';
}

const emptyProgress = (): OperationProgress => ({
  transferred: 0,
  total: null,
  percent: null,
  bytesPerSecond: null,
});

export class OperationQueue extends EventEmitter<{ change: [OperationSnapshot] }> {
  private readonly records = new Map<string, OperationRecord>();
  private readonly order: string[] = [];
  private readonly pending: string[] = [];
  private readonly tasks = new Map<string, () => Promise<void>>();
  private activeId: string | null = null;
  /** Set while nothing may start to change the disk; resolves when that is over. */
  private hold: { released: Promise<void>; release: () => void } | null = null;

  constructor(private readonly deps: OperationQueueDeps) {
    super();
  }

  async enqueueInstall(request: EnqueueInstallRequest): Promise<OperationSnapshot> {
    assertManaged(request.app);
    const descriptor = suiteApp(request.app);

    const releases = this.deps.catalog.releasesFor(request.app);
    if (!releases) {
      throw new Error(`The release catalog has not loaded yet for ${descriptor.productName}`);
    }

    const release = request.version
      ? releases.find((candidate) => candidate.version === request.version)
      : releases[0];
    if (!release) {
      throw request.version
        ? new Error(`${descriptor.productName} ${request.version} is not in the release catalog`)
        : new Error(`No installable release is available for ${descriptor.productName}`);
    }

    const installed = await this.deps.discover(request.app);
    const kind = decideKind(installed, release, descriptor.versionScheme);
    const record = this.createRecord({ app: request.app, kind, version: release.version });

    this.tasks.set(record.id, () => this.runInstall(record, release));
    this.pending.push(record.id);
    this.pump();

    return this.toSnapshot(record);
  }

  async enqueueUninstall(request: EnqueueUninstallRequest): Promise<OperationSnapshot> {
    assertManaged(request.app);

    // An app that is already gone is not an error: what the user wants is true,
    // and the operation still clears what it left behind.
    const installed = await this.deps.discover(request.app);
    const record = this.createRecord({ app: request.app, kind: 'uninstall', version: installed?.version ?? '' });
    record.removeUserData = request.removeUserData ?? false;

    this.tasks.set(record.id, () => this.runUninstall(record, request.removeUserData ?? false));
    this.pending.push(record.id);
    this.pump();

    return this.toSnapshot(record);
  }

  async cancel(id: string, options: CancelOptions = {}): Promise<void> {
    const record = this.records.get(id);
    if (!record) {
      throw new Error(`Unknown operation "${id}"`);
    }

    if (!isCancellableStatus(record.status)) {
      throw new Error(`Operation "${id}" cannot be cancelled (status: ${record.status})`);
    }

    if (record.status === 'queued') {
      const index = this.pending.indexOf(id);
      if (index !== -1) this.pending.splice(index, 1);
      this.tasks.delete(id);
      // What an earlier try left goes too, unless this app is downloading right now.
      const active = this.activeId === null ? undefined : this.records.get(this.activeId);
      if (!options.keepDownload && active?.app !== record.app) await this.discardDownloads(record);
      this.finish(record, 'cancelled');
      return;
    }

    // 'downloading': abort the in-flight fetch and wait for the task's catch
    // branch to settle the operation as 'cancelled'.
    record.keepDownload = options.keepDownload ?? false;
    record.controller?.abort();
    await record.settled;
  }

  operations(): OperationSnapshot[] {
    return this.order.map((id) => this.toSnapshot(this.records.get(id)!));
  }

  /**
   * Keeps every operation from starting to change the disk until `resume`.
   * Downloads carry on and wait at their end, where they can still be cancelled;
   * an operation that already changes the disk finishes.
   */
  pause(): void {
    if (this.hold) return;
    let release = (): void => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    this.hold = { released, release };
  }

  resume(): void {
    this.hold?.release();
    this.hold = null;
    this.pump();
  }

  private async untilResumed(signal: AbortSignal): Promise<void> {
    while (this.hold) {
      const { released } = this.hold;
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => reject(signal.reason as Error);
        if (signal.aborted) onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        void released.then(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
  }

  private get log(): AppLog {
    return this.deps.log ?? noopLog;
  }

  private createRecord(params: { app: SuiteAppId; kind: OperationKind; version: string }): OperationRecord {
    const id = this.deps.idFactory ? this.deps.idFactory() : randomUUID();
    const startedAt = (this.deps.now ? this.deps.now() : new Date()).toISOString();
    const record: OperationRecord = {
      id,
      app: params.app,
      kind: params.kind,
      version: params.version,
      status: 'queued',
      progress: emptyProgress(),
      error: null,
      errorCode: null,
      verification: null,
      startedAt,
      finishedAt: null,
      controller: null,
      keepDownload: false,
      settled: null,
    };
    this.records.set(id, record);
    this.order.push(id);
    this.log.info('operation.queued', { id, app: record.app, kind: record.kind, version: record.version });
    this.emitChange(record);
    return record;
  }

  private pump(): void {
    if (this.activeId !== null || this.hold) return;
    const nextId = this.pending.shift();
    if (nextId === undefined) return;

    const record = this.records.get(nextId);
    const task = this.tasks.get(nextId);
    if (!record || !task) {
      this.pump();
      return;
    }

    this.activeId = nextId;
    const settled = task()
      .catch(() => {
        // Every task already routes its own errors into `fail`/`finish`; this
        // catch only exists so a rejected task promise can never surface as
        // an unhandled rejection.
      })
      .finally(() => {
        this.tasks.delete(nextId);
        this.activeId = null;
        this.pump();
      });
    record.settled = settled;
  }

  private async runInstall(record: OperationRecord, release: AppRelease): Promise<void> {
    const descriptor = suiteApp(record.app);
    const controller = new AbortController();
    record.controller = controller;
    this.setStatus(record, 'downloading');
    let closedApp = false;

    try {
      // Refuse before the download only where the app cannot be closed for the user.
      if (!this.deps.adapter.requestQuit) await this.assertNotRunning(descriptor);
      const metadata = await this.deps.catalog.metadataFor(release, this.deps.platform, controller.signal);
      const selected = selectInstallArtifact({
        app: descriptor,
        release,
        metadata,
        platform: this.deps.platform,
        arch: this.deps.arch,
      });
      // With a trusted key embedded, only the signed manifest decides which
      // bytes are accepted; a missing or invalid signature fails closed here,
      // before anything is downloaded.
      const artifact = this.deps.trust
        ? await this.deps.trust.authorizeArtifact({ release, artifact: selected, metadata, platform: this.deps.platform, signal: controller.signal })
        : selected;
      if (this.deps.trust?.required) {
        this.log.info('operation.manifest-verified', { id: record.id, app: record.app, version: record.version, artifact: artifact.name });
      }
      // The name comes from release data: one plain segment, confined to
      // this app's download directory, or the release is treated as tampered.
      const appDownloadsDir = path.join(this.deps.downloadsDir, descriptor.id);
      const destination = path.join(appDownloadsDir, assertPlainFileName(artifact.name));
      assertInside(appDownloadsDir, destination);

      await downloadArtifact({
        url: artifact.url,
        destination,
        expectedSha512: artifact.sha512,
        expectedSize: artifact.size,
        fetch: this.deps.fetch,
        signal: controller.signal,
        onProgress: (progress) => this.updateProgress(record, progress),
      });

      if (this.hold) await this.untilResumed(controller.signal);
      this.setStatus(record, 'verifying');
      // Closed only now, so the app stays usable while its update downloads.
      closedApp = await this.closeRunningApp(record, descriptor);
      this.setStatus(record, 'installing');
      await this.deps.adapter.install({
        app: descriptor,
        artifact,
        artifactPath: destination,
        scope: this.deps.settings.get().installScope,
        signal: controller.signal,
        onStage: (stage) => {
          this.log.info('operation.stage', { id: record.id, app: record.app, stage });
        },
        onVerification: (verification) => {
          record.verification = verification;
          this.log.info('operation.verification', { id: record.id, app: record.app, ...verification });
          this.emitChange(record);
        },
      });

      await unlink(destination).catch(() => {});
      if (closedApp) await this.reopenApp(record, descriptor);
      this.finish(record, 'done');
    } catch (error) {
      // The previous version is usually still in place: give it back.
      if (closedApp) await this.reopenApp(record, descriptor);
      if (isAbortError(error)) {
        if (!record.keepDownload) await this.discardDownloads(record);
        this.finish(record, 'cancelled');
      } else {
        this.fail(record, error);
      }
    }
  }

  private async discardDownloads(record: OperationRecord): Promise<void> {
    try {
      await discardPartialDownloads(path.join(this.deps.downloadsDir, record.app));
    } catch (error) {
      this.log.error('operation.discard-failed', { id: record.id, app: record.app, ...describeError(error) });
    }
  }

  private async runUninstall(record: OperationRecord, removeUserData: boolean): Promise<void> {
    const descriptor = suiteApp(record.app);
    const controller = new AbortController();
    record.controller = controller;
    this.setStatus(record, 'removing');

    try {
      // Read again: the app can change while the operation waits its turn.
      const installed = await this.assertNotRunning(descriptor);
      await this.deps.adapter.uninstall({
        app: descriptor,
        installed,
        removeUserData,
        signal: controller.signal,
      });
      this.finish(record, 'done');
    } catch (error) {
      if (isAbortError(error)) {
        this.finish(record, 'cancelled');
        return;
      }
      // The program goes first, so with it gone what is left is the data.
      const dataLeft = removeUserData && (await this.deps.discover(record.app).catch(() => undefined)) === null;
      this.fail(record, dataLeft ? Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'user-data' }) : error);
    }
  }

  /**
   * Asks a running app to quit and waits until it has. Resolves true when it was
   * open, so it can be reopened afterwards. An app that stays open (it is live
   * and the operator chose to keep it) is never forced: the operation fails.
   */
  private async closeRunningApp(record: OperationRecord, descriptor: ReturnType<typeof suiteApp>): Promise<boolean> {
    const { adapter } = this.deps;
    const installed = await this.deps.discover(descriptor.id);
    if (!installed || !(await adapter.isRunning(descriptor, installed))) return false;
    if (!adapter.requestQuit) throw new AppRunningError(descriptor.productName);

    this.setStatus(record, 'closing');
    await adapter.requestQuit(descriptor, installed);
    const deadline = Date.now() + QUIT_TIMEOUT_MS;
    while (await adapter.isRunning(descriptor, installed)) {
      if (Date.now() >= deadline) throw new AppRunningError(descriptor.productName);
      await new Promise((resolve) => setTimeout(resolve, QUIT_POLL_MS));
    }
    return true;
  }

  /** The install's outcome stands whether or not the app reopens; its card still offers Open. */
  private async reopenApp(record: OperationRecord, descriptor: ReturnType<typeof suiteApp>): Promise<void> {
    try {
      const installed = await this.deps.discover(descriptor.id);
      if (installed) await this.deps.adapter.launch(descriptor, installed);
    } catch (error) {
      this.log.error('operation.reopen-failed', { id: record.id, app: record.app, ...describeError(error) });
    }
  }

  /** Replacing or removing a running app corrupts it; ask the user to quit it first. Resolves with what is installed. */
  private async assertNotRunning(descriptor: ReturnType<typeof suiteApp>): Promise<InstalledApp | null> {
    const installed = await this.deps.discover(descriptor.id);
    if (installed && (await this.deps.adapter.isRunning(descriptor, installed))) {
      throw new AppRunningError(descriptor.productName);
    }
    return installed;
  }

  private setStatus(record: OperationRecord, status: OperationStatus): void {
    record.status = status;
    this.log.info('operation.status', { id: record.id, app: record.app, kind: record.kind, status });
    this.emitChange(record);
  }

  private updateProgress(record: OperationRecord, progress: OperationProgress): void {
    record.progress = progress;
    this.emitChange(record);
  }

  private finish(record: OperationRecord, status: 'done' | 'cancelled'): void {
    record.status = status;
    record.finishedAt = (this.deps.now ? this.deps.now() : new Date()).toISOString();
    this.log.info('operation.status', { id: record.id, app: record.app, kind: record.kind, version: record.version, status });
    this.emitChange(record);
    this.trimFinished();
  }

  private fail(record: OperationRecord, error: unknown): void {
    record.status = 'failed';
    record.error = error instanceof Error ? error.message : String(error);
    record.errorCode = errorCodeOf(error);
    record.finishedAt = (this.deps.now ? this.deps.now() : new Date()).toISOString();
    this.log.error('operation.failed', {
      id: record.id,
      app: record.app,
      kind: record.kind,
      version: record.version,
      errorCode: record.errorCode,
      ...describeError(error),
    });
    this.emitChange(record);
    this.trimFinished();
  }

  private trimFinished(): void {
    let finishedSeen = 0;
    for (let i = this.order.length - 1; i >= 0; i -= 1) {
      const record = this.records.get(this.order[i]!);
      if (!record || !TERMINAL_STATUSES.has(record.status)) continue;
      finishedSeen += 1;
      if (finishedSeen > MAX_FINISHED_OPERATIONS) {
        this.records.delete(this.order[i]!);
        this.order.splice(i, 1);
      }
    }
  }

  private toSnapshot(record: OperationRecord): OperationSnapshot {
    return {
      id: record.id,
      app: record.app,
      kind: record.kind,
      version: record.version,
      status: record.status,
      progress: { ...record.progress },
      error: record.error,
      errorCode: record.errorCode,
      verification: record.verification ? { ...record.verification } : null,
      ...(record.removeUserData === undefined ? {} : { removeUserData: record.removeUserData }),
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
    };
  }

  private emitChange(record: OperationRecord): void {
    this.emit('change', this.toSnapshot(record));
  }
}

// Exported for tests that want to assert cancellability rules without
// depending on OperationQueue's internals.
export function isCancellableStatus(status: OperationStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}
