import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { describeMediaEngine, filmStrip, findMediaEngine, probeMedia, stillFrame, waveform, type MediaEngine } from '@lumacast/media-tools';

vi.setConfig({ testTimeout: 30_000 });

const run = promisify(execFile);
const bundled = path.resolve(__dirname, '../../../packages/stream-host/vendor/ffmpeg/bin/ffmpeg');
const own = await findMediaEngine();
const engines: [string, MediaEngine][] = [];
if (own) engines.push(['the FFmpeg on this computer', own]);
if (existsSync(bundled)) engines.push(['LumaCast\'s own FFmpeg', await describeMediaEngine({ ffmpeg: bundled })]);

let folder: string;
const at = (name: string) => path.join(folder, name);
const make = (...args: string[]) => run(own!.ffmpeg, ['-v', 'error', '-nostdin', '-y', ...args]);
const tagged = (matrix: string, transfer: string) => `setparams=range=tv:colorspace=${matrix}:color_primaries=${matrix.replace('nc', '')}:color_trc=${transfer}`;
/** The colour in the middle of a picture, or at a share of its width and height. */
async function colour(jpeg: Buffer, x = 0.5, y = 0.5) {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const index = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
  return [...data.subarray(index, index + 3)] as [number, number, number];
}
function expectNear(value: number[], wanted: number[], within = 16) {
  value.forEach((part, index) => expect(Math.abs(part - wanted[index]!), `${value.join()} is not ${wanted.join()}`).toBeLessThanOrEqual(within));
}

describe.skipIf(!own)('previews', () => {
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'previews-'));
    const colours = ['red', 'lime', 'blue', 'white'].flatMap((name) => ['-f', 'lavfi', '-i', `color=${name}:s=640x360:r=10:d=1`]);
    await Promise.all([
      // One second each of red, green, blue and white in HD colours, then two seconds of sound alone.
      make(...colours, '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*300*t)*gte(t,3)':s=48000:d=6", '-filter_complex',
        `[0][1][2][3]concat=n=4,scale=out_color_matrix=bt709,format=yuv420p,${tagged('bt709', 'bt709')}[v]`, '-map', '[v]', '-map', '4:a', '-c:v', 'mpeg4', '-q:v', '2', '-g', '100', '-c:a', 'pcm_s16le', at('colours.mov')),
      // Stored narrow, shown 16:9.
      make('-f', 'lavfi', '-i', 'color=red:s=360x576:r=25:d=1', '-f', 'lavfi', '-i', 'color=blue:s=360x576:r=25:d=1',
        '-filter_complex', '[0][1]hstack,setsar=64/45', '-c:v', 'mpeg4', '-q:v', '2', at('narrow.mkv')),
      make('-f', 'lavfi', '-i', 'color=black:s=352x288:r=50:d=1', '-vf', "geq=lum='if(mod(N,2),235,16)':cb=128:cr=128,tinterlace=interleave_top,fieldorder=tff,setfield=tff",
        '-c:v', 'mpeg2video', '-flags', '+ildct+ilme', '-q:v', '2', at('interlaced.mkv')),
      // Paper white in HDR10. Shown without conversion it is a middle grey of 146.
      make('-f', 'lavfi', '-i', 'color=0x959595:s=320x180:r=5:d=1', '-vf',
        `scale=out_color_matrix=bt2020,format=yuv420p10le,${tagged('bt2020nc', 'smpte2084')}`, '-c:v', 'ffv1', at('hdr.mkv')),
      make('-f', 'lavfi', '-i', 'sine=300:d=2', '-c:a', 'pcm_s16le', at('sound.wav')),
    ]);
    await make('-display_rotation', '90', '-i', at('colours.mov'), '-c', 'copy', at('turned.mov'));
  }, 30_000);
  afterAll(() => rm(folder, { recursive: true, force: true }));

  describe.each(engines)('with %s', (_name, engine) => {
    it('shows the last frame when a short piece of the strip starts just after it', async () => {
      const [last] = await filmStrip(engine, at('colours.mov'), { start: 3.98, end: 4.1, count: 1, height: 48 });
      expectNear(await colour(last!), [255, 255, 255]);
    });

    it('shows the frame at a time, in true colours', async () => {
      const still = await stillFrame(engine, at('colours.mov'), 1.5, 320);
      expect(await sharp(still).metadata()).toMatchObject({ format: 'jpeg', width: 320, height: 180 });
      expectNear(await colour(still), [0, 255, 0]);
      expectNear(await colour(await stillFrame(engine, at('colours.mov'), 0, 9999)), [255, 0, 0]);
    });

    it('steps back to a late frame when only sound is left', async () => {
      expectNear(await colour(await stillFrame(engine, at('colours.mov'), 4.5, 200)), [255, 255, 255]);
    });

    it('shows square pixels, upright', async () => {
      const wide = await stillFrame(engine, at('narrow.mkv'), 0, 2000);
      const { width, height } = await sharp(wide).metadata();
      expect(width / height).toBeCloseTo(16 / 9, 1);
      expectNear(await colour(wide, 0.25), [255, 0, 0], 30);
      const turned = await sharp(await stillFrame(engine, at('turned.mov'), 0, 320)).metadata();
      expect([turned.width, turned.height]).toEqual([180, 320]);
    });

    it('shows HDR in ordinary colour', async () => {
      const video = (await probeMedia(engine, at('hdr.mkv'))).video;
      expect(video?.hdr).toBe(true);
      const [still, [frame]] = await Promise.all([
        stillFrame(engine, at('hdr.mkv'), 0, 320, { video }), filmStrip(engine, at('hdr.mkv'), { start: 0, end: 1, count: 1, height: 90 }, { video }),
      ]);
      for (const picture of [still, frame!]) expect((await colour(picture))[0]).toBeGreaterThan(190);
    });

    it('makes whole frames from interlaced video and works within limits', async () => {
      const video = (await probeMedia(engine, at('interlaced.mkv'))).video;
      expect(video?.interlaced).toBe(true);
      const limited = { ...engine, limits: { threads: 1, lowPriority: true, maxParallel: 1 } };
      // The two fields are black and white, so an untouched frame is a comb of both.
      const { data, info } = await sharp(await stillFrame(limited, at('interlaced.mkv'), 0.4, 999, { video })).greyscale().raw().toBuffer({ resolveWithObject: true });
      let comb = 0;
      for (let y = 100; y < 140; y++) comb += Math.abs(data[y * info.width + 100]! - data[(y + 1) * info.width + 100]!);
      expect(comb / 40).toBeLessThan(60);
      expect(await filmStrip(limited, at('interlaced.mkv'), { start: 0, end: 1, count: 3, height: 40 }, { video })).toHaveLength(3);
    });

    it('fills a strip in order and repeats the nearest frame past the picture', async () => {
      const info = await probeMedia(engine, at('colours.mov'));
      const strip = await filmStrip(engine, at('colours.mov'), { start: 0, end: 6, count: 6, height: 48 }, { video: info.video });
      expect(strip).toHaveLength(6);
      expect((await sharp(strip[0]).metadata())).toMatchObject({ width: 85, height: 48 });
      const wanted = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [255, 255, 255], [255, 255, 255]];
      for (const [index, frame] of strip.entries()) expectNear(await colour(frame), wanted[index]!);
    });

    it('draws the sound of all or part of a file', async () => {
      const peaks = await waveform(engine, at('colours.mov'), { start: 0, end: 6, points: 12 });
      expect(peaks).toHaveLength(12);
      expect(Math.max(...peaks.slice(0, 5))).toBeLessThan(0.05);
      for (const peak of peaks.slice(7, 11)) expect(Math.abs(peak - 0.8)).toBeLessThan(0.08);
      const part = await waveform(engine, at('colours.mov'), { start: 2, end: 4, points: 4 });
      expect(part[0]).toBeLessThan(0.05);
      expect(part[3]).toBeGreaterThan(0.7);
    });

    it('stops at once and refuses a file without a picture', async () => {
      const controller = new AbortController();
      const strip = filmStrip(engine, at('colours.mov'), { start: 0, end: 4, count: 40, height: 48 }, { signal: controller.signal });
      setTimeout(() => controller.abort(), 60);
      const began = performance.now();
      await expect(strip).rejects.toMatchObject({ name: 'AbortError' });
      expect(performance.now() - began).toBeLessThan(3000);
      await expect(stillFrame(engine, at('sound.wav'), 0, 100)).rejects.toMatchObject({ code: 'failed' });
    });
  });
});
