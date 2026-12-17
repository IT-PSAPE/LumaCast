// @vitest-environment node
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildRecordingMuxArguments, FINALIZER_IDLE_TIMEOUT_MS, killActiveRecordingFinalizers, publishRecordingFileWithoutReplacing, RecordingFinalizer } from '../../../../packages/stream-host/src/recording-finalizer';
import type { RecordingOutputSettings } from '@lumacast/stream-model';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, link: vi.fn(fs.link) };
});
vi.mock('../../../../packages/stream-host/src/media-engine-path', () => ({ bundledMediaEnginePath: () => 'mock-encoder' }));

const settings: RecordingOutputSettings = {
  container: 'mkv',
  frameRate: 30,
  videoBitrateKbps: 8000,
  audioBitrateKbps: 160,
  audioTracks: [1, 3, 6],
  rateControl: 'cbr',
  encoder: 'h264_mf',
  encoderQuality: 60,
  hardwareEncoding: false,
  keyframeIntervalSeconds: 2,
};

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.resetAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function mockEncoder() {
  const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn() });
  child.kill.mockImplementation(() => { child.emit('close', null); return true; });
  spawn.mockReturnValue(child);
  return child;
}

describe('recording export watchdog', () => {
  it('keeps a long export alive while the encoder makes progress', async () => {
    vi.useFakeTimers();
    const child = mockEncoder();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-progress-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'video.webm');
    const destination = path.join(directory, 'capture.mkv');
    await writeFile(source, 'video');
    const result = new RecordingFinalizer().finalize({ videoPath: source, audioTracks: [] }, destination, settings);
    const args = spawn.mock.calls[0]![1] as string[];
    await writeFile(args.at(-1)!, 'encoded');

    vi.advanceTimersByTime(FINALIZER_IDLE_TIMEOUT_MS - 1);
    child.stderr.emit('data', 'frame=1\nout_time_us=100\n');
    vi.advanceTimersByTime(FINALIZER_IDLE_TIMEOUT_MS - 1);
    child.stderr.emit('data', 'frame=2\nout_time_us=200\n');
    vi.advanceTimersByTime(FINALIZER_IDLE_TIMEOUT_MS - 1);
    expect(child.kill).not.toHaveBeenCalled();
    child.emit('close', 0);
    await expect(result).resolves.toBe('capture.mkv');
    await expect(readFile(destination, 'utf8')).resolves.toBe('encoded');
    await expect(readFile(source)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('kills a stalled encoder and leaves its input intact', async () => {
    vi.useFakeTimers();
    const child = mockEncoder();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-stall-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'video.webm');
    await writeFile(source, 'video');
    const result = new RecordingFinalizer().finalize({ videoPath: source, audioTracks: [] }, path.join(directory, 'capture.mkv'), settings);
    const rejected = expect(result).rejects.toThrow('stopped responding');
    child.stderr.emit('data', 'frame=1\n');
    vi.advanceTimersByTime(FINALIZER_IDLE_TIMEOUT_MS - 1);
    child.stderr.emit('data', 'frame=1\nprogress=continue\n');
    vi.advanceTimersByTime(1);
    await rejected;
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    await expect(readFile(source, 'utf8')).resolves.toBe('video');
  });

  it('settles cancellation even if the encoder never closes after kill', async () => {
    vi.useFakeTimers();
    const child = mockEncoder();
    child.kill.mockReturnValue(true);
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-kill-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'video.webm');
    await writeFile(source, 'video');
    const result = new RecordingFinalizer().finalize({ videoPath: source, audioTracks: [] }, path.join(directory, 'capture.mkv'), settings);
    const rejected = expect(result).rejects.toThrow('cancelled');
    killActiveRecordingFinalizers();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    vi.advanceTimersByTime(5_000);
    await rejected;
    await expect(readFile(source, 'utf8')).resolves.toBe('video');
  });
});

describe('Stream multitrack recording muxing', () => {
  it('maps each selected isolated audio input into the final file in track order', () => {
    const args = buildRecordingMuxArguments({
      videoPath: 'capture-video.webm',
      audioTracks: [
        { track: 1, path: 'capture-audio-1.webm' },
        { track: 3, path: 'capture-audio-3.webm' },
        { track: 6, path: 'capture-audio-6.webm' },
      ],
    }, 'recording.mkv', settings);

    expect(args).toEqual(expect.arrayContaining([
      '-i', 'capture-video.webm', '-i', 'capture-audio-1.webm', '-i', 'capture-audio-3.webm', '-i', 'capture-audio-6.webm',
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0', '-map', '3:a:0',
      'title=Track 1', 'title=Track 3', 'title=Track 6', '-c', 'copy', '-f', 'matroska', 'recording.mkv',
    ]));
  });

  it('encodes each selected audio stream as AAC for MP4 output', () => {
    const args = buildRecordingMuxArguments({
      videoPath: 'capture-video.webm',
      audioTracks: [{ track: 2, path: 'capture-audio-2.webm' }],
    }, 'recording.mp4', { ...settings, container: 'mp4', audioTracks: [2] });

    expect(args).toContain('-map');
    expect(args).toContain('1:a:0');
    expect(args).toEqual(expect.arrayContaining(['-c:a', 'aac', '-b:a', '160k', '-f', 'mp4', 'recording.mp4']));
  });

  it('omits audio encoder settings when the recording has no selected audio tracks', () => {
    const args = buildRecordingMuxArguments({ videoPath: 'capture-video.webm', audioTracks: [] }, 'recording.mp4', { ...settings, container: 'mp4', audioTracks: [] });
    expect(args).not.toContain('-c:a');
    expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0', '-f', 'mp4', 'recording.mp4']));
  });
});

describe('recording file publishing', () => {
  it('publishes a completed file without replacing an existing destination', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-publish-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'temporary.webm');
    const destination = path.join(directory, 'capture.webm');
    await writeFile(source, 'new recording', 'utf8');
    await writeFile(destination, 'existing recording', 'utf8');

    await expect(publishRecordingFileWithoutReplacing(source, destination)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(readFile(source, 'utf8')).resolves.toBe('new recording');
    await expect(readFile(destination, 'utf8')).resolves.toBe('existing recording');
  });

  it('cancels a progress-reporting fallback copy without replacing or losing either source', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-copy-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'temporary.webm');
    const destination = path.join(directory, 'capture.webm');
    const payload = Buffer.alloc(2 * 1024 * 1024, 1);
    await writeFile(source, payload);
    const controller = new AbortController();
    vi.mocked(link).mockRejectedValueOnce({ code: 'ENOTSUP' });
    await expect(publishRecordingFileWithoutReplacing(source, destination, controller.signal, () => controller.abort()))
      .rejects.toThrow('cancelled');
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readFile(source)).equals(payload)).toBe(true);
    await writeFile(destination, 'existing');
    vi.mocked(link).mockRejectedValueOnce({ code: 'EPERM' });
    await expect(publishRecordingFileWithoutReplacing(source, destination)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(destination, 'utf8')).toBe('existing');
  });

  it('publishes a completed file and removes its temporary name', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-recording-publish-'));
    temporaryDirectories.push(directory);
    const source = path.join(directory, 'temporary.webm');
    const destination = path.join(directory, 'capture.webm');
    await writeFile(source, 'new recording', 'utf8');

    await publishRecordingFileWithoutReplacing(source, destination);
    await expect(readFile(destination, 'utf8')).resolves.toBe('new recording');
    await expect(readFile(source, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
