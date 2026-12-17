// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { RecordingOutputSettings, StreamRecordingPreferences } from '@lumacast/stream-model';

import { RecordingStore } from '../../../../packages/stream-host/src/recording-store';
import type { RecordingFinalizer } from '../../../../packages/stream-host/src/recording-finalizer';

const recordingSettings: RecordingOutputSettings = {
  container: 'mp4', frameRate: 30, videoBitrateKbps: 8000, audioBitrateKbps: 160, audioTracks: [1],
  rateControl: 'cbr', encoder: 'h264_mf', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function store(): RecordingStore {
  return new RecordingStore(() => null, 'videos');
}

describe('RecordingStore frame-rate validation', () => {
  it.each([1, 59.94, 240])('accepts %s FPS', async (frameRate) => {
    await expect(store().open({ ...recordingSettings, frameRate })).rejects.toThrow('The Stream window is not available.');
  });

  it.each([0, 0.99, 240.01, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid frame rates (%s)', async (frameRate) => {
    await expect(store().open({ ...recordingSettings, frameRate })).rejects.toThrow(/outside the supported range/);
  });
});

describe('RecordingStore destination and naming', () => {
  async function createConfiguredStore(directory: string, preferences: StreamRecordingPreferences): Promise<RecordingStore> {
    const window = { isDestroyed: () => false } as unknown as BrowserWindow;
    return new RecordingStore(() => window, directory, { load: async () => preferences });
  }

  it('creates recordings in the configured folder and avoids existing or concurrent filenames', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-store-'));
    temporaryDirectories.push(directory);
    await writeFile(path.join(directory, 'Capture.mp4'), 'existing', 'utf8');
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });

    const first = await store.open({ ...recordingSettings, audioTracks: [] });
    const second = await store.open({ ...recordingSettings, audioTracks: [] });

    expect(first?.name).toBe('Capture (2).mp4');
    expect(second?.name).toBe('Capture (3).mp4');
    await Promise.all([store.abort(first!.id), store.abort(second!.id)]);
    await expect(readdir(directory)).resolves.toEqual(['Capture.mp4']);
  });

  it('reports the bytes on disk while a recording is in progress, and nothing otherwise', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-bytes-'));
    temporaryDirectories.push(directory);
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });
    expect(store.writtenBytes).toBeNull();

    const recording = await store.open(recordingSettings);
    expect(store.writtenBytes).toBe(0);
    await store.write(recording!.id, 0, new Uint8Array(1200));
    await store.write(recording!.id, 1, new Uint8Array(300));
    expect(store.writtenBytes).toBe(1500);

    await store.abort(recording!.id);
    expect(store.writtenBytes).toBeNull();
  });

  it('uses the Videos folder when no custom folder is configured', async () => {
    const videosDirectory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-videos-'));
    temporaryDirectories.push(videosDirectory);
    const store = await createConfiguredStore(videosDirectory, { directory: '', filenameFormat: 'Default' });

    const recording = await store.open({ ...recordingSettings, audioTracks: [] });

    expect(recording?.name).toBe('Default.mp4');
    await store.abort(recording!.id);
    await expect(readdir(videosDirectory)).resolves.toEqual([]);
  });

  it('fails clearly when the configured recording directory is unavailable', async () => {
    const directory = path.join(os.tmpdir(), 'lumastream-recording-folder-missing');
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });
    await expect(store.open({ ...recordingSettings, audioTracks: [] })).rejects.toThrow('Recording folder is unavailable or not writable');
  });

  it('retires an open that finishes after closeAll and allows a later open', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-late-open-'));
    temporaryDirectories.push(directory);
    let resolvePreferences!: (value: StreamRecordingPreferences) => void;
    const preferences = new Promise<StreamRecordingPreferences>((resolve) => { resolvePreferences = resolve; });
    const window = { isDestroyed: () => false } as unknown as BrowserWindow;
    const store = new RecordingStore(() => window, directory, { load: () => preferences });
    const opening = store.open({ ...recordingSettings, audioTracks: [] });

    await store.closeAll();
    const rejected = expect(opening).rejects.toThrow('closed before the recording opened');
    resolvePreferences({ directory, filenameFormat: 'Capture' });
    await rejected;
    expect(store.activeCount).toBe(0);
    await expect(readdir(directory)).resolves.toEqual([]);

    const later = await store.open({ ...recordingSettings, audioTracks: [] });
    await store.abort(later!.id);
  });

  it('handles a disk failure and preserves the written source for recovery', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-write-error-'));
    temporaryDirectories.push(directory);
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });
    const recording = await store.open({ ...recordingSettings, container: 'webm', audioTracks: [] });
    await store.write(recording!.id, 0, Buffer.from('saved'));
    const internals = store as unknown as { sessions: Map<string, { files: Map<number, { handle: FileHandle }> }> };
    const handle = internals.sessions.get(recording!.id)!.files.get(0)!.handle;
    const failure = new Error('Disk full');
    const write = vi.spyOn(handle, 'write').mockRejectedValue(failure as never);

    await expect(store.write(recording!.id, 0, Buffer.from('lost'))).rejects.toBe(failure);
    // A separate rejected queue promise used to emit an unhandled rejection here.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(store.write(recording!.id, 0, Buffer.from('later'))).rejects.toBe(failure);
    expect(write).toHaveBeenCalledTimes(1);
    await expect(store.close(recording!.id)).rejects.toThrow(/Disk full.*Recovery WebM files/);
    const recovery = await store.listRecoveryFiles();
    expect(recovery).toHaveLength(1);
    await expect(readFile(path.join(directory, recovery[0]!.name), 'utf8')).resolves.toBe('saved');
    expect(store.activeCount).toBe(0);
  });

  it('cancels a closing export without deleting its source tracks', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-cancel-'));
    temporaryDirectories.push(directory);
    let entered!: () => void;
    const exporting = new Promise<void>((resolve) => { entered = resolve; });
    const finalizer = {
      finalize: async (_inputs: unknown, _path: string, _settings: unknown, signal: AbortSignal) => {
        entered();
        return await new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Recording export was cancelled.')), { once: true });
        });
      },
    } as unknown as RecordingFinalizer;
    const window = { isDestroyed: () => false } as unknown as BrowserWindow;
    const store = new RecordingStore(() => window, directory, { load: async () => ({ directory, filenameFormat: 'Capture' }) }, finalizer);
    const recording = await store.open(recordingSettings);
    await store.write(recording!.id, 0, Buffer.from('video'));
    await store.write(recording!.id, 1, Buffer.from('audio'));
    const other = await store.open({ ...recordingSettings, container: 'webm', audioTracks: [] });
    const closing = store.close(recording!.id);
    const rejected = expect(closing).rejects.toThrow(/cancelled.*Recovery WebM files/);
    await exporting;
    store.cancelFinalizations();
    await rejected;
    await store.write(other!.id, 0, Buffer.from('still recording'));
    await expect(store.close(other!.id)).resolves.toBe(other!.name);

    const recovery = await store.listRecoveryFiles();
    expect(recovery).toHaveLength(2);
    const contents = await Promise.all(recovery.map((file) => readFile(path.join(directory, file.name), 'utf8')));
    expect(contents.sort()).toEqual(['audio', 'video']);
  });

  it('preserves final chunks without starting a long export during system shutdown', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-termination-'));
    temporaryDirectories.push(directory);
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });
    const recording = await store.open(recordingSettings);
    store.prepareForTermination();
    await store.write(recording!.id, 0, Buffer.from('tail'));
    await store.write(recording!.id, 1, Buffer.from('audio'));
    await expect(store.closeAll()).rejects.toThrow(/System shutdown.*Recovery WebM files/);
    const recovery = await store.listRecoveryFiles();
    const contents = await Promise.all(recovery.map((file) => readFile(path.join(directory, file.name), 'utf8')));
    expect(contents.sort()).toEqual(['audio', 'tail']);
  });

  it('waits for an in-progress abort during closeAll without publishing the aborted recording', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-abort-'));
    temporaryDirectories.push(directory);
    const store = await createConfiguredStore(directory, { directory, filenameFormat: 'Capture' });
    const recording = await store.open({ ...recordingSettings, container: 'webm', audioTracks: [] });
    const internals = store as unknown as { sessions: Map<string, { files: Map<number, { handle: FileHandle }> }> };
    const handle = internals.sessions.get(recording!.id)!.files.get(0)!.handle;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(handle, 'write').mockImplementation((async () => {
      await pending;
      return { bytesWritten: 4 };
    }) as never);

    const writing = store.write(recording!.id, 0, Buffer.from('test'));
    const aborting = store.abort(recording!.id);
    const closing = store.closeAll();
    await expect(store.close(recording!.id)).rejects.toThrow('aborted');
    release();
    await Promise.all([writing, aborting, closing]);
    expect(store.activeCount).toBe(0);
    await expect(readdir(directory)).resolves.toEqual([]);
  });
});
