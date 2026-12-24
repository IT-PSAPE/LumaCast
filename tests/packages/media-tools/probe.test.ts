import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findMediaEngine, probeMedia, readFfmpegListing, runEngine, type MediaEngine } from '@lumacast/media-tools';

const engine = await findMediaEngine();
const ready = !!engine?.ffprobe && engine.encoders.has('mpeg4') && engine.encoders.has('aac');
let folder = '';
const at = (name: string) => path.join(folder, name);
const make = (...args: string[]) => runEngine(engine!.ffmpeg, ['-v', 'error', '-y', ...args]);
const picture = ['-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=2'];
const tone = ['-f', 'lavfi', '-i', 'sine=d=2'];

describe('reading FFmpeg\'s own description', () => {
  it('finds tracks, shape, rotation and HDR', () => {
    const { duration, streams, tags } = readFfmpegListing(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mov':
  Metadata:
    title           : Trip
  Duration: 01:00:08.50, start: 0.000000, bitrate: 17538 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67, top coded first (swapped)), 1440x1080 [SAR 4:3 DAR 16:9], 17000 kb/s, 29.97 fps, 29.97 tbr, 15360 tbn (default)
      Side data:
        displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](eng): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, 5.1, fltp, 256 kb/s (default)
Stream mapping:
  Stream #0:0 -> #0:0 (copy)`);
    expect(duration).toBe(3608.5);
    expect(tags.title).toBe('Trip');
    expect(streams).toHaveLength(2);
    expect(streams[0]).toMatchObject({ width: 1440, height: 1080, pixels: 'yuv420p10le', transfer: 'arib-std-b67', turned: true, interlaced: true, rate: 29.97, bits: 17_000_000 });
    expect(streams[0]!.pixelShape).toBeCloseTo(4 / 3);
    expect(streams[1]).toMatchObject({ codec: 'aac', channels: 6, sampleRate: 48_000, tags: { language: 'eng' } });
  });
});

describe.skipIf(!ready)('probing files', () => {
  const bare: MediaEngine = { ...engine!, ffprobe: undefined };
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'probe-test-'));
    await make(...picture, ...tone, ...tone, '-map', '0', '-map', '1', '-map', '2', '-vf', 'setsar=4/3', '-c:v', 'mpeg4', '-c:a', 'aac', at('two tracks.mkv'));
    await make('-display_rotation', '90', '-i', at('two tracks.mkv'), '-map', '0:v', '-c', 'copy', at('turned.mp4'));
    // A pipe cannot be rewound, so the length is never filled in.
    const { stdout } = await make(...picture, '-c:v', 'mpeg4', '-f', 'matroska', 'pipe:1');
    await (await import('node:fs/promises')).writeFile(at('no length.mkv'), stdout);
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it.each([['ffprobe', engine!], ['FFmpeg alone', bare]])('reads the same with %s', async (_, using) => {
    const info = await probeMedia(using, at('two tracks.mkv'));
    expect(info).toMatchObject({ audioTracks: 2, subtitles: 0, hasCover: false, video: { width: 427, height: 240, codec: 'mpeg4', hdr: false, bitDepth: 8 }, audio: { codec: 'aac', channels: 1 } });
    expect(info.duration).toBeCloseTo(2, 1);
    expect((await probeMedia(using, at('turned.mp4'))).video).toMatchObject({ width: 240, height: 427 });
    expect((await probeMedia(using, at('no length.mkv'))).duration).toBeCloseTo(2, 0);
    await expect(probeMedia(using, at('missing.mkv'))).rejects.toMatchObject({ code: 'failed' });
  });
});
