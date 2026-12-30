import { constants } from 'node:fs';
import { access, mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { createDefaultStreamRecordingPreferences, isAudioTrack, isVideoEncoderFamily, supportsVideoRateControl, type AudioTrack, type RecordingContainer, type RecordingOutputSettings, type RecoveryFile, type RecordingTrackId, type VideoRateControlMode, formatRecordingFilenameBase } from '@lumacast/stream-model';
import { FINALIZER_IDLE_TIMEOUT_MS, publishRecordingFileWithoutReplacing, RecordingFinalizer } from './recording-finalizer';
import type { RecordingPreferencesStore } from './recording-preferences-store';
import { discardRecoveryFile, listRecoveryFiles, loadRecordingProfileId, recordingTrackName, recoverRecoveryFile } from './recovery-files';

interface RecordingFile {
  path: string;
  handle: FileHandle;
  writeQueue: Promise<void>;
  writeError: Error | null;
  offset: number;
  safeToRelease: boolean;
}

interface RecordingSession {
  finalPath: string;
  settings: RecordingOutputSettings;
  files: Map<RecordingTrackId, RecordingFile>;
  closing: boolean;
  closePromise: Promise<string> | null;
  abortPromise: Promise<void> | null;
  abandonment: AbortController;
  finalization: AbortController | null;
  lastCopyProgress?: number;
}

const EXTENSIONS: Record<RecordingContainer, string> = { webm: 'webm', mkv: 'mkv', mp4: 'mp4' };
const RECORDING_IO_TIMEOUT_MS = 10_000;
/** Saved recordings that can still be shown or opened from their notification. */
const SAVED_LIMIT = 50;

function decodeRecordingSettings(value: unknown): RecordingOutputSettings {
  if (!value || typeof value !== 'object') throw new Error('Invalid recording output settings.');
  const settings = value as Partial<RecordingOutputSettings>;
  const audioTracks = settings.audioTracks;
  if (!Array.isArray(audioTracks) || audioTracks.length > 6 || !audioTracks.every(isAudioTrack) || new Set(audioTracks).size !== audioTracks.length
    || (settings.container !== 'webm' && settings.container !== 'mkv' && settings.container !== 'mp4')
    || !Number.isFinite(settings.frameRate) || settings.frameRate! < 1 || settings.frameRate! > 240
    || !Number.isInteger(settings.videoBitrateKbps) || settings.videoBitrateKbps! < 500 || settings.videoBitrateKbps! > 50000
    || !Number.isInteger(settings.audioBitrateKbps) || settings.audioBitrateKbps! < 32 || settings.audioBitrateKbps! > 320
    || !['cbr', 'pc_vbr', 'u_vbr', 'quality'].includes(String(settings.rateControl))
    || !isVideoEncoderFamily(settings.encoder)
    || !supportsVideoRateControl(settings.encoder, settings.rateControl as VideoRateControlMode)
    || !Number.isInteger(settings.encoderQuality) || settings.encoderQuality! < 0 || settings.encoderQuality! > 100
    || typeof settings.hardwareEncoding !== 'boolean'
    || !Number.isInteger(settings.keyframeIntervalSeconds) || settings.keyframeIntervalSeconds! < 1 || settings.keyframeIntervalSeconds! > 10) {
    throw new Error('Recording output settings are outside the supported range.');
  }
  return {
    container: settings.container,
    frameRate: settings.frameRate!,
    videoBitrateKbps: settings.videoBitrateKbps!,
    audioBitrateKbps: settings.audioBitrateKbps!,
    audioTracks: [...audioTracks] as AudioTrack[],
    rateControl: settings.rateControl as VideoRateControlMode,
    encoder: settings.encoder as RecordingOutputSettings['encoder'],
    encoderQuality: settings.encoderQuality!,
    hardwareEncoding: settings.hardwareEncoding,
    keyframeIntervalSeconds: settings.keyframeIntervalSeconds!,
  };
}

export class RecordingStore {
  private readonly sessions = new Map<string, RecordingSession>();
  private readonly saved = new Map<string, string>();
  private readonly profileId: Promise<string>;
  private openGeneration = 0;
  private closingAll = 0;
  private terminating = false;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly videosDirectory: string,
    private readonly preferences: Pick<RecordingPreferencesStore, 'load'> = { load: async () => createDefaultStreamRecordingPreferences() },
    private readonly finalizer = new RecordingFinalizer(),
    dataDirectory?: string,
  ) {
    this.profileId = loadRecordingProfileId(dataDirectory);
  }

  private readonly reservedFinalPaths = new Set<string>();

  async open(settingsValue: unknown): Promise<{ id: string; name: string } | null> {
    const settings = decodeRecordingSettings(settingsValue);
    if (this.closingAll) throw new Error('The recording store is closing.');
    const generation = this.openGeneration;
    const window = this.getWindow();
    if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
    const preferences = await this.preferences.load();
    const directory = await this.resolveDirectory(preferences.directory);
    if (generation !== this.openGeneration) throw new Error('The recording store closed before the recording opened.');
    const baseName = formatRecordingFilenameBase(preferences.filenameFormat, new Date());
    const extension = EXTENSIONS[settings.container];
    const finalPath = await this.reserveFinalPath(directory, baseName, extension);
    const id = randomUUID();
    const files = new Map<RecordingTrackId, RecordingFile>();
    try {
      if (generation !== this.openGeneration) throw new Error('The recording store closed before the recording opened.');
      files.set(0, await this.createFile(finalPath, id, 0));
      for (const track of settings.audioTracks) files.set(track, await this.createFile(finalPath, id, track));
      if (generation !== this.openGeneration) throw new Error('The recording store closed before the recording opened.');
    } catch (error) {
      await Promise.all([...files.values()].map(async (file) => {
        await file.handle.close().catch(() => undefined);
        await rm(file.path, { force: true }).catch(() => undefined);
      }));
      this.reservedFinalPaths.delete(this.finalPathKey(finalPath));
      throw error;
    }
    this.sessions.set(id, { finalPath, settings, files, closing: false, closePromise: null, abortPromise: null, abandonment: new AbortController(), finalization: null });
    return { id, name: path.basename(finalPath) };
  }

  async write(id: string, trackValue: unknown, value: unknown): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.closing) throw new Error('Recording session was not found.');
    if (trackValue !== 0 && !isAudioTrack(trackValue)) throw new Error('Invalid recording audio track.');
    const track = trackValue as RecordingTrackId;
    const file = session.files.get(track);
    if (!file) throw new Error('This audio track is not enabled for the recording.');
    let bytes: Buffer;
    if (value instanceof ArrayBuffer) bytes = Buffer.from(value);
    else if (ArrayBuffer.isView(value)) bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    else throw new Error('Recording chunk must be binary data.');
    if (bytes.byteLength > 16 * 1024 * 1024) throw new Error('Recording chunk is too large.');
    const chunk = Buffer.from(bytes);
    const operation = file.writeQueue.then(async () => {
      if (session.abandonment.signal.aborted) throw new Error('Recording was preserved for recovery.');
      if (file.writeError) throw file.writeError;
      let written = 0;
      try {
        while (written < chunk.byteLength) {
          const result = await file.handle.write(chunk, written, chunk.byteLength - written, file.offset + written);
          if (session.abandonment.signal.aborted) throw new Error('Recording was preserved for recovery.');
          if (result.bytesWritten === 0) throw new Error('Recording file stopped accepting data.');
          written += result.bytesWritten;
        }
        file.offset += written;
      } catch (error) {
        // A write may have reached disk before it failed or cancellation was
        // observed. Recover only complete chunks, ending at the committed offset.
        try { await file.handle.truncate(file.offset); }
        catch { file.safeToRelease = false; }
        throw error;
      }
    });
    // Keep the queue handled even when the caller handles the separate operation.
    // Retain the first failure so close cannot publish an incomplete recording.
    file.writeQueue = operation.then(() => undefined, (error: unknown) => {
      file.writeError ??= error instanceof Error ? error : new Error('Recording write failed.', { cause: error });
    });
    await operation;
  }

  close(id: string): Promise<string> {
    const session = this.sessions.get(id);
    if (!session) return Promise.reject(new Error('Recording session was not found.'));
    if (session.abortPromise) return Promise.reject(new Error('Recording session was aborted.'));
    if (session.closePromise) return session.closePromise;
    session.closing = true;
    session.closePromise = this.finish(id, session).then((name) => {
      this.saved.set(id, session.finalPath);
      if (this.saved.size > SAVED_LIMIT) this.saved.delete(this.saved.keys().next().value!);
      return name;
    });
    return session.closePromise;
  }

  /** The file of a recording this store has saved, while it is still there. */
  async savedFile(id: string): Promise<string> {
    const file = this.saved.get(id);
    if (!file) throw new Error('This recording is no longer known. Look for it in the recordings folder.');
    if (!(await stat(file).catch(() => null))?.isFile()) throw new Error('The recording was moved or deleted.');
    return file;
  }

  /** Recordings that have not finished closing. */
  get activeCount(): number {
    return this.sessions.size;
  }

  /** Bytes on disk for every recording in progress, or null when none is. */
  get writtenBytes(): number | null {
    if (this.sessions.size === 0) return null;
    return [...this.sessions.values()].flatMap((session) => [...session.files.values()]).reduce((sum, file) => sum + file.offset, 0);
  }

  async closeAll(): Promise<void> {
    this.openGeneration += 1;
    this.closingAll += 1;
    try {
      const results = await Promise.allSettled([...this.sessions.entries()].map(async ([id, session]) => {
        if (session.abortPromise) await session.abortPromise;
        else await this.close(id);
      }));
      const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, errors.map((error: unknown) => error instanceof Error ? error.message : String(error)).join('\n'));
    } finally {
      this.closingAll -= 1;
    }
  }

  get isExporting(): boolean {
    return this.finalizer.isEncoding || [...this.sessions.values()].some((session) =>
      session.lastCopyProgress !== undefined && Date.now() - session.lastCopyProgress < FINALIZER_IDLE_TIMEOUT_MS);
  }

  /** Cancel current exports, retaining their source tracks as recovery files. */
  cancelFinalizations(): void {
    for (const session of this.sessions.values()) session.finalization?.abort();
  }

  /** Session end can interrupt a long transcode. Drain accepted data into recoverable WebM tracks instead. */
  prepareForTermination(): void {
    this.terminating = true;
    this.cancelFinalizations();
  }

  async abort(id: string, preserve = false): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    if (preserve) {
      this.preserveSession(id, session);
      return;
    }
    if (session.abortPromise) return session.abortPromise;
    if (session.closePromise) {
      await session.closePromise.catch(() => undefined);
      return;
    }
    session.closing = true;
    session.abortPromise = (async () => {
      const cleanup = Promise.all([...session.files.values()].map(async (file) => {
        await file.writeQueue;
        await file.handle.close().catch(() => undefined);
        if (!session.abandonment.signal.aborted) await rm(file.path, { force: true }).catch(() => undefined);
      }));
      const timeout = setTimeout(() => this.preserveSession(id, session), RECORDING_IO_TIMEOUT_MS);
      let onAbort!: () => void;
      try {
        await Promise.race([cleanup, new Promise<void>((resolve) => {
          onAbort = resolve;
          session.abandonment.signal.addEventListener('abort', onAbort, { once: true });
        })]);
      } finally {
        clearTimeout(timeout);
        session.abandonment.signal.removeEventListener('abort', onAbort);
      }
      if (this.sessions.get(id) === session) {
        this.reservedFinalPaths.delete(this.finalPathKey(session.finalPath));
        this.sessions.delete(id);
      }
    })();
    return session.abortPromise;
  }

  private preserveSession(id: string, session: RecordingSession): void {
    if (session.abandonment.signal.aborted) return;
    // A filesystem write may never settle. Keep its owned file in place
    // until it does, and release the session without publishing or deleting it.
    session.closing = true;
    session.abandonment.abort();
    session.finalization?.abort();
    this.sessions.delete(id);
    this.reservedFinalPaths.delete(this.finalPathKey(session.finalPath));
    void (async () => {
      await session.closePromise?.catch(() => undefined);
      await Promise.all([...session.files.entries()].map(async ([track, file]) => {
        await file.writeQueue;
        await file.handle.close().catch(() => undefined);
        if (!file.safeToRelease) return;
        const recoveryPath = path.join(path.dirname(session.finalPath), recordingTrackName(track));
        // If renaming fails, the owned path remains recoverable after exit.
        await rename(file.path, recoveryPath).catch(() => undefined);
      }));
    })().catch(() => undefined);
  }

  private async recoveryDirectory(): Promise<string> {
    const preferences = await this.preferences.load();
    return path.resolve(preferences.directory || this.videosDirectory);
  }

  /** Orphaned recovery files from failed recordings in the configured recordings folder. */
  async listRecoveryFiles(): Promise<RecoveryFile[]> {
    try {
      return await listRecoveryFiles(await this.recoveryDirectory(), await this.profileId);
    } catch {
      // The default folder is made by the first recording. One the operator chose holds their recordings.
      if (!(await this.preferences.load()).directory) return [];
      throw new Error('The recording folder could not be opened. Connect its drive, or choose another folder in Settings.');
    }
  }

  async recoverFile(name: unknown): Promise<string> {
    return recoverRecoveryFile(await this.recoveryDirectory(), name, await this.profileId);
  }

  async discardRecoveryFile(name: unknown): Promise<void> {
    return discardRecoveryFile(await this.recoveryDirectory(), name, await this.profileId);
  }

  private async resolveDirectory(configuredDirectory: string): Promise<string> {
    const directory = path.resolve(configuredDirectory || this.videosDirectory);
    try {
      if (!configuredDirectory) await mkdir(directory, { recursive: true });
      const details = await stat(directory);
      if (!details.isDirectory()) throw new Error('Recording folder is unavailable.');
      await access(directory, constants.W_OK);
      return directory;
    } catch {
      throw new Error('Recording folder is unavailable or not writable. Choose another folder in Settings.');
    }
  }

  private async reserveFinalPath(directory: string, baseName: string, extension: string): Promise<string> {
    for (let suffix = 1; suffix <= 1_000_000; suffix += 1) {
      const filename = `${baseName}${suffix === 1 ? '' : ` (${suffix})`}.${extension}`;
      const finalPath = path.join(directory, filename);
      const key = this.finalPathKey(finalPath);
      if (this.reservedFinalPaths.has(key)) continue;
      this.reservedFinalPaths.add(key);
      try {
        await access(finalPath);
        this.reservedFinalPaths.delete(key);
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return finalPath;
        this.reservedFinalPaths.delete(key);
        throw error;
      }
    }
    throw new Error('Could not generate a unique recording filename.');
  }

  private finalPathKey(finalPath: string): string {
    const normalized = path.resolve(finalPath);
    return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
  }

  private async createFile(finalPath: string, id: string, track: RecordingTrackId): Promise<RecordingFile> {
    const temporaryPath = path.join(path.dirname(finalPath), recordingTrackName(track, { id, profileId: await this.profileId }));
    const handle = await open(temporaryPath, 'wx');
    return { path: temporaryPath, handle, writeQueue: Promise.resolve(), writeError: null, offset: 0, safeToRelease: true };
  }

  private async finish(id: string, session: RecordingSession): Promise<string> {
    const files = [...session.files.entries()];
    const signal = session.abandonment.signal;
    // Closing can also be initiated after a renderer crash. Never let an
    // unresponsive filesystem hold application shutdown indefinitely.
    let ioTimeout = setTimeout(() => this.preserveSession(id, session), RECORDING_IO_TIMEOUT_MS);
    const wait = async (work: Promise<unknown>) => {
      let onAbort!: () => void;
      try {
        await Promise.race([work, new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error('Recording was preserved for recovery.'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        })]);
      } finally { signal.removeEventListener('abort', onAbort); }
    };
    try {
      await wait(Promise.all(files.map(([, file]) => file.writeQueue)));
      const writeError = files.find(([, file]) => file.writeError)?.[1].writeError;
      if (writeError) throw writeError;
      await wait(Promise.all(files.map(async ([, file]) => {
        await file.handle.sync();
        await file.handle.close();
      })));
      if (signal.aborted) throw new Error('Recording was preserved for recovery.');
      clearTimeout(ioTimeout);
      const video = session.files.get(0)!;
      const audioTracks = session.settings.audioTracks.map((track) => ({ track, path: session.files.get(track)!.path }));
      const direct = session.settings.container === 'webm' && audioTracks.length === 0;
      if (!direct && this.terminating) throw new Error('System shutdown interrupted the recording export.');
      session.finalization = new AbortController();
      // A hard link can still complete immediately at session end. In that
      // case avoid falling back to a long copy on an incompatible disk.
      if (this.terminating) session.finalization.abort();
      const progress = () => { session.lastCopyProgress = Date.now(); };
      if (direct) {
        // Link and copy can stall on removable storage. Retain the source until
        // publication has completed and the session is still active.
        const armPublicationTimeout = () => {
          if (signal.aborted) return;
          clearTimeout(ioTimeout);
          ioTimeout = setTimeout(() => this.preserveSession(id, session), RECORDING_IO_TIMEOUT_MS);
        };
        armPublicationTimeout();
        await wait(publishRecordingFileWithoutReplacing(video.path, session.finalPath, session.finalization.signal, () => {
          progress();
          armPublicationTimeout();
        }));
        if (signal.aborted || session.finalization.signal.aborted) {
          void rm(session.finalPath, { force: true }).catch(() => undefined);
          throw new Error('Recording was preserved for recovery.');
        }
        clearTimeout(ioTimeout);
        // Source removal is cleanup after the published file is committed.
        void rm(video.path, { force: true }).catch(() => undefined);
        return path.basename(session.finalPath);
      }
      return await this.finalizer.finalize({ videoPath: video.path, audioTracks }, session.finalPath, session.settings, session.finalization.signal, progress);
    } catch (error) {
      // Abandonment owns deferred cleanup after any outstanding writes settle.
      if (signal.aborted) throw new Error('Recording was preserved for recovery.', { cause: error });
      clearTimeout(ioTimeout);
      ioTimeout = setTimeout(() => this.preserveSession(id, session), RECORDING_IO_TIMEOUT_MS);
      await wait(Promise.all(files.map(([, file]) => file.handle.close().catch(() => undefined))));
      const recoveryNames: string[] = [];
      for (const [track, file] of files) {
        if (!file.safeToRelease) { recoveryNames.push(path.basename(file.path)); continue; }
        const recoveryPath = path.join(path.dirname(session.finalPath), recordingTrackName(track));
        try {
          await wait(rename(file.path, recoveryPath));
          recoveryNames.push(path.basename(recoveryPath));
        } catch {
          // Leave the source in place if it cannot be renamed. Never discard it.
          recoveryNames.push(path.basename(file.path));
        }
      }
      const detail = error instanceof Error ? error.message : 'Recording could not be completed.';
      if (recoveryNames.length > 0) throw new Error(`${detail} Recovery WebM files: ${recoveryNames.join(', ')}.`, { cause: error });
      throw new Error(detail, { cause: error });
    } finally {
      clearTimeout(ioTimeout);
      if (this.sessions.get(id) === session) {
        this.reservedFinalPaths.delete(this.finalPathKey(session.finalPath));
        this.sessions.delete(id);
      }
    }
  }
}
