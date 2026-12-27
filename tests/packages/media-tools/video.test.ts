import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bytesFor, soundRate, type AudioExport, type VideoExport } from '@lumacast/media-model';
import { availableCodecs, convertMedia, findMediaEngine, measureVideo, probeMedia, retime, runEngine, type MediaEngine } from '@lumacast/media-tools';

const engine = await findMediaEngine();
const ready = !!engine?.ffprobe && ['libx264', 'aac', 'libmp3lame'].every((name) => engine.encoders.has(name)) && engine.filters.has('libvmaf');
/** The same FFmpeg with only what LumaCast's LGPL build has. */
const lgpl: MediaEngine = {
  ...engine!, ffprobe: undefined,
  encoders: new Set([...engine?.encoders ?? []].filter((name) => !name.startsWith('lib'))),
  filters: new Set([...engine?.filters ?? []].filter((name) => name !== 'libvmaf' && name !== 'zscale')),
};

const run = promisify(execFile);
let folder = '';
let count = 0;
const at = (name: string) => path.join(folder, name);
const next = (extension: string) => at(`out${count += 1}.${extension}`);
const make = (...args: string[]) => runEngine(engine!.ffmpeg, ['-v', 'error', '-y', ...args]);
const video = (changes: Partial<VideoExport> = {}): VideoExport => ({
  kind: 'video', format: 'mp4', target: { by: 'quality', quality: 75 }, trim: { start: 0 }, framing: {}, encodeSpeed: 'faster', audio: {}, sound: {}, ...changes,
});
const sound = (changes: Partial<AudioExport> = {}): AudioExport => ({
  kind: 'audio', format: 'mp3', target: { by: 'quality', quality: 75 }, trim: { start: 0 }, audio: {}, sound: {}, ...changes,
});
async function convert(file: string, choice: VideoExport | AudioExport, using = engine!, onProgress?: (fraction: number) => void) {
  const output = next(choice.format);
  const { bytes } = await convertMedia(using, at(file), output, await probeMedia(using, at(file)), choice, { onProgress });
  expect((await stat(output)).size).toBe(bytes);
  return { output, bytes, info: await probeMedia(engine!, output) };
}
async function describeFile(file: string, entries: string, streams?: string): Promise<string> {
  return (await run(engine!.ffprobe!, ['-v', 'error', ...(streams ? ['-select_streams', streams] : []), '-show_entries', entries, '-of', 'compact', file])).stdout;
}
/** Mean of red, green and blue for a spot in the first frame. */
async function colourAt(file: string, x: number, y: number): Promise<number[]> {
  const { stdout } = await make('-i', file, '-frames:v', '1', '-vf', `crop=8:8:${x}:${y}:exact=1,scale=1:1,format=rgb24`, '-f', 'rawvideo', 'pipe:1');
  return [...stdout];
}

describe('subtitle times', () => {
  it('follow the speed', () => {
    expect(retime('1\n00:00:01,000 --> 00:01:30,500\nAt 00:00:10 sharp\n', 2)).toBe('1\n00:00:00,500 --> 00:00:45,250\nAt 00:00:10 sharp\n');
    expect(retime('00:59:59,900 --> 01:00:00,000', 0.5)).toBe('01:59:59,800 --> 02:00:00,000\n');
  });
  it('follow the cut, and drop words outside it', () => {
    const words = '1\n00:00:01,000 --> 00:00:02,000\nBefore\n\n2\n00:00:04,000 --> 00:00:06,000\nAcross\nTwo lines\n\n3\n00:00:09,000 --> 00:00:10,000\nAfter\n';
    expect(retime(words, 2, 5, 1.5)).toBe('2\n00:00:00,000 --> 00:00:00,500\nAcross\nTwo lines\n');
    expect(retime(words, 1, 20, 5)).toBe('');
    expect(retime(words, 1, 8.5, 5, 60)).toBe('3\n00:01:00,500 --> 00:01:01,500\nAfter\n');
  });
});

/** With libvmaf or without, so that joining is tried with the FFmpeg of any computer. */
describe.skipIf(!engine?.ffprobe || !['libx264', 'aac', 'libmp3lame'].every((name) => engine.encoders.has(name)))('leaving out the middle', { timeout: 60_000 }, () => {
  const quick = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p'];
  /** Brightness tells which second a picture is from, and the pitch which a sound is from. */
  const seconds = "geq=lum='16+20*floor(T)':cb=128:cr=128";
  const tones = 'aevalsrc=0.4*sin(2*PI*(400+200*floor(t))*t):s=48000:d=10';
  const cuts = [{ start: 2, end: 4 }, { start: 5, end: 5 }, { start: 6, end: 9 }];
  /** The second of the source every picture is from, and when it is shown. */
  async function pictures(file: string): Promise<{ at: number; second: number }[]> {
    const { stdout } = await make('-i', file, '-map', '0:V:0', '-fps_mode', 'passthrough', '-vf', 'scale=1:1:flags=area:out_range=full,format=gray', '-f', 'rawvideo', 'pipe:1');
    const times = (await describeFile(file, 'frame=pts_time', 'v')).split('\n').flatMap((line) => /pts_time=([\d.]+)/.exec(line)?.[1] ?? []).map(Number);
    expect(times).toHaveLength(stdout.length);
    return [...stdout].map((light, index) => ({ at: times[index]!, second: Math.round(light * 219 / 255 / 20) }));
  }
  /** Which second of the source is heard at a moment: the waves in a tenth of a second give the pitch. */
  async function heard(file: string, time: number): Promise<number> {
    const { stdout } = await make('-i', file, '-map', '0:a:0', '-af', `atrim=${time - 0.05}:${time + 0.05}`, '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1');
    let rises = 0;
    for (let index = 1; index < stdout.length / 2; index += 1) if (stdout.readInt16LE(index * 2 - 2) < 0 && stdout.readInt16LE(index * 2) >= 0) rises += 1;
    return Math.round((rises * 10 - 400) / 200);
  }
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'joined-test-'));
    await writeFile(at('said.srt'), '1\n00:00:01,000 --> 00:00:01,500\nFirst\n\n2\n00:00:03,000 --> 00:00:03,500\nGone\n\n3\n00:00:09,200 --> 00:00:09,700\nLast\n');
    await make('-f', 'lavfi', '-i', `color=black:s=160x90:r=30:d=10,${seconds}`, '-f', 'lavfi', '-i', tones, '-f', 'lavfi', '-i', 'sine=300:d=1.5', '-i', at('said.srt'),
      '-map', '0', '-map', '1', '-map', '2', '-map', '3', ...quick, '-g', '77', '-c:a', 'aac', '-c:s', 'mov_text', at('seconds.mp4'));
    // As a phone or a screen recorder writes it: pictures at uneven times, one of them for a long while.
    await make('-f', 'lavfi', '-i', `color=black:s=160x90:r=30:d=10,${seconds},select='not(mod(n,3))*not(between(t,4.05,5.45))+eq(mod(n,7),0)*not(between(t,4.05,5.45))'`, '-f', 'lavfi', '-i', tones,
      '-fps_mode', 'vfr', ...quick, '-c:a', 'aac', at('uneven.mkv'));
  }, 60_000);
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it('joins the rest with every picture and sound in its place', async () => {
    const progress: number[] = [];
    const { output, info } = await convert('seconds.mp4', video({ trim: { start: 0, cuts }, keepSubtitles: true }), engine!, (fraction) => progress.push(fraction));
    expect(info.duration).toBeCloseTo(5, 1);
    expect(info.audioTracks).toBe(2);
    const shown = await pictures(output);
    expect(shown).toHaveLength(150);
    expect(shown.map(({ second }) => second)).toEqual([0, 1, 4, 5, 9].flatMap((second) => Array.from({ length: 30 }, () => second)));
    expect(await Promise.all([0.5, 1.9, 2.1, 2.9, 3.1, 3.9, 4.1, 4.8].map((time) => heard(output, time)))).toEqual([0, 1, 4, 4, 5, 5, 9, 9]);
    const words = (await make('-i', output, '-map', '0:s:0', '-f', 'srt', 'pipe:1')).stdout.toString();
    expect(words).toMatch(/00:00:01,000 --> 00:00:01,500\s+First/);
    expect(words).toMatch(/00:00:04,200 --> 00:00:04,700\s+Last/);
    expect(words).not.toContain('Gone');
    expect(progress.at(-1)).toBe(1);
  });

  it('never copies what a cut in the middle changed, at the best quality or with a generous size', async () => {
    const trim = { start: 0, cuts: [{ start: 3, end: 6 }] };
    for (const target of [{ by: 'quality', quality: 100 }, { by: 'size', bytes: 4_000_000 }, { by: 'rate', kilobitsPerSecond: 300 }] as const) {
      const { output, info } = await convert('seconds.mp4', video({ trim, target }));
      expect(info.duration).toBeCloseTo(7, 1);
      expect(new Set((await pictures(output)).map(({ second }) => second))).toEqual(new Set([0, 1, 2, 6, 7, 8, 9]));
      expect(await heard(output, 3.5)).toBe(6);
    }
  });

  it('changes nothing for a split alone', async () => {
    const plain = await convert('seconds.mp4', video({ target: { by: 'quality', quality: 100 } }));
    const split = await convert('seconds.mp4', video({ target: { by: 'quality', quality: 100 }, trim: { start: 0, cuts: [{ start: 5, end: 5 }] } }));
    expect(split.bytes).toBe(plain.bytes);
  });

  it('stays in step in a video with uneven times, faster and slower', async () => {
    for (const speed of [1, 2, 0.5]) {
      const { output, info } = await convert('uneven.mkv', video({ trim: { start: 1, end: 9.5, cuts: [{ start: 2, end: 4.5 }, { start: 6, end: 8.2 }] }, speed }));
      expect(info.duration).toBeCloseTo(3.8 / speed, 0);
      const shown = await pictures(output);
      // The picture of second 4 stays up until 5.47, also when the part starts in the middle of that.
      for (const [time, second] of [[0.5, 1], [1.5, 4], [2.2, 5], [2.9, 8], [3.6, 9]] as const) expect(shown.filter((picture) => picture.at <= time / speed + 0.02).at(-1)!.second, `${time} at ${speed}`).toBe(second);
      if (speed === 1) expect(await Promise.all([0.5, 1.2, 2.2, 2.9, 3.6].map((time) => heard(output, time)))).toEqual([1, 4, 5, 8, 9]);
    }
  });

  it('joins twenty short parts without drifting', async () => {
    const parts = Array.from({ length: 19 }, (_, index) => ({ start: 0.31 + index * 0.5, end: 0.5 + index * 0.5 }));
    const { output, info } = await convert('seconds.mp4', video({ trim: { start: 0, end: 9.81, cuts: parts } }));
    expect(info.duration).toBeCloseTo(6.2, 1);
    expect((await pictures(output)).at(-1)!.second).toBe(9);
    expect(await heard(output, 6.05)).toBe(9);
    expect(await heard(output, 3.05)).toBe(4);
  });

  it('stops reading after the last part, and tells how far it is from a late start too', async () => {
    await make('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=10:d=700', '-f', 'lavfi', '-i', 'sine=440:d=700', ...quick, '-c:a', 'aac', at('long.mp4'));
    const timed = async (choice: VideoExport | AudioExport) => {
      const progress: number[] = [];
      const started = performance.now();
      const { info } = await convert('long.mp4', choice, engine!, (fraction) => progress.push(fraction));
      return { took: performance.now() - started, info, progress };
    };
    for (const result of [video, sound]) {
      const early = await timed(result({ trim: { start: 0, end: 3, cuts: [{ start: 1, end: 2 }] } }));
      const spread = await timed(result({ trim: { start: 100, end: 700, cuts: [{ start: 101, end: 699 }] } }));
      expect(early.info.duration).toBeCloseTo(2, 0);
      expect(spread.info.duration).toBeCloseTo(2, 0);
      if (result === video) {
        expect(early.took).toBeLessThan(spread.took / 2);
        expect(spread.progress.filter((fraction) => fraction > 0.2 && fraction < 0.95).length).toBeGreaterThan(1);
      }
    }
  });

  it('holds the last picture through the parts after it, and the first through those before', async () => {
    await make('-f', 'lavfi', '-i', `color=black:s=160x90:r=30:d=5,${seconds}`, '-f', 'lavfi', '-i', tones, ...quick, '-c:a', 'aac', at('picture-ends.mp4'));
    const ended = await convert('picture-ends.mp4', video({ trim: { start: 0, cuts: [{ start: 6, end: 8 }] } }));
    const shown = await pictures(ended.output);
    expect(shown.at(-1)!.second).toBe(4);
    expect(shown.at(-1)!.at).toBeGreaterThan(7.9);
    await make('-itsoffset', '5', '-f', 'lavfi', '-i', `color=black:s=160x90:r=30:d=5,${seconds}`, '-f', 'lavfi', '-i', tones, ...quick, '-c:a', 'aac', at('picture-starts.mkv'));
    const before = await convert('picture-starts.mkv', video({ trim: { start: 0, end: 3, cuts: [{ start: 1, end: 2 }] } }));
    expect((await pictures(before.output)).map(({ second }) => second)).toEqual([0, 0]);
    expect(await heard(before.output, 1.5)).toBe(2);
  });

  it('does not hold parts that are encoded one by one to what the source takes', async () => {
    await make('-f', 'lavfi', '-i', "testsrc2=s=320x180:r=30:d=6,noise=alls=40:allf=t", '-c:v', 'libx264', '-b:v', '200k', '-pix_fmt', 'yuv420p', at('squeezed.mp4'));
    const info = await probeMedia(engine!, at('squeezed.mp4'));
    const [copied, apart] = [await measureVideo(engine!, at('squeezed.mp4'), info, video()), await measureVideo(engine!, at('squeezed.mp4'), info, video({ apart: true }))];
    expect(copied.points[0]!.bitsPerSecond).toBeLessThan(250_000);
    expect(apart.points[0]!.bitsPerSecond).toBeGreaterThan(copied.points[0]!.bitsPerSecond * 1.2);
  });

  it('joins sound alone, from a video and from a sound', async () => {
    const made = await convert('seconds.mp4', sound({ trim: { start: 0, cuts } }));
    expect(made.info.duration).toBeCloseTo(5, 1);
    expect(await heard(made.output, 4.5)).toBe(9);
    await make('-f', 'lavfi', '-i', tones, at('tones.wav'));
    const again = await convert('tones.wav', sound({ trim: { start: 1, cuts: [{ start: 2, end: 7 }] }, audio: { evenLoudness: true } }));
    expect(again.info.duration).toBeCloseTo(4, 1);
    expect(await Promise.all([0.5, 1.5, 3.5].map((time) => heard(again.output, time)))).toEqual([1, 7, 9]);
  });

  it('measures only what is kept', async () => {
    const info = await probeMedia(engine!, at('seconds.mp4'));
    const curve = await measureVideo(engine!, at('seconds.mp4'), info, video({ trim: { start: 0, cuts } }));
    expect(curve.measured).toBe(true);
    const { bytes } = await convertMedia(engine!, at('seconds.mp4'), next('mp4'), info, video({ trim: { start: 0, cuts }, target: { by: 'size', bytes: 120_000 } }), { curve });
    expect(bytes).toBeLessThanOrEqual(120_000);
  });
});

describe.skipIf(!ready)('converting video and sound', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'video-test-'));
    await writeFile(at('words.srt'), '1\n00:00:00,500 --> 00:00:01,500\nHello\n');
    const quick = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k'];
    // Moving texture with fresh noise in every frame, which is closer to camera footage than a test card.
    await make('-f', 'lavfi', '-i', 'mandelbrot=s=640x360:r=30,noise=alls=6:allf=t', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.3', '-t', '6', ...quick, at('-film: 100%.mp4'));
    // PCM, because AAC would start the picture 21 ms late and put its frames between trim points.
    // Four coloured quarters; the picture turns white and the tone starts at exactly two seconds.
    await make('-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=4', '-f', 'lavfi', '-i', 'color=lime:s=160x90:r=30:d=4', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=4', '-f', 'lavfi', '-i', 'color=yellow:s=160x90:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=1000:r=48000:d=4', '-f', 'lavfi', '-i', 'sine=300:r=48000:d=4', '-i', at('words.srt'), '-filter_complex',
      "[0][1]hstack[a];[2][3]hstack[b];[a][b]vstack,drawbox=c=white:t=fill:enable='gte(t,2)'[v];[4]volume=0:enable='lt(t,2)'[s]", '-map', '[v]', '-map', '[s]', '-map', '5', '-map', '6',
      ...quick, '-c:a', 'pcm_s16le', '-c:s', 'srt', '-metadata:s:a:0', 'title=Voice', '-metadata:s:a:1', 'title=Desktop', '-metadata', 'title=Secret', '-metadata', 'location=+10+20/', at('marks.mkv'));
    await make('-f', 'lavfi', '-i', 'testsrc2=s=64x64:d=1', '-frames:v', '1', at('cover.png'));
    await make('-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.1:r=44100:d=10', '-i', at('cover.png'), '-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic',
      '-c:a', 'libmp3lame', '-b:a', '256k', '-metadata', 'title=Song', '-metadata', 'artist=Band', at('song.mp3'));
  }, 60_000);
  afterAll(() => rm(folder, { recursive: true, force: true }));
  afterEach(async () => { expect((await readdir(folder)).filter((name) => name.includes('.fits'))).toEqual([]); });

  it('makes a video much smaller, looking the same, at about the size it showed', async () => {
    const file = '-film: 100%.mp4';
    const info = await probeMedia(engine!, at(file));
    const steps: number[] = [];
    const curve = await measureVideo(engine!, at(file), info, video(), { onProgress: (fraction) => steps.push(fraction) });
    expect(curve).toMatchObject({ encoder: 'libx264', measured: true, alreadySmall: false });
    expect(steps.at(-1)).toBe(1);
    const output = next('mp4');
    const progress: number[] = [];
    const { bytes } = await convertMedia(engine!, at(file), output, info, video(), { curve, onProgress: (fraction) => progress.push(fraction) });
    expect(bytes).toBeLessThan(info.bytes * 0.5);
    const shown = bytesFor(curve, 75, info.duration!, soundRate(info.audio, video()));
    expect(bytes / shown).toBeGreaterThan(0.8);
    expect(bytes / shown).toBeLessThan(1.2);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((value, index) => index === 0 || value > progress[index - 1]!)).toBe(true);
    const { log } = await runEngine(engine!.ffmpeg, ['-v', 'info', '-i', output, '-i', at(file), '-lavfi', '[0:v]settb=1/30,setpts=N[a];[1:v]settb=1/30,setpts=N[b];[a][b]libvmaf=n_threads=4', '-f', 'null', '-']);
    expect(Number(/VMAF score: ([\d.]+)/.exec(log)![1])).toBeGreaterThan(93);
    expect(await describeFile(output, 'stream=codec_name,pix_fmt')).toMatch(/h264\|pix_fmt=yuv420p[\s\S]*aac/);
  });

  it('works the same with an FFmpeg that has no GPL parts', async ({ skip }) => {
    const [codec] = availableCodecs(lgpl);
    if (!codec) skip('This computer has no hardware encoder.');
    const { info, bytes } = await convert('-film: 100%.mp4', video({ codec }), lgpl);
    expect(info.video).toMatchObject({ width: 640, height: 360, codec });
    expect(bytes).toBeLessThan((await stat(at('-film: 100%.mp4'))).size);
    const sized = await convert('-film: 100%.mp4', video({ codec, target: { by: 'size', bytes: 1_500_000 } }), lgpl);
    expect(sized.bytes).toBeLessThanOrEqual(1_500_000);
    expect(sized.bytes).toBeGreaterThan(1_350_000);
  });

  it('lands just under a typed size', async () => {
    for (const bytes of [400_000, 1_500_000]) {
      const result = await convert('-film: 100%.mp4', video({ target: { by: 'size', bytes } }));
      expect(result.bytes).toBeLessThanOrEqual(bytes);
      expect(result.bytes).toBeGreaterThanOrEqual(bytes * 0.95);
      expect(result.info.audioTracks).toBe(1);
    }
    const output = next('mp4');
    const info = await probeMedia(engine!, at('-film: 100%.mp4'));
    await expect(convertMedia(engine!, at('-film: 100%.mp4'), output, info, video({ target: { by: 'size', bytes: 6_000 } }))).rejects.toMatchObject({ code: 'size-unreachable' });
    await expect(access(output)).rejects.toThrow();
  });

  it('copies a video that is already as small as it gets, and keeps its look when it has to encode', async () => {
    const small = await convert('-film: 100%.mp4', video({ target: { by: 'quality', quality: 30 } }));
    const again = path.basename(small.output);
    const curve = await measureVideo(engine!, small.output, small.info, video());
    expect(curve.alreadySmall).toBe(true);
    const copied = await convert(again, video());
    expect(copied.bytes).toBeLessThanOrEqual(small.bytes * 1.01);
    const turned = await convert(again, video({ framing: { rotation: 90 } }));
    expect(turned.info.video).toMatchObject({ width: 360, height: 640 });
    const { log } = await runEngine(engine!.ffmpeg, ['-v', 'info', '-i', turned.output, '-i', small.output, '-lavfi',
      '[1:v]transpose=clock,settb=1/30,setpts=N[b];[0:v]settb=1/30,setpts=N[a];[a][b]libvmaf=n_threads=4', '-f', 'null', '-']);
    expect(Number(/VMAF score: ([\d.]+)/.exec(log)![1])).toBeGreaterThan(88);
  });

  it('trims on the exact frame, in sync, and keeps every sound track', async () => {
    const { output, info } = await convert('marks.mkv', video({ trim: { start: 1.5, end: 3.5 } }));
    expect(info.duration).toBeCloseTo(2, 1);
    expect(info.audioTracks).toBe(2);
    const tags = await describeFile(output, 'stream_tags:format_tags');
    expect(tags).toMatch(/Voice/);
    expect(tags).toMatch(/Desktop/);
    expect(tags).not.toMatch(/Secret|location|10\.0/);
    const { stdout } = await make('-i', output, '-map', '0:v', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', 'pipe:1');
    expect([...stdout].findIndex((light) => light > 230)).toBe(15);
    const samples = (await make('-i', output, '-map', '0:a:0', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1')).stdout;
    const loud = Array.from({ length: samples.length / 2 }, (_, index) => Math.abs(samples.readInt16LE(index * 2))).findIndex((value) => value > 500);
    expect(Math.abs(loud / 8000 - 0.5)).toBeLessThan(0.04);
  });

  it('crops, then turns, then mirrors', async () => {
    // The top half is red then green. Turned clockwise, red is on top; mirroring left to right leaves it there.
    const { output, info } = await convert('marks.mkv', video({ trim: { start: 0, end: 1 }, framing: { crop: { x: 0, y: 0, width: 320, height: 91 }, rotation: 90, mirrored: true } }));
    expect(info.video).toMatchObject({ width: 90, height: 320 });
    const [red, green] = [await colourAt(output, 40, 40), await colourAt(output, 40, 280)];
    expect(red[0]).toBeGreaterThan(200);
    expect(green[1]).toBeGreaterThan(200);
    // Uncropped, the left column (red over blue) becomes the top row reversed; mirrored back it reads red, blue.
    const whole = await convert('marks.mkv', video({ trim: { start: 0, end: 1 }, framing: { rotation: 90, mirrored: true }, resolution: 90 }));
    expect(whole.info.video).toMatchObject({ width: 90, height: 160 });
    expect((await colourAt(whole.output, 10, 20))[0]).toBeGreaterThan(200);
    expect((await colourAt(whole.output, 75, 20))[2]).toBeGreaterThan(200);
    expect((await convert('marks.mkv', video({ trim: { start: 0, end: 1 }, resolution: 2160 }))).info.video).toMatchObject({ height: 180 });
  });

  it('changes speed without changing pitch, and moves subtitles along', async () => {
    const { output, info } = await convert('marks.mkv', video({ speed: 2, keepSubtitles: true }));
    expect(info.duration).toBeCloseTo(2, 1);
    expect(info.subtitles).toBe(1);
    expect(info.video!.framesPerSecond).toBeCloseTo(30, 0);
    const words = (await make('-i', output, '-map', '0:s', '-f', 'srt', 'pipe:1')).stdout.toString();
    expect(words).toContain('00:00:00,250 --> 00:00:00,750');
    // The second track is a steady 300 Hz tone: count how often it crosses zero in one second.
    const samples = (await make('-ss', '0.5', '-t', '1', '-i', output, '-map', '0:a:1', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1')).stdout;
    let crossings = 0;
    for (let index = 2; index < samples.length; index += 2) if (samples.readInt16LE(index) >= 0 !== samples.readInt16LE(index - 2) >= 0) crossings += 1;
    expect(crossings / 2).toBeGreaterThan(285);
    expect(crossings / 2).toBeLessThan(315);
  });

  it('writes the other containers', async () => {
    const options = { trim: { start: 0, end: 1 }, keepSubtitles: true, target: { by: 'rate', kilobitsPerSecond: 400 } } as const;
    expect((await convert('marks.mkv', video({ ...options, format: 'mov' }))).info).toMatchObject({ audioTracks: 2, subtitles: 1 });
    expect((await convert('marks.mkv', video({ ...options, format: 'mkv' }))).info).toMatchObject({ audioTracks: 2, subtitles: 1 });
    if (engine!.encoders.has('libvpx-vp9') && engine!.encoders.has('libopus')) {
      expect((await convert('marks.mkv', video({ ...options, format: 'webm' }))).info).toMatchObject({ audioTracks: 2, subtitles: 1, video: { codec: 'vp9' } });
    }
    if (engine!.encoders.has('libx265')) {
      const { output } = await convert('marks.mkv', video({ ...options, codec: 'h265' }));
      expect(await describeFile(output, 'stream=codec_tag_string')).toContain('hvc1');
    }
  });

  it('evens out loudness, fades and keeps the cover', async () => {
    const { output, info, bytes } = await convert('song.mp3', sound({ format: 'm4a', keepCover: true, audio: { evenLoudness: true }, sound: { fadeOut: 1 } }));
    expect(info).toMatchObject({ hasCover: true, title: 'Song', artist: 'Band', audio: { codec: 'aac', sampleRate: 44_100 } });
    expect(bytes).toBeGreaterThan(10_000);
    const { log } = await runEngine(engine!.ffmpeg, ['-v', 'info', '-t', '8', '-i', output, '-map', '0:a', '-af', 'ebur128', '-f', 'null', '-']);
    expect(Number([...log.matchAll(/I: +(-[\d.]+) LUFS/g)].at(-1)![1])).toBeCloseTo(-16, 0);
    const { log: end } = await runEngine(engine!.ffmpeg, ['-v', 'info', '-ss', '9.95', '-i', output, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-']);
    expect(Number(/max_volume: (-?[\d.]+)/.exec(end)![1])).toBeLessThan(-20);
  });

  it('shows the size sound comes out at, and lands typed sizes', async () => {
    const info = await probeMedia(engine!, at('song.mp3'));
    for (const format of ['mp3', 'm4a'] as const) {
      const { bytes } = await convert('song.mp3', sound({ format }));
      const shown = soundRate(info.audio, sound({ format })) * 125 * 10;
      expect(Math.abs(bytes / shown - 1)).toBeLessThan(0.1);
      const sized = await convert('song.mp3', sound({ format, target: { by: 'size', bytes: 100_000 } }));
      expect(sized.bytes).toBeLessThanOrEqual(100_000);
      expect(sized.bytes).toBeGreaterThanOrEqual(95_000);
    }
  });

  it('leaves nothing behind when stopped', async () => {
    const info = await probeMedia(engine!, at('-film: 100%.mp4'));
    const output = next('mp4');
    const stop = new AbortController();
    // Other tests use the shared folder at the same time.
    const own = await mkdtemp(path.join(folder, 'temp-'));
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, own);
    const work = convertMedia(engine!, at('-film: 100%.mp4'), output, info, video({ encodeSpeed: 'smaller', target: { by: 'rate', kilobitsPerSecond: 2000 } }), {
      signal: stop.signal, onProgress: (fraction) => { if (fraction > 0.1) stop.abort(new Error('stopped')); },
    });
    await expect(work).rejects.toThrow('stopped');
    await expect(access(output)).rejects.toThrow();
    expect(await readdir(own)).toEqual([]);
    vi.unstubAllEnvs();
    await writeFile(output, 'mine');
    await expect(convertMedia(engine!, at('-film: 100%.mp4'), output, info, video())).rejects.toMatchObject({ code: 'failed' });
    expect((await stat(output)).size).toBe(4);
  });
});
