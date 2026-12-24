import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bytesFor, videoBitsFor, type AudioExport, type MediaExport, type VideoExport } from '@lumacast/media-model';
import { availableCodecs, availableFormats, convertMedia, describeMediaEngine, findMediaEngine, measureVideo, probeMedia, readFfmpegListing, type MediaEngine } from '@lumacast/media-tools';

const engine = await findMediaEngine();
const ready = !!engine?.ffprobe && ['libx264', 'aac', 'libmp3lame', 'ffv1'].every((name) => engine.encoders.has(name)) && engine.filters.has('libvmaf');
const vendored = path.resolve('packages/stream-host/vendor/ffmpeg/bin/ffmpeg');
/** LumaCast's own FFmpeg where it has been built, without ffprobe and without GPL parts. */
const lgpl = ready && existsSync(vendored) ? await describeMediaEngine({ ffmpeg: vendored }) : undefined;
const engines: [string, MediaEngine][] = [...(ready ? [['the full FFmpeg', engine] as [string, MediaEngine]] : []),
  ...(lgpl && availableCodecs(lgpl).includes('h264') ? [['the LGPL FFmpeg', lgpl] as [string, MediaEngine]] : [])];

const run = promisify(execFile);
const folder = await mkdtemp(path.join(tmpdir(), 'sources-test-'));
let made = false;
let count = 0;
const at = (name: string) => path.join(folder, name);
const ffmpeg = async (...args: string[]) => run(engine!.ffmpeg, ['-hide_banner', '-nostdin', '-y', ...args], { encoding: 'buffer', maxBuffer: 1e8, cwd: folder });
const make = (...args: string[]) => ffmpeg('-v', 'error', ...args);
const quick = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p'];
const video = (changes: Partial<VideoExport> = {}): VideoExport => ({
  kind: 'video', format: 'mp4', target: { by: 'quality', quality: 75 }, trim: { start: 0 }, framing: {}, encodeSpeed: 'faster', audio: {}, sound: {}, ...changes,
});
const sound = (changes: Partial<AudioExport> = {}): AudioExport => ({
  kind: 'audio', format: 'm4a', target: { by: 'quality', quality: 75 }, trim: { start: 0 }, audio: {}, sound: {}, ...changes,
});
async function convert(using: MediaEngine, file: string, choice: MediaExport, onProgress?: (fraction: number) => void) {
  const output = at(`out${count += 1}.${choice.format}`);
  const source = await probeMedia(using, at(file));
  const { bytes } = await convertMedia(using, at(file), output, source, choice, { onProgress });
  return { output, bytes, source, info: await probeMedia(engine!, output) };
}
/** Time and mean brightness of every frame. The sound is read along with it, or FFmpeg counts MPEG-TS from the first picture. */
async function frames(file: string): Promise<{ at: number; light: number }[]> {
  const { stderr } = await ffmpeg('-i', file, '-map', '0:V:0', '-map', '0:a?', '-vf', 'scale=1:1:flags=area,format=gray,showinfo', '-f', 'null', '-');
  return [...stderr.toString().matchAll(/pts_time:([\d.-]+).*?mean:\[(\d+)/g)].map((match) => ({ at: Number(match[1]), light: Number(match[2]) }));
}
/** Second at which a sound is first heard. */
async function heardAt(file: string): Promise<number> {
  const { stdout } = await make('-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1');
  for (let index = 0; index < stdout.length / 2; index += 1) if (Math.abs(stdout.readInt16LE(index * 2)) > 1500) return index / 8000;
  return Infinity;
}
async function vmaf(result: string, source: string, before = 'null'): Promise<number> {
  const { stderr } = await ffmpeg('-i', result, '-i', source, '-lavfi',
    `[0:v]settb=1/30,setpts=N,format=yuv420p[a];[1:v]${before},settb=1/30,setpts=N,format=yuv420p[b];[a][b]libvmaf=n_threads=4`, '-f', 'null', '-');
  return Number(/VMAF score: ([\d.]+)/.exec(stderr.toString())![1]);
}

describe('reading FFmpeg\'s own description', () => {
  it('keeps tracks with any language, and does not take a chapter\'s title for the file\'s', () => {
    const { streams, tags } = readFfmpegListing(`Input #0, matroska,webm, from 'a.mkv':
  Metadata:
    ENCODER         : Lavf62.3.100
  Duration: 00:00:03.02, start: 0.000000, bitrate: 461 kb/s
  Chapters:
    Chapter #0:0: start 0.000000, end 2.000000
      Metadata:
        title           : Intro
  Program 1
    Metadata:
      service_name    : Service01
  Stream #0:0: Video: h264 (High), yuv420p(progressive), 320x180 [SAR 1:1 DAR 16:9], 30 fps, 60 tbr, 1k tbn (default)
  Stream #0:1(en-US): Audio: aac (LC), 48000 Hz, mono, fltp (default)
    Metadata:
      title           : Voice
  Stream #0:2[0x101](pt-BR): Audio: aac (LC), 48000 Hz, mono, fltp`);
    expect(streams.map(({ type, tags: { language, title } }) => [type, language, title])).toEqual([['video', undefined, undefined], ['audio', 'en-US', 'Voice'], ['audio', 'pt-BR', undefined]]);
    expect(tags.title).toBeUndefined();
  });
});

describe.skipIf(!ready).each(engines)('awkward sources with %s', { timeout: 60_000 }, (_, using) => {
  beforeAll(async () => {
    if (made) return;
    made = true;
    const hiss = (seed: number) => ['-f', 'lavfi', '-i', `anoisesrc=c=pink:r=48000:d=12:a=0.2:seed=${seed},aformat=channel_layouts=stereo`];
    // Slides: a still that changes every four seconds, packed as tightly as a careful encoder can.
    await make('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=1/4:d=12,fps=30', ...[1, 2, 3, 4].flatMap(hiss), ...[0, 1, 2, 3, 4].flatMap((index) => ['-map', String(index)]), '-t', '12',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-g', '600', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
      ...['Mic', 'Desktop', 'Program', 'Guest'].flatMap((title, index) => [`-metadata:s:a:${index}`, `title=${title}`]), at('slides.mkv'));
    // Eight calm seconds, then two busy ones.
    await make('-f', 'lavfi', '-i', 'mandelbrot=s=320x180:r=30,noise=alls=6:allf=t', '-t', '2', ...quick, at('busy.mp4'));
    await make('-f', 'lavfi', '-i', 'color=gray:s=320x180:r=30:d=8', '-i', at('busy.mp4'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', ...quick, at('calm-busy.mp4'));
    // Every frame has a brightness of its own, far from its neighbours'. A tone starts at three seconds.
    const ramp = ["color=black:s=160x90:r=25:d=6,format=yuv420p,geq=lum='16+mod(N*61,220)':cb=128:cr=128", "sine=1000:r=48000:d=6,volume=0:enable='lt(t,3)',volume=6"].flatMap((source) => ['-f', 'lavfi', '-i', source]);
    quick.push('-sc_threshold', '0');
    await make(...ramp, ...quick, '-g', '60', '-bf', '3', '-c:a', 'aac', at('ramp.mp4'));
    await make(...ramp, ...quick, '-g', '60', '-bf', '3', '-c:a', 'aac', '-f', 'mpegts', at('ramp.ts'));
    // The same with frames only every 0.4 s from the second to the fourth second.
    await make(...ramp, '-vf', "select='if(between(t,2,3.99),not(mod(n,10)),1)'", '-fps_mode', 'vfr', ...quick, '-g', '60', '-c:a', 'aac', at('gaps.mp4'));
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=60:d=4', '-vf', "select='if(lt(t,2),not(mod(n,30)),1)'", '-fps_mode', 'vfr', '-enc_time_base', '1/60000', ...quick, at('bursts.mp4'));
    await make('-f', 'lavfi', '-i', 'color=0xC02020:s=160x90:r=30:d=1', '-vf', 'format=bgr0', '-c:v', 'ffv1', at('rgb.mkv'));
    await make('-f', 'lavfi', '-i', 'testsrc2=s=300x300:d=1,noise=alls=40', '-frames:v', '1', at('cover.png'));
    await make('-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.1:r=44100:d=10', '-i', at('cover.png'), '-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic', '-c:a', 'libmp3lame', '-b:a', '192k', at('song.mp3'));
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-map', '0', '-map', '1', '-map', '1', ...quick, '-c:a', 'aac', at('two.mov'));
    // A second sound track in a format nothing can read, as iPhones write next to the ordinary one.
    const bytes = await readFile(at('two.mov'));
    const details = bytes.lastIndexOf('esds');
    bytes.write('dapa', details);
    for (let index = bytes.indexOf('mp4a', details - 100); index !== -1; index = bytes.indexOf('mp4a', index + 1)) bytes.write('apac', index);
    await writeFile(at('unknown-track.mov'), bytes);
    await writeFile(at('words.txt'), 'no video here');
    // A photo with music over it, as slideshows are: hardly any picture data after the first frame.
    await make('-f', 'lavfi', '-i', 'mandelbrot=s=640x360', '-frames:v', '1', at('photo.png'));
    await make('-loop', '1', '-framerate', '1', '-i', at('photo.png'), '-f', 'lavfi', '-i', 'anoisesrc=c=pink:r=48000:d=60:a=0.2', '-t', '60', ...quick, '-tune', 'stillimage', '-c:a', 'aac', '-b:a', '160k', at('photo.mp4'));
    // Frames at uneven times, in a container that counts in milliseconds.
    await make(...ramp, '-vf', "select='if(between(t,3,4.9),eq(n,75),not(eq(mod(n,7),3)))'", '-fps_mode', 'vfr', ...quick, '-c:a', 'aac', at('uneven.mp4'));
    await make('-i', at('uneven.mp4'), '-c', 'copy', at('uneven.mkv'));
    // Three blocks of sound are missing after one second.
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=3', '-f', 'lavfi', '-i', "sine=1000:r=48000:d=3,volume='if(lt(t,2),0,6)':eval=frame", ...quick, '-c:a', 'aac', at('no-hole.mkv'));
    await make('-i', at('no-hole.mkv'), '-c', 'copy', '-bsf:a', 'noise=drop=between(n\\,47\\,49)', at('hole.mkv'));
    // The picture starts two seconds after the sound.
    await make('-itsoffset', '2', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=2', '-f', 'lavfi', '-i', 'sine=d=4', ...quick, '-c:a', 'aac', at('late-picture.mp4'));
    // The picture is renewed strip by strip, with no whole one after the first.
    await make(...ramp, ...quick, '-g', '50', '-x264-params', 'intra-refresh=1', '-c:a', 'aac', at('strips.mp4'));
    // A short beep every second.
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=6', '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*1000*t)*lt(mod(t,1),0.1)':s=48000:d=6", ...quick, '-c:a', 'aac', at('beeps.mp4'));
  }, 60_000);

  it('meets a quality without shrinking the picture or giving up, whatever the source takes', async () => {
    for (const changes of [{}, { trim: { start: 0, end: 6 } }, { framing: { mirrored: true } }, { framing: { crop: { x: 0, y: 0, width: 640, height: 300 } } }] satisfies Partial<VideoExport>[]) {
      const { info, output, source } = await convert(using, 'slides.mkv', video(changes));
      expect(source.audio!.bitsPerSecond).toBeGreaterThan(100_000);
      expect(source.audio!.bitsPerSecond).toBeLessThan(145_000);
      expect(info).toMatchObject({ audioTracks: 4, video: { width: 640, height: changes.framing && 'crop' in changes.framing ? 300 : 360 } });
      if (changes.framing && 'mirrored' in changes.framing) expect(await vmaf(output, at('slides.mkv'), 'hflip')).toBeGreaterThan(88);
    }
  });

  it('gives a busy part what it needs, not the average of a calm file', async () => {
    const choice = video({ trim: { start: 8 } });
    const info = await probeMedia(using, at('calm-busy.mp4'));
    const curve = await measureVideo(using, at('calm-busy.mp4'), info, choice);
    // The hardware encoder needs about as much as this source has.
    if (using === engine) expect(curve.alreadySmall).toBe(false);
    expect(videoBitsFor(curve, 75)).toBeGreaterThan(info.video!.bitsPerSecond! * 1.2);
    expect(await vmaf((await convert(using, 'calm-busy.mp4', choice)).output, at('busy.mp4'))).toBeGreaterThan(90);
  });

  it('shows the right frames at every moment of a cut, with the sound in step', async () => {
    for (const file of ['ramp.mp4', 'ramp.ts', 'gaps.mp4']) {
      const original = await frames(at(file));
      for (const trim of [{ start: 2.3, end: 4.1 }, { start: 1, end: 3.5 }, { start: 5.97 }, { start: 2.05, end: 2.35 }]) {
        const { output, info } = await convert(using, file, video({ trim, target: { by: 'quality', quality: 98 } }));
        const kept = (trim.end ?? 6) - trim.start;
        const result = await frames(output);
        const label = `${file} from ${trim.start}`;
        expect(result[0]?.at, label).toBeCloseTo(0, 2);
        // At each moment, both show the frame that started last. Frames keep their even spacing, so one may move by half its length.
        const showing = (list: typeof original, moment: number) => list.filter((frame) => frame.at <= moment + 0.002).at(-1)!.light;
        for (let moment = 0.02; moment < kept - 0.04; moment += 0.04) {
          const wanted = [-0.021, 0, 0.021].map((drift) => showing(original, trim.start + moment + drift));
          expect(Math.min(...wanted.map((light) => Math.abs(light - showing(result, moment)))), `${label} at ${moment}`).toBeLessThan(10);
        }
        expect(Math.abs(info.duration! - kept), label).toBeLessThan(0.08);
        if (trim.start < 3 && (trim.end ?? 6) > 3.1) expect(Math.abs(await heardAt(output) - (3 - trim.start)), label).toBeLessThan(0.05);
      }
    }
  });

  it('fills in for sound that ended before the cut', async () => {
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=4', '-f', 'lavfi', '-i', 'sine=d=1', ...quick, '-c:a', 'aac', at('short-sound.mkv'));
    expect((await convert(using, 'short-sound.mkv', video({ trim: { start: 2 } }))).info).toMatchObject({ audioTracks: 1, video: { width: 160 } });
  });

  it('speeds up a still part with several sound tracks, one of which ends in it', async () => {
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=9', '-f', 'lavfi', '-i', 'sine=d=9', '-f', 'lavfi', '-i', 'sine=d=4', '-map', '0', '-map', '1', '-map', '2',
      '-vf', "select='lt(t,1)+gte(t,8)'", '-fps_mode', 'vfr', ...quick, '-c:a', 'aac', at('still-part.mp4'));
    for (const trim of [{ start: 3, end: 6 }, { start: 3, end: 8.5 }]) for (const speed of [1, 2]) {
      const { info } = await convert(using, 'still-part.mp4', video({ trim, speed }));
      expect(info).toMatchObject({ audioTracks: 2, video: { width: 160 } });
      expect(Math.abs(info.duration! - (trim.end - trim.start) / speed)).toBeLessThan(0.1);
    }
  });

  it('leaves out a sound track it cannot read, and says so', async () => {
    const { source, info } = await convert(using, 'unknown-track.mov', video());
    expect(source).toMatchObject({ audioTracks: 1, soundLeftOut: 1 });
    expect(info.audioTracks).toBe(1);
  });

  it('leaves no folder behind when stopped early or given something unreadable', async () => {
    const info = await probeMedia(using, at('ramp.mp4'));
    // Other tests use the shared folder at the same time.
    const own = await mkdtemp(at('temp-'));
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, own);
    await expect(convertMedia(using, at('words.txt'), at('never.mp4'), info, video())).rejects.toMatchObject({ code: 'failed' });
    const stop = new AbortController();
    const work = convertMedia(using, at('ramp.mp4'), at('never.mp4'), info, video(), { signal: stop.signal });
    setTimeout(() => stop.abort(new Error('stopped')), 15);
    await expect(work).rejects.toThrow('stopped');
    expect(await readdir(own)).toEqual([]);
    vi.unstubAllEnvs();
  });

  it('keeps every frame of a burst when sped up', async () => {
    const { output, source } = await convert(using, 'bursts.mp4', video({ trim: { start: 2 }, speed: 0.8 }));
    expect(source.video!.fastestFrames).toBeCloseTo(60, 0);
    expect((await frames(output)).length).toBeGreaterThanOrEqual(119);
    // Twice as fast, 60 a second is the most the source ever showed.
    const { output: faster } = await convert(using, 'bursts.mp4', video({ speed: 2 }));
    const last = (await frames(faster)).filter((frame) => frame.at >= 1.02 && frame.at < 1.98);
    expect(last.length).toBeGreaterThan(54);
  });

  it('counts a cover in a typed size, and does without one it cannot write', async () => {
    const cover = (await stat(at('cover.png'))).size;
    const target = { by: 'size', bytes: cover + 60_000 } as const;
    const { bytes, info } = await convert(using, 'song.mp3', sound({ keepCover: true, target }));
    if (using === engine) expect(info.hasCover).toBe(true);
    expect(bytes).toBeLessThanOrEqual(target.bytes);
    expect(bytes).toBeGreaterThan(info.hasCover ? target.bytes * 0.95 : 50_000);
    expect((await convert(using, 'song.mp3', sound({ keepCover: true }))).info.audioTracks).toBe(1);
  });

  it('makes sound of any typed size, or says it cannot', async () => {
    for (const format of ['ogg', 'mp3', 'm4a', 'opus'] as const) {
      if (!availableFormats(using).includes(format)) continue;
      // One voice at half the usual rate, which Vorbis is narrow about.
      await make('-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.3:r=22050:d=8', '-ac', '1', at(`voice-${format}.wav`));
      for (const bytes of [2_000, 12_000, 24_000, 40_000, 1_000_000]) {
        const made = await convert(using, `voice-${format}.wav`, sound({ format, target: { by: 'size', bytes } })).catch((error: unknown) => error);
        if (made instanceof Error) expect(made).toMatchObject({ code: 'size-unreachable' });
        else expect((made as { bytes: number }).bytes).toBeLessThanOrEqual(bytes);
      }
    }
  });

  it('turns RGB into the ordinary HD colours, and says which they are', async () => {
    const { output } = await convert(using, 'rgb.mkv', video({ target: { by: 'quality', quality: 100 } }));
    const { stdout } = await run(engine!.ffprobe!, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=color_space,color_range,color_primaries,color_transfer', '-of', 'csv=p=0', output]);
    expect(stdout.trim()).toBe('tv,bt709,bt709,bt709');
    const { stdout: pixel } = await make('-i', output, '-frames:v', '1', '-vf', 'crop=8:8,scale=in_color_matrix=bt709:in_range=tv,format=gbrp,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1');
    [0xC0, 0x20, 0x20].forEach((wanted, index) => expect(Math.abs(pixel[index]! - wanted)).toBeLessThan(6));
  });

  it('keeps the bar moving when a second encode is needed', async () => {
    const steps: number[] = [];
    await convert(using, 'slides.mkv', video({ framing: { mirrored: true } }), (fraction) => steps.push(fraction));
    expect(steps.at(-1)).toBe(1);
    expect(steps.every((value, index) => !index || value > steps[index - 1]!)).toBe(true);
    expect(steps.filter((value) => value > 0.97 && value < 1).length).toBeLessThanOrEqual(2);
  });

  it('uses a typed size, and most of it where the picture is busy', async () => {
    const busy = 'trim=start_frame=240,setpts=PTS-STARTPTS';
    const usual = await convert(using, 'calm-busy.mp4', video({ framing: { mirrored: true } }));
    for (const share of [0.6, 1.1]) {
      const target = { by: 'size', bytes: Math.round(usual.bytes * share) } as const;
      const { output, bytes } = await convert(using, 'calm-busy.mp4', video({ framing: { mirrored: true }, target }));
      expect(bytes).toBeLessThanOrEqual(target.bytes);
      expect(bytes).toBeGreaterThan(target.bytes * 0.9);
      await make('-i', output, '-vf', busy, ...quick, '-crf', '0', at('busy-part.mp4'));
      expect(await vmaf(at('busy-part.mp4'), at('calm-busy.mp4'), `hflip,${busy}`)).toBeGreaterThan(share > 1 ? 90 : 75);
    }
  });

  it('never makes a typed size worse than the usual quality that fits in it', async () => {
    for (const framing of [{}, { mirrored: true }]) {
      const before = framing.mirrored ? 'hflip' : 'null';
      const usual = await convert(using, 'photo.mp4', video({ framing }));
      const typed = await convert(using, 'photo.mp4', video({ framing, target: { by: 'size', bytes: Math.round(usual.bytes * 1.05) } }));
      expect(typed.bytes).toBeLessThanOrEqual(usual.bytes * 1.05);
      expect(await vmaf(typed.output, at('photo.mp4'), before)).toBeGreaterThan(await vmaf(usual.output, at('photo.mp4'), before) - 0.5);
      expect(typed.info.audio!.bitsPerSecond!).toBeGreaterThan(usual.info.audio!.bitsPerSecond! * 0.98);
    }
  });

  it('says a size is out of reach instead of passing on what FFmpeg says', async () => {
    for (const bytes of [600, 28_960, 29_300, 30_000]) {
      const made = await convert(using, 'ramp.mp4', video({ target: { by: 'size', bytes } })).catch((error: unknown) => error);
      if (made instanceof Error) expect(made).toMatchObject({ code: 'size-unreachable' });
      else expect((made as { bytes: number }).bytes).toBeLessThanOrEqual(bytes);
    }
  });

  it('keeps every frame of a video with uneven times', async () => {
    const { length } = await frames(at('uneven.mkv'));
    for (const [changes, wanted] of [[{}, length], [{ speed: 0.5 }, length], [{ target: { by: 'rate', kilobitsPerSecond: 300 } }, length],
      ...(using === engine ? [[{ format: 'webm' }, length] as const] : [])] as const) {
      expect(await frames((await convert(using, 'uneven.mkv', video({ framing: { mirrored: true }, ...changes } as Partial<VideoExport>))).output)).toHaveLength(wanted);
    }
    // At twice the speed they come 50 times a second, although the file says 16.
    expect((await probeMedia(using, at('uneven.mkv'))).video!.fastestFrames).toBeGreaterThanOrEqual(25);
  });

  it('keeps a steady rate steady, from a file that rounds its times', async () => {
    await make('-i', at('two.mov'), '-map', '0:v', '-c', 'copy', at('steady.mkv'));
    for (const [speed, wanted] of [[1, 30], [0.5, 15]] as const) {
      const { output } = await convert(using, 'steady.mkv', video({ framing: { mirrored: true }, speed }));
      const { stdout } = await run(engine!.ffprobe!, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', output]);
      const times = stdout.trim().split('\n').map(parseFloat).sort((a, b) => a - b);
      expect(times).toHaveLength(60);
      times.forEach((time, index) => expect(Math.abs(time - index / wanted)).toBeLessThan(0.0002));
    }
  });

  it('keeps short holes in the sound, so what follows is on time', async () => {
    const onTime = await heardAt(at('no-hole.mkv'));
    const { output } = await convert(using, 'hole.mkv', video({ sound: { gain: -1 } }));
    expect(Math.abs(await heardAt(output) - onTime)).toBeLessThan(0.02);
  });

  it('shows the first picture through a cut that ends before it', async () => {
    const { output, info } = await convert(using, 'late-picture.mp4', video({ trim: { start: 0, end: 1.5 } }));
    const shown = await frames(output);
    expect(shown[0]!.at).toBeLessThan(0.05);
    expect(shown.at(-1)!.at).toBeGreaterThan(1.4);
    expect(info.duration).toBeCloseTo(1.5, 1);
  });

  it('opens a cut on the right frame when the picture is renewed strip by strip', async () => {
    const source = await frames(at('strips.mp4'));
    const { output } = await convert(using, 'strips.mp4', video({ trim: { start: 4.2, end: 5.2 } }));
    const shown = await frames(output);
    expect(shown[0]!.at).toBeLessThan(0.03);
    expect(shown).toHaveLength(25);
    shown.forEach(({ light }, index) => expect(Math.abs(light - source[105 + index]!.light)).toBeLessThan(8));
  });

  it('keeps slowed sound with the picture, to the end', async () => {
    for (const [speed, near] of [[0.5, 0.035], [0.25, 0.06]] as const) {
      const { output } = await convert(using, 'beeps.mp4', video({ speed, trim: { start: 0.5, end: 5.5 } }));
      const { stdout } = await make('-i', output, '-map', '0:a:0', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1');
      const heard: number[] = [];
      let last = -Infinity;
      for (let index = 0; index < stdout.length / 2; index += 1) {
        if (Math.abs(stdout.readInt16LE(index * 2)) < 2500) continue;
        if (index - last > 3200) heard.push(index / 8000);
        last = index;
      }
      expect(heard).toHaveLength(5);
      heard.forEach((time, index) => expect(Math.abs(time - (0.5 + index) / speed)).toBeLessThan(near));
      expect(Math.abs(stdout.length / 16_000 - 5 / speed)).toBeLessThan(0.07);
    }
  });
});

describe.skipIf(!lgpl)('AV1 with the LGPL FFmpeg', { timeout: 60_000 }, () => {
  it('says beforehand that it cannot read the picture', async () => {
    if (!engine!.encoders.has('libsvtav1')) return;
    await make('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=1', '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libsvtav1', '-preset', '12', '-c:a', 'aac', at('av1.mp4'));
    const info = await probeMedia(lgpl!, at('av1.mp4'));
    expect(info).toMatchObject({ pictureLeftOut: 'av1', audioTracks: 1 });
    expect(info.video).toBeUndefined();
    await expect(convertMedia(lgpl!, at('av1.mp4'), at('av1-out.mp4'), info, video())).rejects.toThrow('cannot read a picture in av1');
    const readable = await probeMedia(engine!, at('av1.mp4'));
    expect(readable.video?.codec).toBe('av1');
    expect(readable.pictureLeftOut).toBeUndefined();
  });
});

describe.skipIf(!lgpl || !availableCodecs(lgpl).includes('h265'))('hardware H.265', { timeout: 60_000 }, () => {
  it('shows a size near the one it makes, although its levels are far apart', async () => {
    await make('-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:r=30:start_scale=0.3,eq=brightness=-0.35:contrast=0.5,noise=alls=5:allf=t', '-t', '2', ...quick, '-crf', '4', at('dark.mp4'));
    const info = await probeMedia(lgpl!, at('dark.mp4'));
    const choice = video({ codec: 'h265' });
    const curve = await measureVideo(lgpl!, at('dark.mp4'), info, choice);
    const { bytes } = await convertMedia(lgpl!, at('dark.mp4'), at('dark-out.mp4'), info, choice, { curve });
    expect(bytesFor(curve, 75, info.duration!) / bytes).toBeGreaterThan(0.83);
    expect(bytesFor(curve, 75, info.duration!) / bytes).toBeLessThan(1.25);
  });
});

describe.skipIf(!ready || process.platform === 'win32')('an engine with limits', () => {
  it('describes itself one process at a time and at low priority', async () => {
    const place = await mkdtemp(path.join(tmpdir(), 'limits-test-'));
    const log = path.join(place, 'log');
    try {
      for (const [name, tool] of [['ffmpeg', engine!.ffmpeg], ['ffprobe', engine!.ffprobe!]] as const) {
        const file = path.join(place, name);
        await writeFile(file, `#!/bin/sh\nsleep 0.05\necho "start $(ps -o ni= -p $$)" >> "${log}"\n"${tool}" "$@"\ncode=$?\necho end >> "${log}"\nexit $code\n`);
        await chmod(file, 0o755);
      }
      const limited = await describeMediaEngine({ ffmpeg: path.join(place, 'ffmpeg'), ffprobe: path.join(place, 'ffprobe'), limits: { lowPriority: true, maxParallel: 1 } });
      await probeMedia(limited, at('ramp.mp4'));
      const lines = (await readFile(log, 'utf8')).trim().split('\n');
      expect(lines.length).toBeGreaterThanOrEqual(8);
      lines.forEach((line, index) => expect(line).toMatch(index % 2 ? /^end$/ : /^start +[1-9]\d*$/));
    } finally { await rm(place, { recursive: true, force: true }); }
  });
});

afterAll(() => rm(folder, { recursive: true, force: true }));
