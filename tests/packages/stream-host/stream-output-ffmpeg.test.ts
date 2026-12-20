import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { StreamOutput } from '../../../packages/stream-host/src/stream-output';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

// Opt in with FFmpeg/FFprobe supporting VP9, Opus, AAC, and VideoToolbox or
// OpenH264. All output stays on disk.
it.skipIf(process.env.LUMACAST_TEST_FFMPEG !== '1')('converts a piped WebM stream into H.264 and AAC', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lumacast-ffmpeg-test-'));
  const target = path.join(directory, 'output.flv');
  try {
    const source = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1',
      '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-threads', '2',
      '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
    ], { maxBuffer: 16 * 1024 * 1024 });
    expect(source.status, source.stderr?.toString()).toBe(0);
    configureMediaEngine({ vendorDirectory: '/unused' });
    const localSpawn = (_engine: string, args: string[], options: object): ChildProcess =>
      spawn('ffmpeg', [...args.slice(0, -1), target], options);
    const output = new StreamOutput(() => null, localSpawn as typeof spawn);
    const id = output.start('rtmp://example.com/live/key', {
      width: 320, height: 240, frameRate: 30, videoBitrateKbps: 1000, audioBitrateKbps: 128,
      rateControl: 'cbr', encoder: process.platform === 'darwin' ? 'h264_videotoolbox' : 'libopenh264',
      encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
    });
    try {
      const bytes = source.stdout;
      const middle = Math.floor(bytes.length / 2);
      await output.write(id, bytes.subarray(0, middle));
      await output.write(id, bytes.subarray(middle));
    } finally { await output.stop(id); }
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height', '-of', 'json', target]);
    expect(probe.status, probe.stderr?.toString()).toBe(0);
    expect(JSON.parse(probe.stdout.toString()).streams).toEqual(expect.arrayContaining([
      expect.objectContaining({ codec_name: 'h264', codec_type: 'video', width: 320, height: 240 }),
      expect.objectContaining({ codec_name: 'aac', codec_type: 'audio' }),
    ]));
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
