import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { buildStreamVideoEncoderArguments } from '../../../packages/stream-host/src/output-encoder';
import { STREAM_SOUND_FILTER, StreamOutput } from '../../../packages/stream-host/src/stream-output';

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

const hasEngine = spawnSync('ffmpeg', ['-version']).status === 0;

/** The silences in ten seconds or more of a tone whose sound arrives at the given times. */
function silences(seconds: number, timing: string): string[] {
  const late = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    '-af', `asetnsamples=2880,asetpts='PTS+(${timing})/TB'`, '-c:a', 'pcm_s16le', '-f', 'matroska', 'pipe:1',
  ], { maxBuffer: 64 * 1024 * 1024 });
  const heard = spawnSync('ffmpeg', [
    '-hide_banner', '-f', 'matroska', '-i', 'pipe:0',
    '-af', `${STREAM_SOUND_FILTER},atrim=end=${seconds - 1},silencedetect=noise=-30dB:duration=0.01`, '-f', 'null', '-',
  ], { input: late.stdout, maxBuffer: 64 * 1024 * 1024 });
  expect(heard.status, heard.stderr.toString()).toBe(0);
  return [...heard.stderr.toString().matchAll(/silence_duration: ([\d.]+)/g)].map(([, duration]) => Number(duration).toFixed(1));
}

it.skipIf(!hasEngine).each([
  ['a clock that runs slow', 90, 'T*0.001', []],
  ['a clock that runs fast', 90, '-T*0.001', []],
  ['many small delays', 40, '0.025*floor(T/4)', []],
  ['one real hole', 40, '0.4*gte(T\\,20)', ['0.4']],
])('keeps the sound whole through %s', (_name, seconds, timing, expected) => {
  expect(silences(seconds, timing)).toEqual(expected);
}, 30_000);

/** What the encoder dropped and repeated of twenty seconds whose frames are stamped at the given times, in seconds. */
function unevenFrames(timing: string, rate = 30): { dropped: number; repeated: number } {
  const uneven = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=64x64:rate=${rate}:duration=20`,
    '-vf', `settb=1/1000,setpts='(${timing})/TB'`, '-fps_mode', 'passthrough', '-enc_time_base', '1/1000', '-c:v', 'mjpeg', '-f', 'matroska', 'pipe:1',
  ], { maxBuffer: 64 * 1024 * 1024 });
  // The browser's recorder does not state a rate, so that part of the header becomes padding.
  const stated = uneven.stdout.indexOf(Buffer.from('23e383', 'hex'));
  expect(stated).toBeGreaterThan(0);
  uneven.stdout.set([0xec, uneven.stdout[stated + 3]! + 2], stated);
  const args = buildStreamVideoEncoderArguments({ ...EVEN, frameRate: rate });
  const encoded = spawnSync('ffmpeg', [
    '-v', 'error', '-nostats', '-progress', 'pipe:1', '-probesize', '1048576', '-analyzeduration', '100000', '-f', 'matroska', '-i', 'pipe:0',
    '-c:v', 'mpeg4', '-vf', args[args.indexOf('-vf') + 1]!, '-r', String(rate), '-f', 'null', '-',
  ], { input: uneven.stdout, maxBuffer: 64 * 1024 * 1024 });
  expect(encoded.status, encoded.stderr.toString()).toBe(0);
  const last = (name: string) => Number([...encoded.stdout.toString().matchAll(new RegExp(`${name}=(\\d+)`, 'g'))].at(-1)?.[1]);
  return { dropped: last('drop_frames'), repeated: last('dup_frames') };
}

const EVEN = {
  width: 64, height: 64, frameRate: 30, videoBitrateKbps: 1000, audioBitrateKbps: 128, rateControl: 'cbr' as const,
  encoder: 'libopenh264' as const, encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

it.skipIf(!hasEngine)('keeps every frame, however unluckily the recorder stamps them', () => {
  for (const rate of [30, 60]) {
    // Hardly slower than the output, a few milliseconds early or late: without help some 70 are dropped and 70 repeated.
    const slow = unevenFrames(`(N*1.01+1+0.25*sin(N*2.1))/${rate}`, rate);
    expect(slow.dropped).toBe(0);
    expect(slow.repeated).toBeLessThan(rate / 2);
  }
  // A real hole is filled, and a recorder whose clock runs fast costs a frame now and then.
  expect(unevenFrames('(N+1+30*gte(N,300))/30')).toEqual({ dropped: 0, repeated: 30 });
  expect(unevenFrames('(N+1)/30.1').dropped).toBeLessThan(4);
}, 60_000);
