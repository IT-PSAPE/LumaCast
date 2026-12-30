import { expect, it, onTestFinished, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RecordingOutputSettings } from '@lumacast/stream-model';
import { RecordingStore } from '../../../packages/stream-host/src/recording-store';
import { loadRecordingProfileId, recordingTrackName } from '../../../packages/stream-host/src/recovery-files';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

const settings: RecordingOutputSettings = {
  container: 'webm', frameRate: 30, videoBitrateKbps: 8000, audioBitrateKbps: 160,
  audioTracks: [], rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60,
  hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

it('drains concurrent recording writes before publishing in order', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-recording-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    const writes = [store.write(session.id, 0, Buffer.from('first')), store.write(session.id, 0, Buffer.from('second'))];
    const closing = store.close(session.id);
    await Promise.all(writes);
    expect(await closing).toBe(session.name);
    expect(await readFile(path.join(directory, session.name), 'utf8')).toBe('firstsecond');
    expect(store.activeCount).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('releases a stalled recording without publishing and preserves its tracks after the write settles', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-stalled-recording-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    await store.write(session.id, 0, Buffer.from('captured'));
    const files = Reflect.get(store, 'sessions').get(session.id).files;
    const handle = files.get(0).handle;
    const originalWrite = handle.write.bind(handle) as (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesWritten: number }>;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let written!: () => void;
    const partialWrite = new Promise<void>((resolve) => { written = resolve; });
    vi.spyOn(handle, 'write').mockImplementationOnce((async (buffer: Buffer, offset: number, length: number, position: number) => {
      const result = await originalWrite(buffer, offset, Math.min(length, 2), position);
      written();
      await blocked;
      return result;
    }) as never);
    const pending = store.write(session.id, 0, Buffer.from('pending'));
    const pendingResult = pending.catch((error: unknown) => error);
    await partialWrite;
    const closing = store.close(session.id);
    const closeResult = closing.catch((error: unknown) => error);
    await store.abort(session.id, true);
    expect(await closeResult).toBeInstanceOf(Error);
    await store.closeAll();
    expect(store.activeCount).toBe(0);
    expect(await store.listRecoveryFiles()).toEqual([]);
    expect(await readdir(directory)).not.toContain(session.name);
    release();
    expect(await pendingResult).toBeInstanceOf(Error);
    await vi.waitFor(async () => expect(await store.listRecoveryFiles()).toHaveLength(1));
    const [recovery] = await store.listRecoveryFiles();
    expect(await readFile(path.join(directory, recovery!.name), 'utf8')).toBe('captured');
    expect(await readdir(directory)).not.toContain(session.name);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['close', 'abort'] as const)('times out a stalled host %s even when the renderer is gone', async (action) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-stalled-close-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    await store.write(session.id, 0, Buffer.from('captured'));
    const handle = Reflect.get(store, 'sessions').get(session.id).files.get(0).handle;
    let release!: (value: unknown) => void;
    const blocked = new Promise((resolve) => { release = resolve; });
    const write = vi.spyOn(handle, 'write').mockReturnValueOnce(blocked as never);
    const pending = store.write(session.id, 0, Buffer.from('pending')).catch((error: unknown) => error);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    vi.useFakeTimers();
    const closing = action === 'close'
      ? store.close(session.id).catch((error: unknown) => error)
      : store.abort(session.id);
    await vi.advanceTimersByTimeAsync(10_000);
    if (action === 'close') expect(await closing).toEqual(expect.objectContaining({ message: 'Recording was preserved for recovery.' }));
    else await closing;
    expect(store.activeCount).toBe(0);
    vi.useRealTimers();
    expect(await readdir(directory)).not.toContain(session.name);
    release({ bytesWritten: 1 });
    await pending;
    await vi.waitFor(async () => expect(await store.listRecoveryFiles()).toHaveLength(1));
  } finally { vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); }
});

it('preserves captured data when publication would overwrite an existing file', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-recovery-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    await store.write(session.id, 0, Buffer.from('captured'));
    await writeFile(path.join(directory, session.name), 'existing');
    await expect(store.close(session.id)).rejects.toThrow('Recovery WebM files');
    expect(await readFile(path.join(directory, session.name), 'utf8')).toBe('existing');
    const [recovery] = await store.listRecoveryFiles();
    expect(await readFile(path.join(directory, recovery!.name), 'utf8')).toBe('captured');
    // Once finalization releases its handles, recovery belongs to the folder.
    const other = new RecordingStore(() => null, directory, undefined, undefined, path.join(directory, 'other'));
    expect(await other.listRecoveryFiles()).toEqual([recovery]);
    const restored = await other.recoverFile(recovery!.name);
    expect(await readFile(path.join(directory, restored), 'utf8')).toBe('captured');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function recoveryFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stream-recovery-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'videos');
  const profile = path.join(root, 'profile');
  await mkdir(directory);
  const profileId = await loadRecordingProfileId(profile);
  const openStore = (dataDirectory = profile) =>
    new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory, undefined, undefined, dataDirectory);
  const videoName = () => recordingTrackName(0, { id: randomUUID(), profileId });
  const staleVideoName = () => videoName().replace(/-\d+-(\d+)-(\d+)\.webm$/, '-1234567890000-$1-$2.webm');
  return { store: openStore(), directory, profile, openStore, videoName, staleVideoName };
}

it('shares a persistent recovery ID when multiple stores initialize a new profile together', async () => {
  const { profile } = await recoveryFixture();
  const fresh = `${profile}-new`;
  const ids = await Promise.all(Array.from({ length: 8 }, () => loadRecordingProfileId(fresh)));
  expect(new Set(ids).size).toBe(1);
  expect(await loadRecordingProfileId(fresh)).toBe(ids[0]);
});

it('protects live tracks even from direct recover and discard requests', async () => {
  const { store, directory } = await recoveryFixture();
  const session = (await store.open(settings))!;
  try {
    await store.write(session.id, 0, Buffer.from('live'));
    const [name] = await readdir(directory);
    expect(await store.listRecoveryFiles()).toEqual([]);
    await expect(store.recoverFile(name)).rejects.toThrow('not a recovery file');
    await expect(store.discardRecoveryFile(name)).rejects.toThrow('not a recovery file');
    expect(await readFile(path.join(directory, name), 'utf8')).toBe('live');
  } finally { await store.abort(session.id); }
  expect(await readdir(directory)).toEqual([]);
});

it('recovers a previous use of this PID while protecting another active store in this process', async () => {
  const { store, directory, openStore, staleVideoName } = await recoveryFixture();
  const session = (await store.open(settings))!;
  try {
    await store.write(session.id, 0, Buffer.from('live'));
    const [live] = await readdir(directory);
    const stale = staleVideoName();
    await writeFile(path.join(directory, stale), 'previous');
    const viewer = openStore();
    expect(await viewer.listRecoveryFiles()).toEqual([expect.objectContaining({ name: stale })]);
    await expect(viewer.discardRecoveryFile(live)).rejects.toThrow('not a recovery file');
    const restored = await viewer.recoverFile(stale);
    expect(await readFile(path.join(directory, restored), 'utf8')).toBe('previous');
    expect(await readFile(path.join(directory, live), 'utf8')).toBe('live');
  } finally { await store.abort(session.id); }
});

it('only treats a live foreign PID as reused when system uptime establishes a reboot', async () => {
  const { store, directory, videoName } = await recoveryFixture();
  const pid = process.pid + 1;
  const live = videoName().replace(/-\d+\.webm$/, `-${pid}.webm`);
  const previousBoot = live.replace(/-\d+-\d+\.webm$/, `-${Math.floor(os.uptime()) + 3600}-${pid}.webm`);
  for (const name of [live, previousBoot]) await writeFile(path.join(directory, name), 'video');
  const probe = vi.spyOn(process, 'kill').mockReturnValue(true);
  try {
    expect(await store.listRecoveryFiles()).toEqual([expect.objectContaining({ name: previousBoot })]);
    await expect(store.discardRecoveryFile(live)).rejects.toThrow('not a recovery file');
  } finally { probe.mockRestore(); }
});

it('leaves another profile’s tracks untouched even when the hostname and PID coincide', async () => {
  const { store, directory, profile, openStore, staleVideoName } = await recoveryFixture();
  const other = openStore(`${profile}-other`);
  const stale = staleVideoName();
  const released = recordingTrackName(0);
  for (const name of [stale, released]) await writeFile(path.join(directory, name), 'recording');
  expect(await store.listRecoveryFiles()).toHaveLength(2);
  expect(await other.listRecoveryFiles()).toEqual([expect.objectContaining({ name: released })]);
  await expect(other.recoverFile(stale)).rejects.toThrow('not a recovery file');
  await expect(other.discardRecoveryFile(stale)).rejects.toThrow('not a recovery file');
  expect(await readFile(path.join(directory, stale), 'utf8')).toBe('recording');
});

it('continues recording without claiming other tracks when the profile is unavailable', async () => {
  const { directory, profile, openStore, staleVideoName } = await recoveryFixture();
  const unavailable = `${profile}-blocked`;
  await writeFile(unavailable, 'not a directory');
  const stale = staleVideoName();
  await writeFile(path.join(directory, stale), 'previous');
  const store = openStore(unavailable);
  expect(await store.listRecoveryFiles()).toEqual([]);
  const session = (await store.open(settings))!;
  await store.write(session.id, 0, Buffer.from('captured'));
  await store.close(session.id);
  expect(await readFile(path.join(directory, session.name), 'utf8')).toBe('captured');
});

it('offers nonempty video and audio tracks only after the other recording host crashes', async () => {
  const { store, directory, profile, openStore } = await recoveryFixture();
  const writer = spawn(process.execPath, ['--import', 'tsx', '-e', `
    const { RecordingStore } = require('./packages/stream-host/src/recording-store.ts');
    const store = new RecordingStore(() => ({ isDestroyed: () => false }), process.argv[1], undefined, undefined, process.argv[3]);
    store.open(JSON.parse(process.argv[2])).then(async ({ id }) => {
      await store.write(id, 0, Buffer.from('video'));
      await store.write(id, 3, Buffer.from('audio'));
      process.stdin.resume();
      process.stdout.write('ready');
    });
  `, directory, JSON.stringify({ ...settings, audioTracks: [3, 6] }), profile], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(writer, 'exit');
  try {
    const [message] = await Promise.race([once(writer.stdout, 'data'), exited]);
    expect(message.toString()).toBe('ready');
    expect(await store.listRecoveryFiles()).toEqual([]);
    const video = (await readdir(directory)).find((name) => name.includes('-video-'));
    await expect(store.recoverFile(video)).rejects.toThrow('not a recovery file');
    await expect(store.discardRecoveryFile(video)).rejects.toThrow('not a recovery file');
  } finally {
    writer.kill('SIGKILL');
    await exited;
  }

  const restarted = openStore();
  const files = await restarted.listRecoveryFiles();
  expect(files).toHaveLength(2);
  const video = files.find((file) => file.name.includes('-video-'))!;
  const audio = files.find((file) => file.name.includes('-track-3-'))!;
  const empty = (await readdir(directory)).find((name) => name.includes('-track-6-'));
  await expect(restarted.recoverFile(empty)).rejects.toThrow('not a recovery file');
  expect(await readFile(path.join(directory, audio.name), 'utf8')).toBe('audio');
  const restored = await restarted.recoverFile(video.name);
  expect(restored).toMatch(/^Recovered recording \(video\).*\.webm$/);
  expect(await readFile(path.join(directory, restored), 'utf8')).toBe('video');
  await restarted.discardRecoveryFile(audio.name);
  expect(await restarted.listRecoveryFiles()).toEqual([]);
});

it('recovers tracks that an earlier version left under another Luma prefix', async () => {
  const { store, directory } = await recoveryFixture();
  const earlier = recordingTrackName(0).replace('.lumacast-', '.lumaearlier-');
  await writeFile(path.join(directory, earlier), 'recording');
  expect((await store.listRecoveryFiles()).map((file) => file.name)).toEqual([earlier]);
  const restored = await store.recoverFile(earlier);
  expect(await readFile(path.join(directory, restored), 'utf8')).toBe('recording');
});

it('leaves legacy captures and tracks with unverifiable owners alone', async () => {
  const { store, directory, videoName } = await recoveryFixture();
  const otherPid = process.pid + 1;
  const owned = videoName().replace(/-\d+\.webm$/, `-${otherPid}.webm`);
  const legacy = `.lumacast-${randomUUID()}-video.webm`;
  const names = [owned, legacy];
  for (const name of names) await writeFile(path.join(directory, name), 'unknown');
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'EPERM' }); });
  try {
    expect(await store.listRecoveryFiles()).toEqual([]);
    expect(probe).toHaveBeenCalledExactlyOnceWith(otherPid, 0);
    for (const name of names) await expect(store.discardRecoveryFile(name)).rejects.toThrow('not a recovery file');
  } finally { probe.mockRestore(); }
  expect(await readdir(directory)).toEqual(expect.arrayContaining(names));
});

it.skipIf(process.platform === 'win32')('rejects symlinks even if a listed file was replaced before recovery', async () => {
  const { store, directory } = await recoveryFixture();
  const name = recordingTrackName(0);
  const source = path.join(directory, name);
  const target = path.join(directory, 'other.webm');
  await writeFile(source, 'recording');
  expect(await store.listRecoveryFiles()).toHaveLength(1);
  await rm(source);
  await writeFile(target, 'unrelated');
  await symlink(target, source);
  expect(await store.listRecoveryFiles()).toEqual([]);
  await expect(store.recoverFile(name)).rejects.toThrow('not a recovery file');
  await expect(store.discardRecoveryFile(name)).rejects.toThrow('not a recovery file');
  expect(await readFile(target, 'utf8')).toBe('unrelated');
});

it('reports a chosen folder it cannot open, but not a default folder that was never needed', async () => {
  const { store, directory } = await recoveryFixture();
  await rm(directory, { recursive: true });
  expect(await store.listRecoveryFiles()).toEqual([]);
  vi.spyOn(Reflect.get(store, 'preferences') as { load(): Promise<{ directory: string }> }, 'load').mockResolvedValue({ directory });
  await expect(store.listRecoveryFiles()).rejects.toThrow('The recording folder could not be opened.');
});

it('knows the file of a recording only once it is saved and while it is there', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-saved-recording-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
  const session = (await store.open(settings))!;
  await store.write(session.id, 0, Buffer.from('video'));
  await expect(store.savedFile(session.id)).rejects.toThrow('no longer known');
  await store.close(session.id);
  expect(await store.savedFile(session.id)).toBe(path.join(directory, session.name));
  // A name or a path is not a recording.
  for (const other of [session.name, path.join(directory, session.name), '/etc/passwd']) await expect(store.savedFile(other)).rejects.toThrow('no longer known');
  await rm(path.join(directory, session.name));
  await expect(store.savedFile(session.id)).rejects.toThrow('moved or deleted');

  const aborted = (await store.open(settings))!;
  await store.abort(aborted.id);
  await expect(store.savedFile(aborted.id)).rejects.toThrow('no longer known');
});
